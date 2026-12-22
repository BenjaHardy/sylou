// The live checks' helpers: the install they ask, the ways they ask it -
// through its door, its commands and Docker - the accounts and files they
// make in it, and how they report on the run page. The checks themselves are
// in package.test.ts and update.test.ts.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { join } from "https://deno.land/std@0.224.0/path/mod.ts";

const IN_CI = Deno.env.get("GITHUB_ACTIONS") === "true";

/** A web search key pasted into its file, as a person would (T19). */
export const PLANTED_KEY = `BSA${crypto.randomUUID().replaceAll("-", "")}`;

// ---------------------------------------------------------------------------
// The install under test
// ---------------------------------------------------------------------------

export interface Install {
  dir: string;
  settingsFile: string;
  port: number;
  base: string;
  tag: string;
  project: string;
  backend: string;
  egress: string;
  dbImage: string;
  /** The image of each part `up` makes, as the recipe names it. */
  images: Record<string, string>;
}

export function readSettings(file: string): Record<string, string> | undefined {
  let text: string;
  try {
    text = Deno.readTextFileSync(file);
  } catch {
    return undefined;
  }
  // As `docker compose --env-file` reads it.
  const settings: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      const end = value.indexOf(quote, 1);
      value = end > 0 ? value.slice(1, end) : value.slice(1);
    } else {
      value = value.replace(/\s+#.*$/, "");
    }
    settings[match[1]] = value;
  }
  return settings;
}

