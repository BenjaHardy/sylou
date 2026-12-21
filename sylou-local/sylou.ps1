# Sylou Local on Windows.
#
# Run it through sylou.cmd, which starts this with the execution policy
# bypassed for that one process: Windows refuses unsigned downloaded scripts
# by default, and a release is a downloaded file (D21).
#
#   .\sylou.cmd setup you@example.com   set the install up and make an account
#   .\sylou.cmd start | stop | status
#   .\sylou.cmd logs [service]
#   .\sylou.cmd add-user you@example.com
#   .\sylou.cmd reset-password you@example.com
#
# This script only gathers facts about your computer and calls Docker (D4):
# the secrets, the migrations and the accounts are made inside the tools
# image, so there is one implementation of each and one place to test it.

#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$Command = "help",

    [Parameter(Position = 1, ValueFromRemainingArguments = $true)]
    [string[]]$Rest = @()
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Started from a PowerShell 7 window - the default in Windows Terminal on many
# computers, and the shell of every step on a GitHub Windows runner - this
# Windows PowerShell inherits PowerShell 7's module folders first in its search
# path, and then cannot load modules both versions ship, such as the one
# behind Get-Acl. Dropping those folders for this one process lets it find its
# own. (A "\PowerShell\" folder is PowerShell 7's; "\WindowsPowerShell\" ones
# stay.)
$env:PSModulePath = (($env:PSModulePath -split ";") | Where-Object { $_ -and $_ -notmatch '\\PowerShell\\' }) -join ";"

$PackageDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigDir = Join-Path $PackageDir "config"
$SecretsDir = Join-Path $ConfigDir "secrets"
$SettingsFile = Join-Path $ConfigDir "settings.env"
$ExampleSettings = Join-Path $PackageDir "settings.example.env"
# What a person types to run this, for the messages below.
$ScriptName = ".\sylou.cmd"

function Write-Step([string]$Text) { Write-Host "==> $Text" }
function Write-Note([string]$Text) { Write-Host "    $Text" }
function Write-Warn([string]$Text) { Write-Host "/!\ $Text" -ForegroundColor Yellow }
function Fail([string]$Text) { Write-Host "    $Text" -ForegroundColor Red; exit 1 }

# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------

# A value as `docker compose --env-file` reads it, so the commands and the
# recipe never disagree about a setting: a value in quotes is what stands
# between them, and an unquoted one ends where a comment begins.
function ConvertFrom-SettingValue([string]$Value) {
    $text = $Value.Trim()
    if ($text.Length -ge 1 -and ($text[0] -eq [char]'"' -or $text[0] -eq [char]"'")) {
        $close = $text.IndexOf($text[0], 1)
        if ($close -gt 0) { return $text.Substring(1, $close - 1) }
    }
    return ($text -replace '\s+#.*$', '')
}

function Get-Settings {
    $settings = @{ SYLOU_PORT = "8080"; SYLOU_IMAGE_TAG = "dev"; SYLOU_LOCAL_ONLY = "" }
    if (Test-Path $SettingsFile) {
        foreach ($line in Get-Content $SettingsFile) {
            $trimmed = $line.Trim()
            if ($trimmed -eq "" -or $trimmed.StartsWith("#")) { continue }
            $parts = $trimmed.Split("=", 2)
            if ($parts.Count -eq 2) { $settings[$parts[0].Trim()] = ConvertFrom-SettingValue $parts[1] }
        }
    }
    return $settings
}

function Test-LocalOnly($Settings) {
    $value = ""
    if ($Settings.ContainsKey("SYLOU_LOCAL_ONLY")) { $value = "$($Settings.SYLOU_LOCAL_ONLY)" }
    return @("true", "1", "yes", "on") -contains $value.Trim().ToLower()
}

function Get-ComposeArgs($Settings) {
    $composeArgs = @("compose", "--project-directory", $PackageDir, "-f", (Join-Path $PackageDir "compose.yaml"))
    if (Test-LocalOnly $Settings) {
        $composeArgs += @("-f", (Join-Path $PackageDir "compose.local-only.yaml"), "--profile", "local-only")
    }
    if (Test-Path $SettingsFile) { $composeArgs += @("--env-file", $SettingsFile) }
    return $composeArgs
}

function Invoke-Compose($Settings, [string[]]$Arguments) {
    $all = (Get-ComposeArgs $Settings) + $Arguments
    # Out-Host, not the pipeline: whatever a PowerShell function writes to
    # the pipeline is part of what it returns, so without this the exit code
    # below would come back with every line Docker printed in front of it,
    # and "did it work?" would always be false.
    & docker @all | Out-Host
    return $LASTEXITCODE
}

# The tools image as the recipe names it: by digest in a release, by the tag
# it was built under in a clone. The secrets are made with this image.
function Get-ToolsImage($Settings) {
    $all = (Get-ComposeArgs $Settings) + @("config", "--images", "tools")
    $lines = @(& docker @all)
    if ($LASTEXITCODE -ne 0 -or $lines.Count -eq 0 -or [string]::IsNullOrWhiteSpace("$($lines[0])")) { return $null }
    return "$($lines[0])".Trim()
}

