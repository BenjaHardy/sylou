// The update test: one package set up and written in, then updated to another
// by the commands a person runs (T28, T49). package.yml hands it the newest
// published release and the build under test.
//
// It makes a whole install, on Sylou's usual port, and leaves it running. So
// it is skipped unless SYLOU_UPDATE_FROM and SYLOU_UPDATE_TO name the two
// packages' zips and SYLOU_UPDATE_DIR an empty folder to work in, and it stops
// before doing anything when Docker already holds an install.
//
// Run with: deno task test:update  (from sylou-local/)
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { fromFileUrl, join, resolve } from "https://deno.land/std@0.224.0/path/mod.ts";
import {
  type Account,
  annotate,
  containers,
  hide,
  http,
  importDocument,
  install,
  live,
  openLink,
  pdf,
  PDF_TYPE,
  readInstall,
  run,
  service,
  setInstall,
  setPassword,
  sha256,
  signIn,
  sql,
  sylou,
  waitForFunctions,
  writeProject,
} from "./live.ts";
import { compareVersions, MINIMUM_ENGINE } from "../tools/doctor.ts";

const FROM = Deno.env.get("SYLOU_UPDATE_FROM") ?? "";
const TO = Deno.env.get("SYLOU_UPDATE_TO") ?? "";
const ROOT = Deno.env.get("SYLOU_UPDATE_DIR") ?? "";

const given = [FROM, TO, ROOT].filter(Boolean).length;
if (given === 0) {
  console.log("update test: skipped - it was given no packages (see the top of tests/update.test.ts)");
} else if (given < 3) {
  // A misspelt name would otherwise pass for a run nobody asked for.
  throw new Error("SYLOU_UPDATE_FROM, SYLOU_UPDATE_TO and SYLOU_UPDATE_DIR go together: set all three, or none");
}

const FOLDER = resolve(ROOT, "sylou-local");
const BACKUPS = resolve(ROOT, "backups");
const MARKER = `marker-${crypto.randomUUID().slice(0, 8)}`;
const TEXT = `<p>Written before the update: ${MARKER}</p>`;
const DOCUMENT = pdf(`Sylou update test ${MARKER}`);

function update(name: string, fn: () => Promise<void>, options: { step?: boolean } = {}) {
  live(`update: ${name}`, fn, { ...options, ignore: given === 0 });
}

/** Unzipped as the guide says: over what is there, config/ left as it is. */
async function unpack(zip: string) {
  const unzipped = await run("unzip", ["-q", "-o", zip, "-d", ROOT]);
  assertEquals(unzipped.code, 0, unzipped.err);
}

/** The release in the folder, from the file `sylou doctor` reads it in. */
function release(): string {
  return /^version=(.+)$/m.exec(Deno.readTextFileSync(join(FOLDER, "VERSION")))?.[1] ?? "unknown";
}

/** How a command ended: its last lines say why it stopped. */
function ending(command: { out: string; err: string }): string {
  return [command.out, command.err].map((text) => hide(text).trimEnd().slice(-1600)).join("\n");
}

/** What an update may change: the release, the door's address on the inside
 *  network, and how many migrations are applied. */
async function state() {
  const { networks } = await service("web");
  const migrations = Number(await sql("select count(*) from sylou_local.migrations"));
  return { release: release(), address: networks[install.backend], migrations };
}

/** Sylou's own parts stopped, then started with the door first, as Docker may
 *  when the computer starts. After a fresh setup the door is the last of them
 *  and holds the last address, which an update gives back to it: a letter box
 *  still looking for it there would pass. Started first, it has to move. */
async function restartDoorFirst() {
  const ids: string[] = [];
  for (const name of ["web", "gateway", "functions", "entry"]) ids.push((await service(name)).id);
  for (const command of ["stop", "start"]) {
    const done = await run("docker", [command, ...ids]);
    assertEquals(done.code, 0, done.err);
  }
  await waitForFunctions();
}

let alice: Account;
let project: string;
let documentPath: string;
/** What doctor said at the end of the update. */
let report: string;

update("the first package sets up, and is given an account, a text and a PDF", async () => {
  for (const list of [["ps", "-aq"], ["volume", "ls", "-q"]]) {
    const held = await run("docker", [...list, "--filter", "label=com.docker.compose.project=sylou"]);
    assertEquals(held.code, 0, held.err);
    assert(held.out.trim() === "", "Docker already holds a Sylou Local install: nothing was done");
  }
  Deno.mkdirSync(ROOT, { recursive: true });
  assertEquals([...Deno.readDirSync(ROOT)].length, 0, `${ROOT} is not empty: nothing was done`);

  await unpack(FROM);
  const email = "alice@example.com";
  const setup = await run("sh", [join(FOLDER, "sylou"), "setup", email], { cwd: FOLDER });
  assertEquals(setup.code, 0, `\`sylou setup\` stopped:\n${ending(setup)}`);
  setInstall(await readInstall(FOLDER));
  await waitForFunctions();

  alice = await setPassword(email, (await openLink(setup.out)).session);
  project = await writeProject(alice, "Kept", TEXT);
  documentPath = (await importDocument(alice, project, "kept.pdf", DOCUMENT, PDF_TYPE)).path;
}, { step: true });

