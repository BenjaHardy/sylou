// T50, for the images Supabase builds: does its newest self-hosting set have
// other versions of them than this recipe?
//
// Their flaws do not stop CI (scan-report.ts): Supabase's images move
// together, one tested set at a time (D20), and no rebuild of ours fixes one.
// A newer set is the moment there is something to take, so that is what fails
// here. A set that cannot be read fails too, and says so.
//
//   deno task supabase-set [<compose.yaml> <functions/Dockerfile>]
import { retry } from "https://deno.land/std@0.224.0/async/retry.ts";

const SUPABASE = "https://github.com/supabase/supabase";

/** The images from Supabase's set that a recipe or a Dockerfile names, with their versions. */
export function versions(text: string): Map<string, string> {
  const named = text.matchAll(/^\s*(?:image:|FROM)\s+["']?((?:supabase|postgrest)\/[\w.-]+):([\w.-]+)/gm);
  return new Map(Array.from(named, ([, image, version]) => [image, version]));
}

/** The newest set in `git ls-remote`'s answer. By number: v0.8.10 comes after v0.8.9. */
export function newestSet(refs: string): string | undefined {
  const sets = Array.from(refs.matchAll(/refs\/tags\/(self-hosted\/v(\d+)\.(\d+)\.(\d+))$/gm));
  const [newest] = sets.sort((a, b) => +b[2] - +a[2] || +b[3] - +a[3] || +b[4] - +a[4]);
  return newest?.[1];
}

/** Each of our images whose version is not the set's, and how the two differ. */
export function differences(ours: Map<string, string>, set: Map<string, string>): string[] {
  return Array.from(ours)
    .filter(([image, version]) => set.get(image) !== version)
    .map(([image, version]) => `${image}: ${version} here, ${set.get(image) ?? "not named"} in the set`);
}

async function listSets(): Promise<string> {
  const { success, stdout, stderr } = await new Deno.Command("git", {
    args: ["ls-remote", "--tags", "--refs", SUPABASE, "refs/tags/self-hosted/v*"],
  }).output();
  if (!success) throw new Error(new TextDecoder().decode(stderr).trim());
  return new TextDecoder().decode(stdout);
}

async function readRecipe(set: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/supabase/supabase/${set}/docker/docker-compose.yml`;
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`HTTP ${answer.status} from ${url}`);
  return await answer.text();
}

/** Fails with the reason, which GitHub shows on the run's own page. */
function fail(reason: string): never {
  const ci = Deno.env.get("GITHUB_ACTIONS") === "true";
  console.error(ci ? `::error title=T50 Supabase's set::${reason.replaceAll("\n", "%0A")}` : reason);
  Deno.exit(1);
}

if (import.meta.main) {
  const [recipe = "compose.yaml", dockerfile = "functions/Dockerfile"] = Deno.args;
  const ours = versions(await Deno.readTextFile(recipe) + "\n" + await Deno.readTextFile(dockerfile));
  if (ours.size === 0) fail(`${recipe} names no image of Supabase's`);

  const unread = (error: Error) => fail(`Supabase's newest set could not be read: ${error.cause ?? error}`);
  const set = newestSet(await retry(listSets).catch(unread)) ?? fail("Supabase's sets have no number this can read");
  const found = differences(ours, versions(await retry(() => readRecipe(set)).catch(unread)));
  if (found.length > 0) {
    fail([`Supabase has published ${set}:`, ...found, `${SUPABASE}/releases/tag/${set}`].join("\n"));
  }
  console.log(`Supabase's newest set, ${set}, has the same versions.`);
}