# ---------------------------------------------------------------------------
# What this computer can tell us
# ---------------------------------------------------------------------------

function Test-DockerReady {
    $docker = Get-Command docker -ErrorAction SilentlyContinue
    if ($null -eq $docker) {
        Fail "Docker is not installed, or not on this account's PATH. Install Docker Desktop, then run setup again."
    }
    & docker version --format "{{.Server.Version}}" | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Fail "Docker is installed but not running. Start Docker Desktop, wait for it to say it is running, then try again."
    }
}

function Test-PortFree([int]$Port) {
    $listener = $null
    try {
        $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
        $listener.Start()
        return $true
    } catch {
        return $false
    } finally {
        if ($null -ne $listener) { $listener.Stop() }
    }
}

# OneDrive, iCloud, Dropbox and Google Drive copy whatever is in them to
# somebody else's computer. An install's secrets and database belong on this
# one only.
function Get-SyncedFolderName([string]$Path) {
    $markers = @{
        "OneDrive"     = "OneDrive"
        "iCloud Drive" = "iCloudDrive"
        "Dropbox"      = "Dropbox"
        "Google Drive" = "GoogleDrive"
    }
    $full = (Resolve-Path -LiteralPath $Path -ErrorAction SilentlyContinue)
    $text = if ($null -eq $full) { $Path } else { $full.Path }
    foreach ($name in $markers.Keys) {
        $needle = $markers[$name]
        if ($text -match [regex]::Escape($needle)) { return $name }
        if ($text -match [regex]::Escape(($needle -replace "([a-z])([A-Z])", '$1 $2'))) { return $name }
    }
    foreach ($variable in @("OneDrive", "OneDriveCommercial", "OneDriveConsumer")) {
        $root = [Environment]::GetEnvironmentVariable($variable)
        if ($root -and $text.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { return "OneDrive" }
    }
    return $null
}

# The accounts other than yours that a folder lets in, by name where Windows
# can give one and as a SID where it cannot. Read through .NET rather than
# Get-Acl: it needs no PowerShell module at all, and the comparison is by SID,
# the same on every computer whatever language Windows speaks. A rule that
# refuses an account lets nobody in, so only the ones that allow count.
function Get-OtherAccess([string]$Path) {
    $me = ([Security.Principal.WindowsIdentity]::GetCurrent()).User.Value
    $acl = (New-Object System.IO.DirectoryInfo $Path).GetAccessControl()
    $others = @()
    foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -ne "Allow" -or $rule.IdentityReference.Value -eq $me) { continue }
        $name = $rule.IdentityReference.Value
        try { $name = $rule.IdentityReference.Translate([System.Security.Principal.NTAccount]).Value } catch { }
        if ($others -notcontains $name) { $others += $name }
    }
    return ,$others
}

