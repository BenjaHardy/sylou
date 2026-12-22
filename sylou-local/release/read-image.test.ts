// The release's reads of the registry: one that fails is tried again, and
// never passes for an answer.
//
// Run with: deno task test  (from sylou-local/)
import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { fromFileUrl } from "https://deno.land/std@0.224.0/path/mod.ts";

const SCRIPT = fromFileUrl(new URL("read-image.sh", import.meta.url)).replaceAll("\\", "/");
const READ = ["ghcr.io/benjahardy/sylou-web@sha256:0123", "--format", "{{json .Image}}"];
const ANSWER = '{"config": {"User": "101"}}';

const noShell = await new Deno.Command("sh", { args: ["-c", "exit 0"] }).output().then(() => false, () => true);

/** Runs the script with a stand-in docker, whose first reads fail, and without the waiting. */
async function read(failures: number) {
  const standIns = `
    docker() { echo "asked: $*" >&2; [ "$attempt" -gt ${failures} ] && echo '${ANSWER}'; }
    sleep() { :; }
    . "${SCRIPT}"`;
  const { code, stdout, stderr } = await new Deno.Command("sh", { args: ["-c", standIns, "sh", ...READ] }).output();
  const errors = new TextDecoder().decode(stderr).trim().split("\n");
  return {
    code,
    answer: new TextDecoder().decode(stdout).trim(),
    reads: errors.filter((line) => line === `asked: buildx imagetools inspect ${READ.join(" ")}`).length,
    last: errors.at(-1) ?? "",
  };
}

Deno.test({
  name: "a read that fails is tried again, and only the answer comes back",
  ignore: noShell,
  fn: async () => {
    const { code, answer, reads } = await read(2);
    assertEquals({ code, answer, reads }, { code: 0, answer: ANSWER, reads: 3 });
  },
});

Deno.test({
  name: "five failed reads stop the release, and say which read it was",
  ignore: noShell,
  fn: async () => {
    const { code, answer, reads, last } = await read(5);
    assertEquals({ code, answer, reads }, { code: 1, answer: "", reads: 5 });
    assertStringIncludes(last, "::error title=Registry::");
    assertStringIncludes(last, READ[0]);
  },
});
