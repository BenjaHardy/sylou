// `sylou start` and `sylou update`, after the install's folder was moved or
// renamed.
//
// Docker keeps, on each container, the folder Compose made it from (the
// label com.docker.compose.project.working_dir), and hands the container the
// install's files - each secret, entry.conf, the database's two SQL files - by
// their full path. Once the folder has moved, a container made from the old
// one cannot start. Compose, run from the new folder, makes again only the
// parts whose own definition changed: a part handed nothing but secrets keeps
// pointing at the old folder, because where a secret's file lives is not part
// of what Compose compares. Each such part then fails to start, with "bind
// source path does not exist".
//
// The script on the computer hands over the labels of the install's
// containers; this decides whether any were made from another folder (D4).
// Taking them away is safe: what you write lives in Docker's volumes, which a
// `down` keeps, and `up` then makes every part again from this folder.

/** What the script on the computer found. */
export interface MovedFacts {
  platform?: "windows" | "macos" | "linux";
  /** Whether this folder holds secrets of its own (config/secrets, not empty). */
  secretsHere?: boolean;
  /** Each container's labels, as `docker inspect` gives them. */
  containers?: unknown[];
}

/** The answers, as exit codes the scripts act on. */
export const SAME_FOLDER = 0;
export const COULD_NOT_READ = 2;
export const MADE_ELSEWHERE = 3;
export const NOT_SET_UP_HERE = 4;

/**
 * Whether two paths name the same folder, as the computer would read them.
 *
 * Windows and macOS do not tell upper case from lower case in a folder's
 * name, so neither does this there. A trailing separator says nothing, a
 * backslash and a slash are the same separator, and a name with an accent
 * may arrive composed or decomposed (macOS hands out either).
 */
export function sameFolder(a: string, b: string, platform?: string): boolean {
  const drive = /^[A-Za-z]:[\\/]/;
  const caseBlind = platform === "windows" || platform === "macos" || drive.test(a) || drive.test(b);
  const tidy = (path: string) => {
    let text = path.normalize("NFC").replace(/\\/g, "/");
    while (text.length > 1 && text.endsWith("/") && !/^[A-Za-z]:\/$/.test(text)) text = text.slice(0, -1);
    return caseBlind ? text.toLowerCase() : text;
  };
  return tidy(a) === tidy(b);
}

function label(labels: unknown, name: string): string | undefined {
  if (!labels || typeof labels !== "object") return undefined;
  const value = (labels as Record<string, unknown>)[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * The folders other than `folder` that this install's containers were made
 * from, each named once, as Docker spells it.
 *
 * Only a service's own container counts. A container without the folder's
 * label was not made by Compose - Supabase's own developer tools label theirs
 * with the same project name, and nothing else. A one-off, what
 * `docker compose run` leaves when it is stopped, is not something `down`
 * takes away, so counting it would ask for the same `down` on every start.
 */
export function madeElsewhere(containers: unknown[], folder: string, platform?: string): string[] {
  const found: string[] = [];
  for (const labels of containers) {
    const from = label(labels, "com.docker.compose.project.working_dir");
    if (!from || !label(labels, "com.docker.compose.service")) continue;
    if (label(labels, "com.docker.compose.oneoff") === "True") continue;
    if (sameFolder(from, folder, platform)) continue;
    if (!found.some((known) => sameFolder(known, from, platform))) found.push(from);
  }
  return found;
}

/** The facts, from the text the script wrote; a byte-order mark is dropped. */
export function parseMovedFacts(text: string): MovedFacts | undefined {
  try {
    const facts = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (!facts || typeof facts !== "object" || !Array.isArray(facts.containers)) return undefined;
    return facts as MovedFacts;
  } catch {
    return undefined;
  }
}

/** What to do, and what to tell the person who asked. */
export function decide(facts: MovedFacts | undefined, folder: string): { code: number; lines: string[] } {
  if (!facts || !Array.isArray(facts.containers) || !folder) {
    return { code: COULD_NOT_READ, lines: [] };
  }
  const elsewhere = madeElsewhere(facts.containers, folder, facts.platform);
  if (elsewhere.length === 0) return { code: SAME_FOLDER, lines: [] };

  const named = elsewhere.map((path) => `      ${path}`);
  if (facts.secretsHere !== true) {
    // An install unpacked into a new folder and started there before its
    // config folder came with it: taking the running one away would leave
    // nothing that can start.
    return {
      code: NOT_SET_UP_HERE,
      lines: [
        "    Sylou was last started from another folder:",
        ...named,
        "    This folder has no secrets of its own yet, so nothing was changed. Run the command from",
        "    that folder, or copy its config folder into this one first.",
      ],
    };
  }
  return {
    code: MADE_ELSEWHERE,
    lines: [
      "    Sylou was last started from another folder:",
      ...named,
      "    Its parts are made again from this one. Your writing stays where it is.",
    ],
  };
}

/**
 * `moved <folder>`: the facts are in /facts.json, and the folder this install
 * runs from comes on the command line - the way it reaches Compose, so the
 * two are spelled alike.
 */
export async function moved(folder: string | undefined): Promise<number> {
  let text = "";
  try {
    text = await Deno.readTextFile("/facts.json");
  } catch {
    // Nothing to read: said below, like facts that cannot be read.
  }
  const { code, lines } = decide(parseMovedFacts(text), folder ?? "");
  if (code === COULD_NOT_READ) console.error("moved: no facts to read, or no folder to compare them with");
  for (const line of lines) console.log(line);
  return code;
}