# Your account alone may read this folder.
#
# The folder's access list is replaced whole - one rule, yours, handed down
# to everything inside - rather than trimmed. A GitHub Windows runner showed
# why: its folders arrive with SYSTEM and Administrators in entries that
# `icacls /inheritance:r` leaves in place while reporting success.
#
# The trap A0 hit: the same rule applied to every file with icacls's /T
# leaves each one with an empty access list - readable by nobody, not even
# its owner. So the rule goes on the folder alone, and what is inside is then
# reset to inherit it.
#
# It then reads the folders back, as doctor will, and names whoever is still
# let in. It returns whether the lock held.
function Protect-ConfigFolder([string]$Path) {
    $me = ([Security.Principal.WindowsIdentity]::GetCurrent()).User
    $list = New-Object System.Security.AccessControl.DirectorySecurity
    $list.SetAccessRuleProtection($true, $false)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        $me,
        [System.Security.AccessControl.FileSystemRights]::FullControl,
        [System.Security.AccessControl.InheritanceFlags]"ContainerInherit, ObjectInherit",
        [System.Security.AccessControl.PropagationFlags]::None,
        [System.Security.AccessControl.AccessControlType]::Allow)
    $list.AddAccessRule($rule)
    $locked = "done"
    try { (New-Object System.IO.DirectoryInfo $Path).SetAccessControl($list) } catch { $locked = $_.Exception.Message }
    & icacls (Join-Path $Path "*") /reset /T /C /Q | Out-Null
    $reset = $LASTEXITCODE
    $others = @()
    try {
        foreach ($folder in @($Path, $SecretsDir)) {
            if (-not (Test-Path $folder)) { continue }
            foreach ($name in (Get-OtherAccess $folder)) { if ($others -notcontains $name) { $others += $name } }
        }
    } catch {
        Write-Warn "Could not read back who may open $Path (the lock: $locked; icacls /reset said $reset)."
        return $false
    }
    if ($others.Count -eq 0) { return $true }
    Write-Warn "$Path can still be opened by: $($others -join ', ') (the lock: $locked; icacls /reset said $reset)."
    Write-Warn "The folder's Properties, Security tab, lists them. `"$ScriptName doctor`" checks it again."
    return $false
}

# ---------------------------------------------------------------------------
# The facts only this computer can tell us, for `doctor`
#
# Each one is wrapped on its own: a fact that cannot be read becomes nothing,
# and doctor says it could not look rather than guessing. Nothing here decides
# anything - the rules all live in the tools image (D4).
# ---------------------------------------------------------------------------

function Get-PackageRelease {
    $file = Join-Path $PackageDir "VERSION"
    $release = @{ version = $null; date = $null }
    if (Test-Path $file) {
        foreach ($line in Get-Content $file) {
            $parts = $line.Split("=", 2)
            if ($parts.Count -eq 2) {
                if ($parts[0].Trim() -eq "version") { $release.version = $parts[1].Trim() }
                if ($parts[0].Trim() -eq "date") { $release.date = $parts[1].Trim() }
            }
        }
    }
    return $release
}

function Get-Listeners([int[]]$Ports) {
    $found = @()
    try {
        foreach ($connection in (Get-NetTCPConnection -State Listen -ErrorAction Stop)) {
            if ($Ports -notcontains $connection.LocalPort) { continue }
            $name = $null
            try { $name = (Get-Process -Id $connection.OwningProcess -ErrorAction Stop).ProcessName } catch { }
            $found += @{ address = $connection.LocalAddress; port = $connection.LocalPort; process = $name }
        }
    } catch { }
    # The comma matters: a function that returns an empty array in PowerShell
    # returns nothing at all, and "nothing" would read as "could not look".
    return ,$found
}

# Docker Desktop keeps its settings in a file this account can read. The name
# of the port-binding setting has changed between versions, so this looks for
# one that mentions binding rather than assuming today's spelling.
function Get-PortBinding {
    $file = Join-Path $env:APPDATA "Docker\settings-store.json"
    if (-not (Test-Path $file)) { return $null }
    try {
        $settings = Get-Content $file -Raw | ConvertFrom-Json
        foreach ($property in $settings.PSObject.Properties) {
            if ($property.Name -match "Bind" -and $property.Name -match "(Port|Ip|Address)") {
                return "$($property.Name): $($property.Value)"
            }
        }
    } catch { }
    return $null
}

function Get-FirewallFacts {
    try {
        $programs = Get-NetFirewallApplicationFilter -All -ErrorAction Stop |
            Where-Object { $_.Program -and $_.Program -match "docker|ollama|wsl" }
        $count = 0
        foreach ($filter in $programs) {
            $rule = $null
            try { $rule = $filter | Get-NetFirewallRule -ErrorAction Stop } catch { }
            if ($null -ne $rule -and $rule.Enabled -eq "True" -and $rule.Direction -eq "Inbound" -and $rule.Action -eq "Allow") {
                $count++
            }
        }
        return @{ inboundAllowForDocker = $count }
    } catch {
        return $null
    }
}

# Without administrator rights the usual commands refuse, and this property
# does not: 1 means protected, 7 means encrypted with the protection off -
# two very different things (A0).
function Get-BitLockerProtection {
    try {
        $drive = (Get-Item $PackageDir).PSDrive.Root
        $shell = New-Object -ComObject Shell.Application
        $value = $shell.NameSpace($drive).Self.ExtendedProperty("System.Volume.BitLockerProtection")
        if ($null -ne $value) { return [int]$value }
    } catch { }
    return $null
}

function Get-SecretsFacts {
    $facts = @{ path = $SecretsDir; ownerOnly = $null; others = $null; syncedTo = (Get-SyncedFolderName $PackageDir) }
    if (-not (Test-Path $SecretsDir)) { return $facts }
    try {
        $others = Get-OtherAccess $SecretsDir
        $facts.ownerOnly = ($others.Count -eq 0)
        $facts.others = $others
    } catch { }
    return $facts
}

# One request through the door, asked for as localhost, as a browser asks.
# Anything that begins like an HTTP answer counts; a refused connection or an
# empty reply is what a letter box with nowhere to send it gives.
function Test-DoorAnswers([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $connecting = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
        if (-not $connecting.AsyncWaitHandle.WaitOne(3000)) { return $false }
        $client.EndConnect($connecting)
        $stream = $client.GetStream()
        $stream.ReadTimeout = 5000
        $request = [System.Text.Encoding]::ASCII.GetBytes("GET / HTTP/1.1`r`nHost: localhost:$Port`r`nConnection: close`r`n`r`n")
        $stream.Write($request, 0, $request.Length)
        $first = New-Object byte[] 5
        $read = 0
        while ($read -lt 5) {
            $count = $stream.Read($first, $read, 5 - $read)
            if ($count -le 0) { break }
            $read += $count
        }
        return ($read -eq 5 -and [System.Text.Encoding]::ASCII.GetString($first) -eq "HTTP/")
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Get-LastBackup {
    $file = Join-Path $ConfigDir "last-backup.json"
    if (-not (Test-Path $file)) { return $null }
    try { return (Get-Content $file -Raw | ConvertFrom-Json) } catch { return $null }
}

function Get-OllamaFacts($Settings) {
    $url = ""
    if ($Settings.ContainsKey("OLLAMA_URL")) { $url = "$($Settings.OLLAMA_URL)".Trim() }
    $names = @()
    if ($Settings.ContainsKey("OLLAMA_MODELS") -and "$($Settings.OLLAMA_MODELS)".Trim() -ne "") {
        $names = "$($Settings.OLLAMA_MODELS)".Split(",") | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" }
    }
    if ($url -eq "" -and $names.Count -eq 0) { return $null }

    # Docker reaches Ollama by a name of its own; from here it is this computer.
    $here = "http://127.0.0.1:11434"
    $facts = @{ reachable = $false; address = $url; noCloud = ($env:OLLAMA_NO_CLOUD -eq "1"); models = @(); listeners = (Get-Listeners @(11434)) }
    try {
        $version = Invoke-RestMethod -Uri "$here/api/version" -TimeoutSec 3 -ErrorAction Stop
        $facts.reachable = $true
        $facts.version = $version.version
    } catch {
        return $facts
    }
    foreach ($name in $names) {
        $model = @{ name = $name }
        try {
            $shown = Invoke-RestMethod -Uri "$here/api/show" -Method Post -TimeoutSec 10 -ErrorAction Stop `
                -Body (ConvertTo-Json @{ model = $name }) -ContentType "application/json"
            # The model's own window (num_ctx), not the one it was trained for.
            if ("$($shown.parameters)" -match "(?m)^num_ctx\s+(\d+)") { $model.contextLength = [int]$Matches[1] }
            if ($shown.details.family -eq "cloud" -or "$($shown.capabilities)" -match "cloud") { $model.cloud = $true }
        } catch { }
        $facts.models += $model
    }
    return $facts
}

