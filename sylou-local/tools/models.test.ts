// The window finder, against an Ollama that is not there: which window it
// keeps, what it removes, and the order of the calls - which is the part A0
// had to find out the hard way. Then against one that answers over HTTP and
// says no: what the finder makes of a refusal, and that no copy is left.
//
// Run with: deno task test  (from sylou-local/)
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  copyName,
  findWindow,
  fitsOnCard,
  type LoadedModel,
  models,
  type Ollama,
  ollamaAt,
  OllamaRefused,
  REASON_LENGTH,
  shorten,
  SLOW_TOKENS_PER_SECOND,
  tokensPerSecond,
  WINDOWS,
} from "./models.ts";

/** An Ollama with a graphics card of a size we decide. */
function fakeOllama(options: { fitsUpTo: number; speed?: number; size?: number }) {
  const calls: string[] = [];
  let loaded: LoadedModel[] = [];
  const made = new Set<string>();
  const size = options.size ?? 8_000_000_000;

  const ollama: Ollama = {
    tags: () => {
      calls.push("tags");
      return Promise.resolve(["mistral-nemo:latest"]);
    },
    loaded: () => {
      calls.push("loaded");
      return Promise.resolve([...loaded]);
    },
    unload: (name) => {
      calls.push(`unload ${name}`);
      loaded = loaded.filter((model) => model.name !== name);
      return Promise.resolve();
    },
    create: (name, from, window) => {
      calls.push(`create ${name} from ${from} at ${window}`);
      made.add(name);
      return Promise.resolve();
    },
    warm: (name) => {
      calls.push(`warm ${name}`);
      const window = Number(name.match(/-(\d+)k$/)?.[1] ?? 0) * 1024;
      const onCard = window <= options.fitsUpTo;
      loaded = [{ name: `${name}:latest`, size, size_vram: onCard ? size : Math.floor(size / 2) }];
      const speed = options.speed ?? (onCard ? 40 : 3);
      return Promise.resolve({ eval_count: speed * 2, eval_duration: 2_000_000_000 });
    },
    remove: (name) => {
      calls.push(`remove ${name}`);
      made.delete(name);
      return Promise.resolve();
    },
  };
  return { ollama, calls, made };
}

Deno.test("a copy is named for its model and its window", () => {
  assertEquals(copyName("mistral-nemo", 16384), "sylou-mistral-nemo-16k");
  assertEquals(copyName("mistral-nemo:latest", 8192), "sylou-mistral-nemo-8k");
  assertEquals(copyName("library/gemma4:12b", 32768), "sylou-gemma4-32k");
});

Deno.test("fitting the card means all of it is on the card", () => {
  assert(fitsOnCard({ name: "x", size: 100, size_vram: 100 }));
  assert(!fitsOnCard({ name: "x", size: 100, size_vram: 60 }));
  assert(!fitsOnCard({ name: "x", size: 100 }));
  assert(!fitsOnCard(undefined));
});

Deno.test("speed is read from what the generation said about itself", () => {
  assertEquals(tokensPerSecond({ eval_count: 40, eval_duration: 2_000_000_000 }), 20);
  assertEquals(tokensPerSecond({ eval_count: 0, eval_duration: 1 }), undefined);
  assertEquals(tokensPerSecond({}), undefined);
});

Deno.test("the largest window that fits is the one kept", async () => {
  const { ollama, calls, made } = fakeOllama({ fitsUpTo: 16384 });
  const { chosen, attempts } = await findWindow(ollama, "mistral-nemo", WINDOWS, () => {});

  assertEquals(chosen?.name, "sylou-mistral-nemo-16k");
  assertEquals(attempts.map((attempt) => attempt.window), [32768, 16384]);
  // The one that did not fit was taken away again; the one that did stayed.
  assert(calls.includes("remove sylou-mistral-nemo-32k"));
  assert(!calls.includes("remove sylou-mistral-nemo-16k"));
  assertEquals([...made], ["sylou-mistral-nemo-16k"]);
});

Deno.test("every copy is unloaded before a size is measured (A0's trap)", async () => {
  const { ollama, calls } = await Promise.resolve(fakeOllama({ fitsUpTo: 8192 }));
  await findWindow(ollama, "mistral-nemo", [32768, 8192], () => {});

  // For each attempt: create, then look at what is loaded, then unload it,
  // and only then warm the copy being measured.
  const create = calls.indexOf("create sylou-mistral-nemo-32k from mistral-nemo at 32768");
  const warm = calls.indexOf("warm sylou-mistral-nemo-32k");
  const lookedBetween = calls.slice(create, warm);
  assert(lookedBetween.includes("loaded"), "it measured without looking at what was already loaded");

  // The second attempt unloads the first copy before measuring its own.
  const secondWarm = calls.indexOf("warm sylou-mistral-nemo-8k");
  const before = calls.slice(0, secondWarm);
  assert(
    before.some((call) => call.startsWith("unload sylou-mistral-nemo-32k")),
    "the copy from the first attempt was still loaded when the second was measured",
  );
});

