// Whether an install's parts were made from another folder: the rule behind
// `sylou start` and `sylou update` after the folder was moved or renamed.
//
// Run with: deno task test  (from sylou-local/)
import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  COULD_NOT_READ,
  decide,
  MADE_ELSEWHERE,
  madeElsewhere,
  NOT_SET_UP_HERE,
  parseMovedFacts,
  SAME_FOLDER,
  sameFolder,
} from "./moved.ts";

const OLD = "C:\\Users\\Benj\\Desktop\\Sylou\\4c. Sylou-Local\\sylou-local-v0.8.0-rc.5\\sylou-local";
const NEW = "C:\\Users\\Benj\\Desktop\\Sylou\\4c. Sylou-Local\\sylou-local-v0.8.0-rc.6\\sylou-local";

/** A service's container, labelled as Compose labels it. */
function part(service: string, folder: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "com.docker.compose.project": "sylou",
    "com.docker.compose.service": service,
    "com.docker.compose.project.working_dir": folder,
    "com.docker.compose.oneoff": "False",
    ...extra,
  };
}

/** What Supabase's own developer tools leave with the same project name. */
const SUPABASE_CLI = { "com.docker.compose.project": "sylou", "com.supabase.cli.project": "sylou" };

Deno.test("a folder is the same folder however its path is written", () => {
  assert(sameFolder(NEW, NEW, "windows"));
  // Git Bash hands Compose C:/... where PowerShell hands it C:\...
  assert(sameFolder(NEW, NEW.replaceAll("\\", "/"), "linux"));
  assert(sameFolder(`${NEW}\\`, NEW, "windows"));
  // Windows does not tell upper case from lower case, and neither does a
  // drive-letter path read anywhere else.
  assert(sameFolder(NEW.toUpperCase(), NEW, "windows"));
  assert(sameFolder(NEW.toLowerCase(), NEW));
  // macOS neither, and it may hand out an accent decomposed.
  assert(sameFolder("/Users/hélène/Sylou", "/Users/he\u0301le\u0300ne/sylou", "macos"));
  // Linux does.
  assert(!sameFolder("/home/me/Sylou", "/home/me/sylou", "linux"));
  assert(sameFolder("/home/me/sylou/", "/home/me/sylou", "linux"));
  // A drive's root and the file system's root keep their separator.
  assert(sameFolder("C:\\", "c:/", "windows"));
  assert(sameFolder("/", "/", "linux"));
  assert(!sameFolder("C:\\", "C:\\sylou", "windows"));
  // Another folder is another folder.
  assert(!sameFolder(OLD, NEW, "windows"));
});

Deno.test("only a service's own container counts", () => {
  const found = madeElsewhere(
    [
      part("db", NEW),
      SUPABASE_CLI,
      // What `docker compose run` leaves when it is stopped: `down` does not
      // take it away, so it must not ask for a `down` on every start.
      part("tools", OLD, { "com.docker.compose.oneoff": "True" }),
      null,
      "not labels at all",
      { "com.docker.compose.project.working_dir": OLD },
    ],
    NEW,
    "windows",
  );
  assertEquals(found, []);
});

Deno.test("each other folder is named once, as Docker spells it", () => {
  const found = madeElsewhere(
    [part("storage", OLD), part("auth", OLD.toLowerCase()), part("rest", OLD), part("db", NEW), part("relay", "D:\\elsewhere")],
    NEW,
    "windows",
  );
  assertEquals(found, [OLD, "D:\\elsewhere"]);
});

Deno.test("an install started from this folder is left as it is, and nothing is said", () => {
  const verdict = decide({ platform: "windows", secretsHere: true, containers: [part("db", NEW), part("web", NEW)] }, NEW);
  assertEquals(verdict, { code: SAME_FOLDER, lines: [] });
  // Nothing at all, or nothing of Compose's: nothing to do either.
  assertEquals(decide({ platform: "linux", secretsHere: true, containers: [] }, "/srv/sylou").code, SAME_FOLDER);
  assertEquals(decide({ platform: "linux", secretsHere: false, containers: [SUPABASE_CLI] }, "/srv/sylou").code, SAME_FOLDER);
});

// What happened on 2026-12-11: the folder was renamed, and the first start
// from the new one made the parts with a folder of their own again but kept
// the ones handed only secrets.
Deno.test("parts made from another folder are made again from this one, and the old folder is named", () => {
  const verdict = decide(
    {
      platform: "windows",
      secretsHere: true,
      containers: [part("db", NEW), part("web", NEW), part("storage", OLD), part("auth", OLD), part("rest", OLD)],
    },
    NEW,
  );
  assertEquals(verdict.code, MADE_ELSEWHERE);
  const said = verdict.lines.join("\n");
  assertStringIncludes(said, "another folder");
  assertStringIncludes(said, OLD);
  assert(!said.includes(NEW), "the note named this folder as the other one");
  assertStringIncludes(said, "Your writing stays where it is");
});

Deno.test("a folder with no secrets of its own is never the one an install is moved to", () => {
  const verdict = decide({ platform: "linux", secretsHere: false, containers: [part("db", "/home/me/sylou-old")] }, "/home/me/sylou-new");
  assertEquals(verdict.code, NOT_SET_UP_HERE);
  const said = verdict.lines.join("\n");
  assertStringIncludes(said, "/home/me/sylou-old");
  assertStringIncludes(said, "nothing was changed");
  assertStringIncludes(said, "config folder");
  // Secrets the script could not say anything about count as none.
  assertEquals(decide({ platform: "linux", containers: [part("db", "/a")] }, "/b").code, NOT_SET_UP_HERE);
});

Deno.test("facts that cannot be read are said to be so, rather than read as nothing to do", () => {
  for (const text of ["", "not json", "{}", '{"containers":"db"}', "null"]) {
    assertEquals(parseMovedFacts(text), undefined, text);
  }
  assertEquals(decide(undefined, NEW).code, COULD_NOT_READ);
  assertEquals(decide({ containers: [] }, "").code, COULD_NOT_READ);
});

Deno.test("facts are read whatever the shell put at the head of them", () => {
  const facts = `{"platform":"windows","secretsHere":true,"containers":[${JSON.stringify(part("db", OLD))}]}`;
  assertEquals(parseMovedFacts(facts)?.containers?.length, 1);
  assertEquals(parseMovedFacts(`\uFEFF${facts}`)?.platform, "windows");
  // Docker's spelling, with its escapes, survives the trip.
  assertEquals(decide(parseMovedFacts(facts), NEW).lines.find((line) => line.includes("rc.5"))?.trim(), OLD);
});