function Get-HostFacts($Settings) {
    $release = Get-PackageRelease
    $port = 8080
    if ($Settings.ContainsKey("SYLOU_PORT")) { $port = [int]$Settings.SYLOU_PORT }

    $engine = $null
    $compose = $null
    try { $engine = (& docker version --format "{{.Server.Version}}") | Select-Object -First 1 } catch { }
    try { $compose = (& docker compose version --short) | Select-Object -First 1 } catch { }

    $backup = Get-LastBackup
    return @{
        platform = "windows"
        packageVersion = $release.version
        packageDate = $release.date
        port = $port
        docker = @{ engine = $engine; compose = $compose }
        portBinding = (Get-PortBinding)
        listeners = (Get-Listeners @($port))
        doorAnswers = (Test-DoorAnswers $port)
        firewall = (Get-FirewallFacts)
        bitLockerProtection = (Get-BitLockerProtection)
        secrets = (Get-SecretsFacts)
        lastBackup = $(if ($null -eq $backup) { $null } else { @{ at = $backup.at; path = $backup.path } })
        ollama = (Get-OllamaFacts $Settings)
    }
}

function Invoke-Doctor($Settings) {
    Test-DockerReady
    $facts = Get-HostFacts $Settings | ConvertTo-Json -Depth 8 -Compress
    # The containers' labels go in as Docker wrote them, beside the rest.
    $labels = Get-ContainerLabels $Settings
    $facts = $facts.Substring(0, $facts.LastIndexOf("}")) + ',"containers":[' + ($labels -join ",") + ']}'

    # The facts travel as a file, not down a pipe. What PowerShell puts at the
    # head of a pipe depends on the computer - a byte-order mark on some, none
    # on others - and JSON may not begin with one. Written like this the bytes
    # are the same everywhere: UTF-8, no mark, whatever the console is set to.
    $file = Join-Path $ConfigDir "doctor-facts.json"
    [System.IO.File]::WriteAllText($file, $facts, (New-Object System.Text.UTF8Encoding $false))
    try {
        $all = (Get-ComposeArgs $Settings) + @("run", "--rm", "-v", "${file}:/facts.json:ro", "tools", "doctor", $PackageDir)
        & docker @all | Out-Host
        $code = $LASTEXITCODE
    } finally {
        Remove-Item $file -ErrorAction SilentlyContinue
    }
    exit $code
}

# ---------------------------------------------------------------------------
# A folder that was moved or renamed
#
# Docker keeps, on each container, the folder it was made from, and hands it
# this install's files by their full path. After the folder moves, Compose
# makes again only the parts whose own definition changed: a part handed
# nothing but secrets keeps pointing at the old folder and cannot start. So
# `start` and `update` look first, and take such parts away - your writing is
# in Docker's volumes, which stay - for every part to be made again from here.
# Whether they were made elsewhere is decided in the tools image (D4).
# ---------------------------------------------------------------------------

# Docker's answer, read as UTF-8 whatever the console is set to. Windows
# PowerShell reads what a program prints in the console's own code page, where
# a folder name with an accent comes back as the name of another folder.
function Invoke-DockerUtf8([string[]]$Arguments) {
    $docker = Get-Command docker -CommandType Application -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension } | Select-Object -First 1
    if ($null -eq $docker) { return @{ Code = -1; Lines = @() } }
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $docker.Source
    # A path cannot hold a quote; a backslash at its end would escape the closing one.
    $info.Arguments = ($Arguments | ForEach-Object { '"' + ($_ -replace '(\\+)$', '$1$1') + '"' }) -join " "
    $info.UseShellExecute = $false
    $info.RedirectStandardOutput = $true
    $info.StandardOutputEncoding = New-Object System.Text.UTF8Encoding $false
    try {
        $process = [System.Diagnostics.Process]::Start($info)
        $text = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
    } catch {
        return @{ Code = -1; Lines = @() }
    }
    return @{ Code = $process.ExitCode; Lines = @($text -split "\r?\n" | Where-Object { $_ -ne "" }) }
}