Deno.test("a model that only the processor can hold is not kept", async () => {
  const { ollama, made } = fakeOllama({ fitsUpTo: 0 });
  const { chosen, attempts } = await findWindow(ollama, "big-one", WINDOWS, () => {});
  assertEquals(chosen, undefined);
  assertEquals(attempts.length, 3);
  assertEquals([...made], []);
});

Deno.test("Ollama saying it is on the card is not enough when it answers at a crawl", async () => {
  // A0: /api/ps under-reported one model's size, so the speed decides too.
  const { ollama } = fakeOllama({ fitsUpTo: 32768, speed: SLOW_TOKENS_PER_SECOND - 5 });
  const { chosen } = await findWindow(ollama, "mistral-nemo", [32768], () => {});
  assertEquals(chosen, undefined);
});

// ---------------------------------------------------------------------------
// An Ollama that answers over HTTP, and can say no
// ---------------------------------------------------------------------------

const BASE = "qwen4:35b-a3b-q4_K_M";

/** Ollama's words for a runner that crashed loading a copy, as Ollama 0.40 gives them. */
const RUNNER_CRASHED =
  "llama-server process has terminated: exit status 0xc0000409: The system detected an overrun of a " +
  "stack-based buffer in this application. This overrun could potentially allow a malicious user to gain " +
  "control of this application.: CUDA error\nCUDA error: shared object initialization failed";

/** And for a card with too little room left on it. */
const OUT_OF_MEMORY =
  "llama-server startup failed before projector CPU offload retry: llama-server reported out-of-memory " +
  "during startup: CUDA error: out of memory\nCUDA error; error stopping failed process: TerminateProcess: " +
  "Access is denied.";

interface Refusals {
  /** The largest window that loads fully on the card. */
  fitsUpTo?: number;
  /** What Ollama says when it will not load the copy with this window. */
  refuseLoad?: (window: number) => string | undefined;
  /** What Ollama says when it will not make the copy with this window. */
  refuseMake?: (window: number) => string | undefined;
  /** What Ollama says when it will not remove a copy. */
  refuseRemove?: string;
  /** The one call that gets no answer at all, as when Ollama stops. */
  silentOn?: string;
}

/**
 * An Ollama that answers the finder's requests as a recent one does - the
 * newer spelling of create only, a refusal as `{"error": ...}` - and keeps
 * the copies it holds, so a test can see what was left behind.
 */
function ollamaOverHttp(options: Refusals) {
  const calls: string[] = [];
  const copies = new Map<string, number>();
  let loaded: LoadedModel[] = [];
  const size = 8_000_000_000;
  const answer = (status: number, body: unknown) => Response.json(body, { status });
  const seen = (call: string) => {
    calls.push(call);
    if (call === options.silentOn) throw new TypeError("error sending request: connection refused");
  };

  const fetcher = async (path: string, init?: RequestInit): Promise<Response> => {
    const request = new Request(new URL(path, "http://ollama.test"), init);
    const body = request.method === "GET" ? {} : await request.json();
    // Ollama takes "x" and "x:latest" for the same model.
    const model = String(body.model ?? body.name ?? "").replace(/:latest$/, "");

    switch (path) {
      case "/api/tags":
        seen("tags");
        return answer(200, { models: [BASE, ...copies.keys()].map((name) => ({ name })) });
      case "/api/ps":
        seen("ps");
        return answer(200, { models: loaded });
      case "/api/create": {
        if (!body.from) {
          seen(`create ${model} the older way`);
          return answer(400, { error: "neither 'from' or 'files' was specified" });
        }
        const window = Number(body.parameters?.num_ctx);
        seen(`create ${model} at ${window}`);
        const refusal = options.refuseMake?.(window);
        if (refusal) return answer(500, { error: refusal });
        copies.set(model, window);
        return answer(200, { status: "success" });
      }
      case "/api/generate": {
        seen(`${body.prompt ? "warm" : "unload"} ${model}`);
        const window = copies.get(model);
        if (window === undefined) return answer(404, { error: `model '${model}' not found` });
        if (!body.prompt) {
          loaded = loaded.filter((entry) => !entry.name.startsWith(model));
          return answer(200, { model, done: true, done_reason: "unload" });
        }
        const refusal = options.refuseLoad?.(window);
        if (refusal) return answer(500, { error: refusal });
        const onCard = window <= (options.fitsUpTo ?? 0);
        loaded = [{ name: `${model}:latest`, size, size_vram: onCard ? size : size / 2 }];
        return answer(200, { model, response: "ok", done: true, eval_count: onCard ? 80 : 6, eval_duration: 2_000_000_000 });
      }
      case "/api/delete":
        seen(`remove ${model}`);
        if (options.refuseRemove) return answer(500, { error: options.refuseRemove });
        if (!copies.delete(model)) return answer(404, { error: `model '${model}' not found` });
        loaded = loaded.filter((entry) => !entry.name.startsWith(model));
        return answer(200, {});
      default:
        return answer(404, { error: "404 page not found" });
    }
  };
  return { ollama: ollamaAt("http://ollama.test", fetcher), fetcher, calls, copies };
}