export async function run(command: string, args: string[], options: { cwd?: string; env?: Record<string, string> } = {}) {
  const output = await new Deno.Command(command, {
    args,
    cwd: options.cwd,
    env: options.env,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return { code: output.code, out: decode(output.stdout), err: decode(output.stderr) };
}

/** An install that is set up: its settings, and its recipe as Compose reads it. */
export async function readInstall(dir: string): Promise<Install> {
  const settingsFile = join(dir, "config", "settings.env");
  const settings = readSettings(settingsFile) ?? {};
  const port = Number(settings.SYLOU_PORT || "8080");
  const resolved = await run("docker", [
    "compose",
    "--project-directory",
    dir,
    "-f",
    join(dir, "compose.yaml"),
    "--env-file",
    settingsFile,
    "config",
    "--format",
    "json",
  ]);
  if (resolved.code !== 0) throw new Error(`docker compose config failed: ${resolved.err}`);
  const config = JSON.parse(resolved.out);
  return {
    dir,
    settingsFile,
    port,
    base: `http://localhost:${port}`,
    tag: settings.SYLOU_IMAGE_TAG || "dev",
    project: config.name,
    backend: config.networks.backend.name,
    egress: config.networks.egress.name,
    dbImage: config.services.db.image,
    images: Object.fromEntries(
      Object.entries<{ image: string }>(config.services).map(([name, service]) => [name, service.image]),
    ),
  };
}

/** The install the helpers below ask. Every test is skipped without one, so
 *  inside them it is always there. */
export let install: Install;

export function setInstall(found: Install) {
  install = found;
}

/** This install's secret files that hold something, read afresh each time. */
export function secrets(): Record<string, string> {
  const folder = join(install.dir, "config", "secrets");
  const values: Record<string, string> = {};
  for (const entry of Deno.readDirSync(folder)) {
    if (!entry.isFile) continue;
    const value = Deno.readTextFileSync(join(folder, entry.name)).trim();
    if (value) values[entry.name] = value;
  }
  return values;
}

// ---------------------------------------------------------------------------
// Reporting: a failure, or a fact worth keeping, as an annotation on the run
// ---------------------------------------------------------------------------

/** An install's secrets never leave in a message: annotations are public. */
export function hide(text: string): string {
  let hidden = text.replace(/(token=)[^&\s]+/g, "$1[hidden]");
  if (!install) return hidden;
  for (const value of [...Object.values(secrets()), PLANTED_KEY]) {
    if (value.length >= 8) hidden = hidden.replaceAll(value, "[secret]");
  }
  return hidden;
}

export function annotate(level: "error" | "notice", title: string, message: string) {
  const text = hide(message).slice(0, 3500);
  if (!IN_CI) {
    console.log(`${level}: ${title}: ${text}`);
    return;
  }
  const data = (value: string) => value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  const property = (value: string) => data(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
  console.log(`::${level} title=${property(title)}::${data(text)}`);
}

/** Set when a step the later tests stand on has failed. */
let brokenBy: string | undefined;

/** One check, whose failure is also an annotation on the run. After a `step`
 *  that failed, the later ones are not run. */
export function live(name: string, fn: () => Promise<void>, options: { step?: boolean; ignore?: boolean } = {}) {
  Deno.test({
    name,
    ignore: options.ignore ?? !install,
    // These drive Docker and a network; what they leave running is the
    // install, which is the point.
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      if (brokenBy) throw new Error(`not run: "${brokenBy}" failed first`);
      try {
        await fn();
      } catch (error) {
        if (options.step) brokenBy = name;
        annotate("error", name, error instanceof Error ? error.message : String(error));
        throw error;
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Talking to the install
// ---------------------------------------------------------------------------

export interface Answer {
  status: number;
  headers: Headers;
  bytes: Uint8Array<ArrayBuffer>;
  text: string;
  /** Read loosely: each test checks the fields it needs. */
  // deno-lint-ignore no-explicit-any
  json(): any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** A request through the door, as the app makes one. */
export async function http(
  path: string,
  options: {
    method?: string;
    token?: string;
    apikey?: string | null;
    headers?: Record<string, string>;
    json?: unknown;
    body?: BodyInit;
    base?: string;
  } = {},
): Promise<Answer> {
  const headers = new Headers(options.headers);
  const apikey = options.apikey === undefined ? secrets().anon_key : options.apikey;
  if (apikey) headers.set("apikey", apikey);
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  let body = options.body;
  if (options.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(options.json);
  }
  const response = await fetch(new URL(path, options.base ?? install.base), {
    method: options.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(120_000),
  }).catch((error: Error) => {
    // "fetch failed" alone says nothing; what failed is in its cause.
    const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
    throw new Error(`no answer to ${path}: ${error.message}${cause}`);
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  return { status: response.status, headers: response.headers, bytes, text, json: () => JSON.parse(text) };
}

/** A request written by hand, exactly as given - no client tidies the path or
 *  the name - and whatever comes back before the door closes. */
export async function raw(lines: string[], timeoutMs = 5000): Promise<{ text: string; timedOut: boolean }> {
  const connection = await Deno.connect({ hostname: "127.0.0.1", port: install.port });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      connection.close();
    } catch {
      // Already closed.
    }
  }, timeoutMs);
  const chunks: Uint8Array[] = [];
  try {
    await connection.write(new TextEncoder().encode(`${lines.join("\r\n")}\r\n\r\n`));
    const buffer = new Uint8Array(65536);
    while (true) {
      let read: number | null;
      try {
        read = await connection.read(buffer);
      } catch {
        break;
      }
      if (read === null) break;
      chunks.push(buffer.slice(0, read));
    }
  } finally {
    clearTimeout(timer);
    try {
      connection.close();
    } catch {
      // Closed by the door, or by the timer.
    }
  }
  const all = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return { text: new TextDecoder().decode(all), timedOut };
}

/** Whether something answers at an address of this computer's own. */
export async function connects(hostname: string, port: number, timeoutMs = 3000): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = Deno.connect({ hostname, port }).then((connection) => {
    connection.close();
    return true;
  }, () => false);
  const timeout = new Promise<boolean>((resolve) => timer = setTimeout(() => resolve(false), timeoutMs));
  try {
    return await Promise.race([attempt, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function sylou(...args: string[]) {
  return run("sh", [join(install.dir, "sylou"), ...args], { cwd: install.dir });
}

interface Container {
  id: string;
  service: string;
  /** The image it was made from, as the recipe named it. */
  image: string;
  running: boolean;
  exitCode: number;
  oneOff: boolean;
  /** The folder Compose made it from. */
  madeFrom: string;
  /** Network name -> this container's address on it. */
  networks: Record<string, string>;
  /** host address:port of each published port. */
  published: string[];
}

/** The part of `docker inspect` read here. */
interface Inspected {
  Id: string;
  Config: { Image: string; Labels: Record<string, string> };
  State: { Running: boolean; ExitCode: number };
  NetworkSettings: {
    Networks?: Record<string, { IPAddress: string }>;
    Ports?: Record<string, { HostIp: string; HostPort: string }[] | null>;
  };
}

export async function containers(): Promise<Container[]> {
  const ids = (await run("docker", ["ps", "-aq", "--filter", `label=com.docker.compose.project=${install.project}`]))
    .out.split(/\s+/).filter(Boolean);
  if (ids.length === 0) return [];
  const details = JSON.parse((await run("docker", ["inspect", ...ids])).out) as Inspected[];
  return details.map((detail) => ({
    id: detail.Id,
    service: detail.Config.Labels["com.docker.compose.service"],
    image: detail.Config.Image,
    running: detail.State.Running,
    exitCode: detail.State.ExitCode,
    oneOff: detail.Config.Labels["com.docker.compose.oneoff"] === "True",
    madeFrom: detail.Config.Labels["com.docker.compose.project.working_dir"] ?? "",
    networks: Object.fromEntries(
      Object.entries(detail.NetworkSettings.Networks ?? {}).map(([name, network]) => [name, network.IPAddress]),
    ),
    published: Object.values(detail.NetworkSettings.Ports ?? {}).flatMap((bindings) =>
      (bindings ?? []).map((binding) => `${binding.HostIp}:${binding.HostPort}`)
    ),
  }));
}

export async function service(name: string): Promise<Container> {
  const container = (await containers()).find((each) => each.service === name && each.running && !each.oneOff);
  assert(container, `${name} is not running`);
  return container;
}

/** The functions answer once the runtime is listening; `up --wait` cannot
 *  tell, because they have no health check of their own. */
export async function waitForFunctions(seconds = 120) {
  const deadline = Date.now() + seconds * 1000;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const answer = await http("/functions/v1/config");
      if (answer.status === 200) return;
      last = `${answer.status} ${answer.text.slice(0, 120)}`;
    } catch (error) {
      last = String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`the functions did not answer within ${seconds} s: ${last}`);
}

interface Target {
  name: string;
  host: string;
  port: number;
}

/** Deno inside the tools image, asking for TCP connections and nothing more.
 *  "reached" or the reason it was not. */
const PROBE = `
const targets = JSON.parse(Deno.args[0]);
const results = {};
await Promise.all(targets.map(async (target) => {
  const timeout = new Promise((resolve) => setTimeout(() => resolve("no answer in 4 s"), 4000));
  const attempt = Deno.connect({ hostname: target.host, port: target.port }).then(
    (connection) => { connection.close(); return "reached"; },
    (error) => String(error && error.message || error).slice(0, 100),
  );
  results[target.name] = await Promise.race([attempt, timeout]);
}));
console.log(JSON.stringify(results));
Deno.exit(0);
`;

/** What can be reached from inside a container (sharing its network, its
 *  name lookups included), or from a fresh one on a network. */
export async function probe(where: { container: string } | { network: string }, targets: Target[]) {
  const network = "container" in where ? `container:${where.container}` : where.network;
  const result = await run("docker", [
    "run",
    "--rm",
    "--network",
    network,
    "--entrypoint",
    "deno",
    // Away from the tools' own deno.json, with a cache of its own.
    "-w",
    "/tmp",
    "-e",
    "DENO_DIR=/tmp/deno",
    `ghcr.io/benjahardy/sylou-tools:${install.tag}`,
    "eval",
    PROBE,
    JSON.stringify(targets),
  ]);
  assertEquals(result.code, 0, `the probe did not run: ${result.err}`);
  return JSON.parse(result.out.trim().split("\n").pop() ?? "{}") as Record<string, string>;
}

/** psql, in the database's own image, on the inside network as postgres. */
export async function sql(query: string): Promise<string> {
  const result = await run("docker", [
    "run",
    "--rm",
    "--network",
    install.backend,
    "-e",
    "PGPASSWORD",
    "--entrypoint",
    "psql",
    install.dbImage,
    "-X",
    "-w",
    "-q",
    "-tA",
    "-h",
    "db",
    "-U",
    "postgres",
    "-d",
    "postgres",
    "-c",
    query,
  ], { env: { PGPASSWORD: secrets().pg_postgres_password } });
  assertEquals(result.code, 0, `psql: ${result.err}`);
  return result.out.trim();
}

/** The address of this computer on Docker's own bridge: where a container
 *  that has a way out finds the computer, and the stand-in Ollama with it. */
export async function computerAddress(): Promise<string> {
  const result = await run("docker", ["network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}"]);
  return result.out.trim();
}

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** An HS256 token, signed with whatever secret it is given. */
export async function sign(payload: Record<string, unknown>, secret: string): Promise<string> {
  const encode = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return `${unsigned}.${base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(unsigned))))}`;
}

// ---------------------------------------------------------------------------
// Files to import: a PDF and a Word document, made here
// ---------------------------------------------------------------------------

export const PDF_TYPE = "application/pdf";
export const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export function pdf(text: string): Uint8Array<ArrayBuffer> {
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A ZIP that stores its files as they are: enough for a .docx. */
function zip(files: [string, string][]): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = new TextEncoder().encode(content);
    const fileName = new TextEncoder().encode(name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, fileName.length, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, fileName.length, true);
    entry.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), fileName, data);
    central.push(new Uint8Array(entry.buffer), fileName);
    offset += 30 + fileName.length + data.length;
  }
  const centralSize = central.reduce((length, part) => length + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function docx(text: string): Uint8Array<ArrayBuffer> {
  return zip([
    [
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ],
    [
      "_rels/.rels",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ],
    [
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    ],
  ]);
}

// ---------------------------------------------------------------------------
// Accounts, and what they write and import
// ---------------------------------------------------------------------------

export interface Account {
  email: string;
  password: string;
  id: string;
  access: string;
  refresh: string;
}

export async function signIn(email: string, password: string) {
  const answer = await http("/auth/v1/token?grant_type=password", { json: { email, password } });
  assertEquals(answer.status, 200, `${email} could not sign in: ${answer.text}`);
  const body = answer.json();
  return { id: body.user.id as string, access: body.access_token as string, refresh: body.refresh_token as string };
}

/** Opens the one-time link that setup, add-user or reset-password printed: the
 *  page it leads to, and the session it opens. */
export async function openLink(printed: string): Promise<{ link: string; landing: string; session: string }> {
  const link = /(https?:\/\/\S+\/auth\/v1\/verify\?\S+)/.exec(printed)?.[1];
  assert(link, `no one-time link was printed: ${hide(printed)}`);
  const opened = await fetch(link, { redirect: "manual" });
  await opened.body?.cancel();
  const landing = opened.headers.get("location") ?? "";
  const session = new URLSearchParams(landing.split("#")[1]).get("access_token");
  assert(session, `the link opened no session: it led to ${landing.split("#")[0] || `nothing (${opened.status})`}`);
  return { link, landing, session };
}

/** A password set with that session, and a first sign-in with it. */
export async function setPassword(email: string, session: string): Promise<Account> {
  const password = `pt-${crypto.randomUUID()}`;
  const set = await http("/auth/v1/user", { method: "PUT", token: session, json: { password } });
  assertEquals(set.status, 200, set.text);
  return { email, password, ...(await signIn(email, password)) };
}

/** A project with a text in it. Its writing row is made with the project, by a
 *  trigger; the app saves into it, as here. */
export async function writeProject(who: Account, name: string, content: string): Promise<string> {
  const made = await http("/rest/v1/projects?select=id", {
    token: who.access,
    headers: { prefer: "return=representation", accept: "application/vnd.pgrst.object+json" },
    json: { name, user_id: who.id },
  });
  assertEquals(made.status, 201, made.text);
  const project = made.json().id as string;
  const writing = await http(`/rest/v1/writing_content?project_id=eq.${project}`, {
    method: "PATCH",
    token: who.access,
    headers: { prefer: "return=representation" },
    json: { content },
  });
  assertEquals(writing.status, 200, writing.text);
  assertEquals(writing.json().length, 1, writing.text);
  return project;
}

export async function upload(who: Account, path: string, bytes: Uint8Array<ArrayBuffer>, type: string): Promise<Answer> {
  const form = new FormData();
  form.append("cacheControl", "3600");
  form.append("", new Blob([bytes], { type }), path.split("/").pop());
  return await http(`/storage/v1/object/imports/${path}`, { token: who.access, body: form });
}

export async function importDocument(who: Account, project: string, name: string, bytes: Uint8Array<ArrayBuffer>, type: string) {
  const path = `${who.id}/${project}/${name}`;
  const stored = await upload(who, path, bytes, type);
  assertEquals(stored.status, 200, `upload of ${name}: ${stored.text}`);
  const row = await http("/rest/v1/imported_documents?select=id", {
    token: who.access,
    headers: { prefer: "return=representation", accept: "application/vnd.pgrst.object+json" },
    json: { project_id: project, file_name: name, file_path: path, file_size_bytes: bytes.length },
  });
  assertEquals(row.status, 201, `row for ${name}: ${row.text}`);
  return { path, id: row.json().id as string };
}