# The labels of every container Docker keeps for this install, wherever it was
# made from: one JSON object each, as Docker writes them.
function Get-ContainerLabels($Settings) {
    $all = (Get-ComposeArgs $Settings) + @("ps", "-a", "-q")
    $ids = @(& docker @all | ForEach-Object { "$_".Trim() } | Where-Object { $_ -ne "" })
    if ($LASTEXITCODE -ne 0 -or $ids.Count -eq 0) { return ,@() }
    $answer = Invoke-DockerUtf8 (@("inspect", "--format", "{{json .Config.Labels}}") + $ids)
    if ($answer.Code -ne 0) { return ,@() }
    return ,$answer.Lines
}

function Test-SecretsHere {
    return (@(Get-ChildItem -LiteralPath $SecretsDir -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 }).Count -gt 0)
}

# Parts made from another folder are taken away, for `up` to make them all
# again from this one. Nothing is changed when this folder has no secrets of
# its own to make them with.
function Repair-MovedFolder($Settings) {
    $labels = Get-ContainerLabels $Settings
    if ($labels.Count -eq 0) { return }
    $image = Get-ToolsImage $Settings
    if ($null -eq $image) {
        Write-Warn "Could not check which folder Sylou was last started from: the recipe could not be read."
        return
    }
    $secretsHere = if (Test-SecretsHere) { "true" } else { "false" }
    $facts = '{"platform":"windows","secretsHere":' + $secretsHere + ',"containers":[' + ($labels -join ",") + ']}'
    # Beside the recipe rather than in config\, which a folder never set up lacks.
    $file = Join-Path $PackageDir "moved-facts.json"
    [System.IO.File]::WriteAllText($file, $facts, (New-Object System.Text.UTF8Encoding $false))
    try {
        $answer = Invoke-DockerUtf8 @("run", "--rm", "--network", "none", "-v", "${file}:/facts.json:ro", $image, "moved", $PackageDir)
    } finally {
        Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue
    }
    foreach ($line in $answer.Lines) { Write-Host $line }
    if ($answer.Code -eq 0) { return }
    if ($answer.Code -eq 4) { exit 1 }
    if ($answer.Code -ne 3) {
        Write-Warn "Could not check which folder Sylou was last started from; carrying on."
        return
    }
    # Every profile's parts, the local-only relay's included.
    if ((Invoke-Compose $Settings @("--profile", "*", "down")) -ne 0) {
        Fail "The parts made from the other folder could not all be taken away. `"$ScriptName status`" shows what is left."
    }
}

# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------

function Invoke-Setup([string[]]$Arguments) {
    $email = ""
    if ($Arguments.Count -gt 0) { $email = $Arguments[0] }

    Write-Step "Checking Docker"
    Test-DockerReady
    Write-Note "Docker is running."

    $synced = Get-SyncedFolderName $PackageDir
    if ($null -ne $synced) {
        Write-Warn "This folder looks like it is inside $synced."
        Write-Note "Everything here - your writing, the database, this install's secrets - would be copied to"
        Write-Note "another computer and kept there. Move the folder somewhere that is not synced, then run setup again."
        Write-Note "If you know better than this check, run setup again with --allow-synced-folder."
        if (-not ($Arguments -contains "--allow-synced-folder")) { exit 1 }
    }

    if (-not (Test-Path $ConfigDir)) { New-Item -ItemType Directory -Path $ConfigDir | Out-Null }
    if (-not (Test-Path $SecretsDir)) { New-Item -ItemType Directory -Path $SecretsDir | Out-Null }
    if (-not (Test-Path $SettingsFile)) {
        Copy-Item $ExampleSettings $SettingsFile
        Write-Note "Settings written to config\settings.env - open it to add your API keys' files later."
    }

    $settings = Get-Settings
    $port = [int]$settings.SYLOU_PORT
    Write-Step "Checking the port"
    if (-not (Test-PortFree $port)) {
        Fail "Something is already listening on 127.0.0.1:$port. Stop it, or set SYLOU_PORT in config\settings.env to a free port."
    }
    Write-Note "127.0.0.1:$port is free."

    Write-Step "Locking this install's folder to your account"
    if (Protect-ConfigFolder $ConfigDir) { Write-Note "config\ is readable by your account only." }

    if ($settings.SYLOU_IMAGE_TAG -eq "dev") {
        Write-Step "Building Sylou's own images (first time: several minutes)"
        if ((Invoke-Compose $settings @("build")) -ne 0) { Fail "The images could not be built." }
    }

    Write-Step "Making this install's secrets"
    $existing = @(Get-ChildItem -Path $SecretsDir -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 })
    if ($existing.Count -gt 0) {
        Write-Note "This install already has its secrets; keeping them."
    } else {
        $image = Get-ToolsImage $settings
        if ($null -eq $image) { Fail "The recipe could not be read." }
        & docker run --rm -v "${SecretsDir}:/out" $image secrets
        if ($LASTEXITCODE -ne 0) { Fail "The secrets could not be made." }
        $null = Protect-ConfigFolder $ConfigDir
    }

    Write-Step "Starting Sylou"
    if ((Invoke-Compose $settings @("up", "-d", "--wait")) -ne 0) {
        Fail "Sylou did not start. `".\sylou.cmd logs`" shows what each part said."
    }

    if ($email -ne "" -and -not $email.StartsWith("--")) {
        Write-Step "Making your account"
        Invoke-Compose $settings @("run", "--rm", "tools", "add-user", $email) | Out-Null
    } else {
        Write-Note "No account yet: run `".\sylou.cmd add-user you@example.com`" to make one."
    }

    Write-Host ""
    Write-Step "Sylou is running at http://localhost:$port"
    Write-Note "A tip worth taking: set OLLAMA_NO_CLOUD=1 in Ollama's settings, so a model name you mistype"
    Write-Note "is never answered by Ollama's cloud instead of your computer."
}

function Confirm-Step([string]$Question, [string[]]$Arguments) {
    if ($Arguments -contains "--yes") { return $true }
    $answer = Read-Host "$Question Type yes to continue"
    return ($answer -eq "yes")
}

# A folder whose name has a space arrives as several words unless it is in
# quotes, and its first word alone names another folder: stop before writing
# anywhere, and give the command back with the quotes in place.
function Confirm-OneFolder([string]$Command, [string[]]$Arguments) {
    $words = @($Arguments | Where-Object { -not "$_".StartsWith("--") })
    if ($words.Count -gt 1) {
        Fail ("That folder arrived as $($words.Count) separate words because its name has a space in it, so nothing " +
            "was done. Put it in quotes: $Command `"$($words -join ' ')`"")
    }
}