/** What a command printed, and the exit code it returned. */
async function printed(run: () => Promise<number>) {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...parts: unknown[]) => {
    out.push(parts.join(" "));
  };
  console.error = (...parts: unknown[]) => {
    err.push(parts.join(" "));
  };
  try {
    return { code: await run(), out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

Deno.test("a reason is one line, and only a long one is cut", () => {
  assertEquals(shorten("CUDA error\n  out of\tmemory "), "CUDA error out of memory");
  // Both refusals seen on a 12 GB card are shown whole.
  assertEquals(shorten(RUNNER_CRASHED), RUNNER_CRASHED.replaceAll("\n", " "));
  assertEquals(shorten(OUT_OF_MEMORY), OUT_OF_MEMORY.replaceAll("\n", " "));
  const long = shorten("word ".repeat(200));
  assert(long.length <= REASON_LENGTH, `${long.length} characters`);
  assert(long.endsWith("..."));
});

Deno.test("a copy Ollama will not load counts as not fitting, and the next size is tried", async () => {
  const fake = ollamaOverHttp({ fitsUpTo: 16384, refuseLoad: (window) => (window > 16384 ? RUNNER_CRASHED : undefined) });
  const lines: string[] = [];
  const { chosen, attempts } = await findWindow(fake.ollama, BASE, WINDOWS, (line) => lines.push(line));

  assertEquals(chosen?.name, "sylou-qwen4-16k");
  assertEquals(attempts.map((attempt) => [attempt.window, attempt.fits, attempt.refused]), [
    [32768, false, shorten(RUNNER_CRASHED)],
    [16384, true, undefined],
  ]);
  // Ollama's reason, on one line and whole: its last words are the useful ones.
  assert(lines.includes("  Ollama would not load sylou-qwen4-32k; removing it"), lines.join("\n"));
  assert(lines.includes(`  Ollama said: ${shorten(RUNNER_CRASHED)}`), lines.join("\n"));
  assertStringIncludes(lines.join("\n"), "CUDA error: shared object initialization failed");
  // The refused copy was taken away; the one that runs stayed.
  assert(fake.calls.includes("remove sylou-qwen4-32k"));
  assertEquals([...fake.copies.keys()], ["sylou-qwen4-16k"]);
});

Deno.test("when Ollama will load no copy, the command says why and leaves nothing behind", async () => {
  const fake = ollamaOverHttp({ refuseLoad: (window) => (window > 8192 ? RUNNER_CRASHED : OUT_OF_MEMORY) });
  const run = await printed(() => models([BASE], { fetcher: fake.fetcher }));

  assertEquals(run.code, 1);
  // Every size was tried, each with Ollama's reason.
  assertEquals(run.out.split("\n").filter((line) => line.startsWith("  Ollama said: ")).length, 3);
  assertStringIncludes(run.err, "models: none of 32k, 16k, 8k ran on the graphics card.");
  assertStringIncludes(run.err, `models: the last reason Ollama gave: ${shorten(OUT_OF_MEMORY)}`);
  assertStringIncludes(run.err, "another program using the graphics card (another AI app, a game)");
  assertStringIncludes(run.err, `Close it, then run \`sylou models ${BASE}\` again.`);
  assertEquals([...fake.copies.keys()], []);
});

Deno.test("a copy Ollama will not make is skipped, with Ollama's reason for it", async () => {
  const noRoom = "write manifest: there is not enough space on the disk";
  const fake = ollamaOverHttp({ fitsUpTo: 16384, refuseMake: (window) => (window > 16384 ? noRoom : undefined) });
  const lines: string[] = [];
  const { chosen, attempts } = await findWindow(fake.ollama, BASE, WINDOWS, (line) => lines.push(line));

  assertEquals(chosen?.name, "sylou-qwen4-16k");
  assertEquals(attempts[0].refused, noRoom);
  assert(lines.includes("  Ollama would not make sylou-qwen4-32k; skipping this size"), lines.join("\n"));
  assert(lines.includes(`  Ollama said: ${noRoom}`), lines.join("\n"));
  // The older spelling was tried too, and its "what?" is not given as the reason.
  assert(fake.calls.includes("create sylou-qwen4-32k the older way"));
  assert(!lines.join("\n").includes("neither 'from' or 'files'"));
  // A copy that was never made was never measured, and nothing is left of it.
  assert(!fake.calls.includes("warm sylou-qwen4-32k"));
  assertEquals([...fake.copies.keys()], ["sylou-qwen4-16k"]);
});

Deno.test("making a copy asks for one answer, and a refusal is found wherever Ollama puts it", async () => {
  const sent: { stream?: unknown }[] = [];
  const answering = (...answers: Response[]) => (_path: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return Promise.resolve(answers.shift() ?? Response.json({}));
  };

  // An Ollama that streams anyway: the refusal is a line in an answer that began with 200 OK.
  const streaming = ollamaAt(
    "http://ollama.test",
    answering(
      new Response('{"status":"using existing layer"}\n{"error":"no space left on device"}\n'),
      Response.json({ error: "neither 'from' or 'files' was specified" }, { status: 400 }),
    ),
  );
  const streamed = await assertRejects(() => streaming.create("sylou-x-8k", "x", 8192), OllamaRefused);
  assertEquals(streamed.reason, "no space left on device");
  assertEquals(sent.map((body) => body.stream), [false, false]);

  // An older Ollama does not know the newer spelling (400): its answer to the older one is the reason.
  const older = ollamaAt(
    "http://ollama.test",
    answering(
      Response.json({ error: "path or modelfile are required" }, { status: 400 }),
      Response.json({ error: "no space left on device" }, { status: 500 }),
    ),
  );
  const refused = await assertRejects(() => older.create("sylou-x-8k", "x", 8192), OllamaRefused);
  assertEquals([refused.status, refused.reason], [500, "no space left on device"]);
});

Deno.test("Ollama going quiet half-way is said plainly, and the copy is still taken away", async () => {
  const fake = ollamaOverHttp({ fitsUpTo: 32768, silentOn: "warm sylou-qwen4-32k" });
  const run = await printed(() => models([BASE], { fetcher: fake.fetcher }));

  assertEquals(run.code, 1);
  assertStringIncludes(run.err, "models: Ollama stopped answering at ");
  assertStringIncludes(run.err, "connection refused");
  // It stopped there: no smaller size was tried, and no verdict was given.
  assert(!fake.calls.some((call) => call.startsWith("create sylou-qwen4-16k")));
  assert(!run.err.includes("none of"));
  assertEquals([...fake.copies.keys()], []);
});

Deno.test("a copy Ollama will not remove is named, with the command that removes it", async () => {
  const fake = ollamaOverHttp({ fitsUpTo: 16384, refuseRemove: "permission denied" });
  const lines: string[] = [];
  const { chosen } = await findWindow(fake.ollama, BASE, WINDOWS, (line) => lines.push(line));

  assertEquals(chosen?.name, "sylou-qwen4-16k");
  assert(
    lines.includes("  could not remove sylou-qwen4-32k (permission denied); to remove it yourself: ollama rm sylou-qwen4-32k"),
    lines.join("\n"),
  );
});

Deno.test("a larger window refused and a smaller one kept: the other program is mentioned", async () => {
  const fake = ollamaOverHttp({ fitsUpTo: 16384, refuseLoad: (window) => (window > 16384 ? OUT_OF_MEMORY : undefined) });
  const run = await printed(() => models([BASE], { fetcher: fake.fetcher }));

  assertEquals(run.code, 0);
  assertStringIncludes(run.out, "  OLLAMA_MODELS=sylou-qwen4-16k");
  assertStringIncludes(run.out, "models: Ollama refused 32k (see above).");
  assertStringIncludes(run.out, `then run \`sylou models ${BASE}\` again: 32k may fit then.`);

  // With no refusal there is nothing to mention.
  const plain = await printed(() => models([BASE], { fetcher: ollamaOverHttp({ fitsUpTo: 16384 }).fetcher }));
  assertEquals(plain.code, 0);
  assert(!plain.out.includes("refused"), plain.out);
});