update("the second package unzipped over it, `sylou update` runs to its end (T28, T49)", async () => {
  await restartDoorFirst();
  const before = await state();
  await unpack(TO);

  const started = Date.now();
  const updated = await sylou("update", BACKUPS);
  const seconds = Math.round((Date.now() - started) / 1000);
  const end = updated.out.indexOf("==> Updated.");
  assert(end >= 0, `\`sylou update\` stopped:\n${ending(updated)}`);
  report = updated.out.slice(end);

  setInstall(await readInstall(FOLDER));
  const after = await state();
  annotate(
    "notice",
    "Update test",
    `${before.release} to ${after.release}: \`sylou update\` took ${seconds} s and applied ` +
      `${after.migrations - before.migrations} new migration(s). ` +
      (after.address === before.address
        ? `The door kept its address, ${after.address}, so a letter box that remembers the old one would pass this run.`
        : `The door moved from ${before.address} to ${after.address}.`),
  );
}, { step: true });

update("the door and the functions answer, and the same account signs in", async () => {
  assertEquals((await http("/")).status, 200);
  await waitForFunctions();
  alice = { ...alice, ...(await signIn(alice.email, alice.password)) };
});

update("the text is the same, and the PDF byte for byte (T49)", async () => {
  const writing = await http(`/rest/v1/writing_content?project_id=eq.${project}&select=content`, { token: alice.access });
  assertEquals(writing.status, 200, writing.text);
  assertEquals(writing.json(), [{ content: TEXT }]);
  const file = await http(`/storage/v1/object/imports/${documentPath}`, { token: alice.access });
  assertEquals(file.status, 200, `the PDF is gone: ${file.text.slice(0, 200)}`);
  assertEquals(await sha256(file.bytes), await sha256(DOCUMENT), "the PDF came back changed");
});

update("every part runs the image the second package names, and every migration is applied (T28)", async () => {
  const found: Record<string, string> = {};
  for (const part of await containers()) {
    if (!part.oneOff) found[part.service] = `${part.image} ${part.running ? "running" : `exit ${part.exitCode}`}`;
  }
  const named: Record<string, string> = {};
  for (const [name, image] of Object.entries(install.images)) {
    named[name] = `${image} ${name === "migrate" ? "exit 0" : "running"}`;
  }
  assertEquals(found, named);

  const files = [...Deno.readDirSync(fromFileUrl(new URL("../../supabase/migrations/", import.meta.url)))]
    .filter((file) => file.name.endsWith(".sql"))
    .map((file) => file.name.replace(/\.sql$/, ""));
  const applied = (await sql("select version from sylou_local.migrations")).split("\n");
  assertEquals(applied.sort(), files.sort());
});

update("the backup it made first holds the text and the PDF", async () => {
  const made = [...Deno.readDirSync(BACKUPS)].map((folder) => folder.name);
  assertEquals(made.length, 1, `backups made: ${made.join(", ")}`);
  const read = (name: string) => Deno.readTextFile(join(BACKUPS, made[0], name));
  assert((await read("data.sql")).includes(MARKER), "the text is not in the backup");
  assert((await read("files.tar")).includes(MARKER), "the PDF is not in the backup");
  assert((await read("manifest.txt")).includes("schema_version:"), "the backup's manifest is not whole");
});

update("doctor names the new release and finds nothing to do", async () => {
  // Where Docker is older than doctor asks for, it says so: that one line is
  // about the computer, not the update.
  const engine = (await run("docker", ["version", "--format", "{{.Server.Version}}"])).out.trim();
  const olderDocker = compareVersions(engine, MINIMUM_ENGINE) < 0;
  for (const said of [report, (await sylou("doctor")).out]) {
    const lines = said.split("\n");
    assert(
      lines.some((line) => line.includes("This release") && line.includes(release())),
      `doctor does not name ${release()}:\n${said}`,
    );
    const toDo = lines.filter((line) => line.startsWith("[ do ]") && !(olderDocker && /^\[ do \] Docker +engine /.test(line)));
    assertEquals(toDo, []);
  }
});