function Invoke-Backup($Settings, [string[]]$Arguments) {
    Test-DockerReady
    if ($Arguments.Count -lt 1 -or $Arguments[0].StartsWith("--")) {
        Fail "Give the folder to back up into, for example: backup D:\sylou-backups"
    }
    Confirm-OneFolder "backup" $Arguments
    $folder = [System.IO.Path]::GetFullPath($Arguments[0])
    if (-not (Test-Path $folder)) { New-Item -ItemType Directory -Path $folder -Force | Out-Null }
    $target = Join-Path $folder ("sylou-" + (Get-Date -Format "yyyy-MM-dd-HHmm"))
    New-Item -ItemType Directory -Path $target -Force | Out-Null

    Write-Step "Backing up"
    $all = (Get-ComposeArgs $Settings) + @("run", "--rm", "-v", "${target}:/backup", "dump")
    & docker @all | Out-Host
    if ($LASTEXITCODE -ne 0) { Fail "The backup did not finish. Nothing was written to $target." }

    # Doctor reads this to say how long ago the last backup was.
    $record = @{ at = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ"); path = $target }
    $record | ConvertTo-Json -Compress | Set-Content -Path (Join-Path $ConfigDir "last-backup.json") -Encoding ascii
    Write-Step "Backed up to $target"
    Write-Note "This install's secrets are not in it. Keep config\secrets\ too, or the backup opens nothing."
}

function Invoke-Restore($Settings, [string[]]$Arguments) {
    Test-DockerReady
    if ($Arguments.Count -lt 1 -or $Arguments[0].StartsWith("--")) {
        Fail "Give the backup folder to restore from, for example: restore D:\sylou-backups\sylou-2026-11-16-1830"
    }
    Confirm-OneFolder "restore" $Arguments
    $folder = [System.IO.Path]::GetFullPath($Arguments[0])
    if (-not (Test-Path (Join-Path $folder "data.sql"))) {
        Fail "There is no data.sql in $folder, so that is not a backup this can read."
    }

    Write-Warn "A restore needs an install with no accounts yet, such as one set up without an email."
    Write-Note "Everyone signs in again afterwards: sessions are not part of a backup."
    if (-not (Confirm-Step "Restore from ${folder}?" $Arguments)) { Fail "Nothing was changed." }

    Write-Step "Making sure the install is running and migrated"
    if ((Invoke-Compose $Settings @("up", "-d", "--wait")) -ne 0) { Fail "The install did not start." }

    Write-Step "Restoring"
    $all = (Get-ComposeArgs $Settings) + @("run", "--rm", "-v", "${folder}:/backup", "load")
    & docker @all | Out-Host
    if ($LASTEXITCODE -ne 0) { Fail "The restore stopped. The install is as it was before it started." }
    Write-Step "Restored. Sign in again at http://localhost:$($Settings.SYLOU_PORT)"
}

function Invoke-Update($Settings, [string[]]$Arguments) {
    Test-DockerReady
    if ($Arguments.Count -lt 1 -or $Arguments[0].StartsWith("--")) {
        Fail "Give a folder to back up into first: update D:\sylou-backups"
    }
    Confirm-OneFolder "update" $Arguments
    Repair-MovedFolder $Settings
    # The backup reads the database, so it runs first: started from this
    # folder when it is not running, left as it is when it is, so that the
    # backup is made before anything changes.
    Write-Step "Making sure the database is running, for the backup"
    if ((Invoke-Compose $Settings @("up", "-d", "--wait", "--no-recreate", "db")) -ne 0) {
        Fail "The database did not start, so nothing was backed up or updated. `"$ScriptName logs db`" shows what it said."
    }
    Invoke-Backup $Settings $Arguments

    $tag = "$($Settings.SYLOU_IMAGE_TAG)"
    if ($tag -eq "dev") {
        Write-Step "Building the images again"
        if ((Invoke-Compose $Settings @("build")) -ne 0) { Fail "The images could not be built." }
    } else {
        Write-Step "Downloading the images this release names"
        if ((Invoke-Compose $Settings @("pull")) -ne 0) { Fail "The images could not be downloaded." }
    }

    Write-Step "Starting the new version (the migrations run on the way up)"
    if ((Invoke-Compose $Settings @("up", "-d", "--wait")) -ne 0) {
        Fail "The new version did not start. Your backup is in the folder above."
    }
    # The letter box made anew, so it reads its file as this release ships it:
    # Compose remakes a service for a new image, not for a file it mounts.
    if ((Invoke-Compose $Settings @("up", "-d", "--wait", "--no-deps", "--force-recreate", "entry")) -ne 0) {
        Fail "The new version did not start. Your backup is in the folder above."
    }
    Write-Step "Updated. Checking the install"
    Invoke-Doctor $Settings
}

function Set-Setting([string]$Name, [string]$Value) {
    if (-not (Test-Path $SettingsFile)) { Copy-Item $ExampleSettings $SettingsFile }
    $lines = @()
    $replaced = $false
    foreach ($line in Get-Content $SettingsFile) {
        if ($line -match "^\s*$Name\s*=") {
            $lines += "$Name=$Value"
            $replaced = $true
        } else {
            $lines += $line
        }
    }
    if (-not $replaced) { $lines += "$Name=$Value" }
    Set-Content -Path $SettingsFile -Value $lines -Encoding ascii
}

function Invoke-Models($Settings, [string[]]$Arguments) {
    Test-DockerReady
    if ($Arguments.Count -lt 1 -or $Arguments[0].StartsWith("--")) {
        Fail "Name the model to make a window for, for example: models mistral-nemo"
    }
    Write-Step "Looking for the largest window this computer runs fast enough"
    Write-Note "This makes a copy per size, loads it and times it, so it takes a few minutes."
    Invoke-Compose $Settings @("run", "--rm", "models", "window", $Arguments[0]) | Out-Null
}

function Invoke-Rotate($Settings, [string[]]$Arguments) {
    Test-DockerReady
    Write-Warn "New secrets for this install."
    Write-Note "Everyone signs in again afterwards. Your writing, your projects and your documents are untouched."
    if (-not (Confirm-Step "Make new secrets?" $Arguments)) { Fail "Nothing was changed." }

    $staging = Join-Path $ConfigDir "secrets-new"
    if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }
    New-Item -ItemType Directory -Path $staging -Force | Out-Null

    Write-Step "Making the new secrets"
    $image = Get-ToolsImage $Settings
    if ($null -eq $image) { Fail "The recipe could not be read. Nothing was changed." }
    & docker run --rm -v "${staging}:/out" $image secrets | Out-Host
    if ($LASTEXITCODE -ne 0) { Fail "The new secrets could not be made. Nothing was changed." }

    # Your API keys are yours, not this install's: they carry over.
    foreach ($name in @("anthropic_api_key", "mistral_api_key", "deepseek_api_key", "brave_search_api_key")) {
        $from = Join-Path $SecretsDir $name
        if (Test-Path $from) { Copy-Item $from (Join-Path $staging $name) -Force }
    }

    Write-Step "Making sure the install is running"
    if ((Invoke-Compose $Settings @("up", "-d", "--wait")) -ne 0) { Fail "The install did not start. Nothing was changed." }

    Write-Step "Telling the database about the new passwords"
    $all = (Get-ComposeArgs $Settings) + @("run", "--rm", "-v", "${staging}:/new", "rotate")
    & docker @all | Out-Host
    if ($LASTEXITCODE -ne 0) { Fail "The database kept its old passwords. Nothing was changed." }

    Write-Step "Putting the new secrets in place"
    $old = Join-Path $ConfigDir ("secrets-old-" + (Get-Date -Format "yyyy-MM-dd-HHmm"))
    Move-Item $SecretsDir $old
    Move-Item $staging $SecretsDir
    $null = Protect-ConfigFolder $ConfigDir

    Write-Step "Starting again with them"
    Invoke-Compose $Settings @("down") | Out-Null
    if ((Invoke-Compose $Settings @("up", "-d", "--wait")) -ne 0) {
        Fail "Sylou did not start with the new secrets. The old ones are in $old."
    }
    Write-Step "Done. Sign in again at http://localhost:$($Settings.SYLOU_PORT)"
    Write-Note "The old secrets are in $old. Delete that folder once you are sure."
}

function Invoke-LocalOnly($Settings, [string[]]$Arguments) {
    Test-DockerReady
    $state = ""
    if ($Arguments.Count -gt 0) { $state = "$($Arguments[0])".ToLower() }
    if ($state -ne "on" -and $state -ne "off") { Fail "Say which: local-only on, or local-only off" }

    if ($state -eq "on") {
        Set-Setting "SYLOU_LOCAL_ONLY" "true"
        Write-Step "Local-only mode on"
        Write-Note "No service that holds or reads your writing has a way out now. The one route left goes to"
        Write-Note "Ollama on this computer; cloud models and web search say they are unavailable."
    } else {
        Set-Setting "SYLOU_LOCAL_ONLY" ""
        # A service kept behind a profile is not an orphan, so the restart
        # would leave the relay running: it has to be taken away by name.
        Invoke-Compose $Settings @("--profile", "local-only", "rm", "-s", "-f", "relay") | Out-Null
        Write-Step "Local-only mode off"
        Write-Note "The functions may reach the AI providers you have keys for again."
    }

    $updated = Get-Settings
    Write-Step "Starting again"
    if ((Invoke-Compose $updated @("up", "-d", "--wait", "--remove-orphans")) -ne 0) {
        Fail "Sylou did not start again. `"$ScriptName logs`" shows what each part said."
    }
}

function Invoke-RemoveInstall($Settings, [string[]]$Arguments) {
    Test-DockerReady
    Write-Warn "This deletes everything this install holds: your writing, the projects, the documents, the accounts."
    Write-Note "The settings and secrets in config\ stay where they are. A backup is the only way back."
    if (-not (Confirm-Step "Delete this install's data?" $Arguments)) { Fail "Nothing was deleted." }
    Invoke-Compose $Settings @("down", "-v", "--remove-orphans") | Out-Null
    Write-Step "Deleted. `"$ScriptName setup`" makes a fresh install in this folder."
}

function Invoke-Start($Settings) {
    Test-DockerReady
    Repair-MovedFolder $Settings
    if ((Invoke-Compose $Settings @("up", "-d", "--wait")) -ne 0) { Fail "Sylou did not start." }
    # The functions read the API keys once, as they start, and `up` leaves a
    # running container as it is when only a key's file changed: started
    # afresh, they read a key pasted while Sylou runs.
    if ((Invoke-Compose $Settings @("up", "-d", "--wait", "--no-deps", "--force-recreate", "functions")) -ne 0) {
        Fail "Sylou did not start."
    }
    Write-Step "Sylou is running at http://localhost:$($Settings.SYLOU_PORT)"
}

function Invoke-Stop($Settings) {
    Test-DockerReady
    Invoke-Compose $Settings @("down") | Out-Null
    Write-Step "Sylou is stopped. Your writing and settings stay where they are."
}

function Show-Usage {
    Write-Host @"
Sylou Local

  setup <email>            check this computer, make the secrets, start Sylou
                           and make your account
  start                    start it again
  stop                     stop it (nothing is deleted)
  status                   what is running
  doctor                   check this install and the computer around it
  backup <folder>          everything you have written, into a folder you pick
  restore <folder>         a backup, back into this install
  update <folder>          back up, then start the new version
  models <model>           the largest window your computer runs fast enough
  rotate                   new secrets for this install
  local-only on|off        this computer and nothing else
  remove                   delete this install's data (not its settings)
  logs [service]           what the parts are saying
  add-user <email>         make another account
  reset-password <email>   a one-time link to set a new password

Settings are in config\settings.env; your API keys are files in
config\secrets\. Sylou answers on http://localhost:8080 unless you change the
port there.
"@
}

$settings = Get-Settings

switch ($Command.ToLower()) {
    "setup" { Invoke-Setup $Rest }
    "start" { Invoke-Start $settings }
    "stop" { Invoke-Stop $settings }
    "status" { Test-DockerReady; Invoke-Compose $settings @("ps") | Out-Null }
    "doctor" { Invoke-Doctor $settings }
    "backup" { Invoke-Backup $settings $Rest }
    "restore" { Invoke-Restore $settings $Rest }
    "update" { Invoke-Update $settings $Rest }
    "models" { Invoke-Models $settings $Rest }
    "rotate" { Invoke-Rotate $settings $Rest }
    "local-only" { Invoke-LocalOnly $settings $Rest }
    "remove" { Invoke-RemoveInstall $settings $Rest }
    "logs" {
        Test-DockerReady
        $logArgs = @("logs", "--tail", "200")
        if ($Rest.Count -gt 0) { $logArgs += $Rest }
        Invoke-Compose $settings $logArgs | Out-Null
    }
    "add-user" {
        Test-DockerReady
        if ($Rest.Count -lt 1) { Fail "Give the email address for the new account: add-user you@example.com" }
        Invoke-Compose $settings @("run", "--rm", "tools", "add-user", $Rest[0]) | Out-Null
    }
    "reset-password" {
        Test-DockerReady
        if ($Rest.Count -lt 1) { Fail "Give the account's email address: reset-password you@example.com" }
        Invoke-Compose $settings @("run", "--rm", "tools", "reset-password", $Rest[0]) | Out-Null
    }
    default { Show-Usage }
}
