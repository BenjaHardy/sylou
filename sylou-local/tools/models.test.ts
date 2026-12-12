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
  about,
  copyName,
  DEEP_READ_FROM,
  DEEP_READ_TOKENS,
  filler,
  findWindow,
  fitsOnCard,
  type LoadedModel,
  LONGEST_READ_SECONDS,
  models,
  type Ollama,
  ollamaAt,
  OllamaRefused,
  placement,
  READ_TEST_TOKENS,
  readingSpeed,
  REASON_LENGTH,
  shorten,
  SLOW_TOKENS_PER_SECOND,
  tokensPerSecond,
  WINDOWS,
} from "./models.ts";

/** An Ollama on a computer whose graphics card and speeds we decide. */
function fakeOllama(options: {
  /** The largest window that sits wholly on the card; a larger one sits partly in memory. */
  fitsUpTo: number;
  /** The share on the card of a window larger than that: half, unless said. */
  spill?: number;
  /** Writing speed in tokens a second: 40 wholly on the card and 3 otherwise, unless said. */
  speed?: number;
  /** Reading speed for a window and a prompt of so many tokens: 2,000 a second, unless said. */
  reads?: (window: number, promptTokens: number) => number;
  /** The window the model was trained for, as Ollama says it. */
  trained?: number;
  /** Ollama says nothing about how fast it went. */
  untimed?: boolean;
  size?: number;
}) {
  const calls: string[] = [];
  const prompts: { name: string; tokens: number }[] = [];
  let loaded: LoadedModel[] = [];
  const made = new Set<string>();
  const size = options.size ?? 8_000_000_000;

  const ollama: Ollama = {
    tags: () => {
      calls.push("tags");
      return Promise.resolve(["mistral-nemo:latest"]);
    },
    trainedWindow: () => Promise.resolve(options.trained),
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
    generate: (name, prompt, predict) => {
      calls.push(`warm ${name}`);
      const window = Number(name.match(/-(\d+)k$/)?.[1] ?? 0) * 1024;
      const onCard = window <= options.fitsUpTo;
      const share = onCard ? 1 : options.spill ?? 0.5;
      loaded = [{ name: `${name}:latest`, size, size_vram: Math.floor(size * share) }];
      const tokens = Math.round(prompt.length / 4);
      prompts.push({ name, tokens });
      if (options.untimed) return Promise.resolve({});
      const writes = options.speed ?? (onCard ? 40 : 3);
      const reads = options.reads?.(window, tokens) ?? 2_000;
      return Promise.resolve({
        eval_count: predict,
        eval_duration: (predict / writes) * 1_000_000_000,
        prompt_eval_count: tokens,
        prompt_eval_duration: (tokens / reads) * 1_000_000_000,
      });
    },
    remove: (name) => {
      calls.push(`remove ${name}`);
      made.delete(name);
      return Promise.resolve();
    },
  };
  return { ollama, calls, made, prompts };
}

Deno.test("a copy is named for its model and its window", () => {
  assertEquals(copyName("mistral-nemo", 16384), "sylou-mistral-nemo-16k");
  assertEquals(copyName("mistral-nemo:latest", 8192), "sylou-mistral-nemo-8k");
  assertEquals(copyName("library/gemma4:12b", 32768), "sylou-gemma4-32k");
  assertEquals(copyName("qwen4:35b-a3b", 131072), "sylou-qwen4-128k");
});

Deno.test("where a model sits is read from what Ollama says it put on the card", () => {
  assertEquals(placement({ name: "x", size: 100, size_vram: 100 }), { onCard: 1, inMemory: 0 });
  assertEquals(placement({ name: "x", size: 100, size_vram: 30 }), { onCard: 0.3, inMemory: 70 });
  assertEquals(placement({ name: "x", size: 100 }), { onCard: 0, inMemory: 100 });
  assertEquals(placement(undefined), undefined);
  assert(fitsOnCard({ name: "x", size: 100, size_vram: 100 }));
  assert(!fitsOnCard({ name: "x", size: 100, size_vram: 60 }));
  assert(!fitsOnCard(undefined));
});

Deno.test("both speeds are read from what the generation said about itself", () => {
  assertEquals(tokensPerSecond({ eval_count: 40, eval_duration: 2_000_000_000 }), 20);
  assertEquals(tokensPerSecond({ eval_count: 0, eval_duration: 1 }), undefined);
  assertEquals(tokensPerSecond({}), undefined);
  assertEquals(readingSpeed({ prompt_eval_count: 4_000, prompt_eval_duration: 8_000_000_000 }), 500);
  assertEquals(readingSpeed({ prompt_eval_count: 4_000 }), undefined);
});

Deno.test("the test text is made up, about the size asked, and never starts the same way twice", () => {
  const first = filler(READ_TEST_TOKENS, "sylou-x-32k a");
  const second = filler(READ_TEST_TOKENS, "sylou-x-32k b");
  assert(first.startsWith("Timing test sylou-x-32k a.\n"), first.slice(0, 40));
  assert(first.split("\n")[0] !== second.split("\n")[0]);
  // About four characters a token, and not much more than asked for.
  assert(first.length >= READ_TEST_TOKENS * 4, `${first.length} characters`);
  assert(first.length < READ_TEST_TOKENS * 4 + 200, `${first.length} characters`);
  assert(first.endsWith("Now write a short story about the river and the mill."));
});

Deno.test("a duration is said the way people say it", () => {
  assertEquals(about(4), "a few seconds");
  assertEquals(about(33), "about 30 seconds");
  assertEquals(about(138), "about 2 minutes");
  assertEquals(about(275), "about 5 minutes");
});

Deno.test("the largest window fast enough is the one kept", async () => {
  const { ollama, calls, made } = fakeOllama({ fitsUpTo: 16384 });
  const { chosen, attempts } = await findWindow(ollama, "mistral-nemo", WINDOWS, () => {});

  assertEquals(chosen?.name, "sylou-mistral-nemo-16k");
  assertEquals(attempts.map((attempt) => attempt.window), [131072, 65536, 32768, 16384]);
  assertEquals(attempts.map((attempt) => attempt.tooSlow), ["writing", "writing", "writing", undefined]);
  // The ones too slow were taken away again; the one kept stayed.
  assert(calls.includes("remove sylou-mistral-nemo-32k"));
  assert(!calls.includes("remove sylou-mistral-nemo-16k"));
  assertEquals([...made], ["sylou-mistral-nemo-16k"]);
});

Deno.test("a model mostly in the computer's memory is kept when it is fast enough", async () => {
  // Qwen4 35B-A3B under Unsloth Studio on a 12 GB laptop card: most of it in
  // memory, yet about 55 tokens a second written and 476 read.
  const { ollama, made } = fakeOllama({ fitsUpTo: 0, spill: 0.3, speed: 55, reads: () => 1_000 });
  const lines: string[] = [];
  const { chosen } = await findWindow(ollama, "qwen4:35b-a3b", WINDOWS, (line) => lines.push(line));

  assertEquals(chosen?.name, "sylou-qwen4-128k");
  assertEquals(chosen?.onCard, 0.3);
  const said = lines.join("\n");
  assertStringIncludes(said, "  writes about 55 tokens a second, reads about 1000 a second");
  assertStringIncludes(said, "  about 30% of it is on the graphics card, and about 6 GB of it in the computer's memory");
  assertStringIncludes(said, "  fast enough: a full window reads in about 2 minutes");
  assertEquals([...made], ["sylou-qwen4-128k"]);
});

Deno.test("a window that takes too long to read is not kept, and a smaller one is tried", async () => {
  // 128k at 600 a second is about 3.6 minutes; 64k is under 2.
  const { ollama } = fakeOllama({ fitsUpTo: 0, spill: 0.3, speed: 55, reads: () => 600 });
  const lines: string[] = [];
  const { chosen, attempts } = await findWindow(ollama, "qwen4:35b-a3b", WINDOWS, (line) => lines.push(line));

  assertEquals(chosen?.name, "sylou-qwen4-64k");
  assertEquals(attempts[0].tooSlow, "reading");
  assert(131072 / 600 > LONGEST_READ_SECONDS && 65536 / 600 <= LONGEST_READ_SECONDS);
  assertStringIncludes(lines.join("\n"), "  a full window would take about 4 minutes to read (2.5 minutes at most); removing it");
});

Deno.test("from 64k up, reading is timed again further into the window", async () => {
  // Fast on a short text, slower on a long one: 128k and 64k fail the second test.
  const { ollama, prompts } = fakeOllama({
    fitsUpTo: 0,
    spill: 0.3,
    speed: 55,
    reads: (_window, tokens) => (tokens > READ_TEST_TOKENS * 2 ? 400 : 1_000),
  });
  const { chosen, attempts } = await findWindow(ollama, "qwen4:35b-a3b", WINDOWS, () => {});

  assertEquals(chosen?.name, "sylou-qwen4-32k");
  assertEquals(attempts.map((attempt) => [attempt.window, Math.round(attempt.readsPerSecond ?? 0)]), [
    [131072, 400],
    [65536, 400],
    [32768, 1_000],
  ]);
  // The long test ran only where the window is 64k or more, and the short one everywhere.
  const long = prompts.filter((prompt) => prompt.tokens >= DEEP_READ_TOKENS).map((prompt) => prompt.name);
  assertEquals(long, ["sylou-qwen4-128k", "sylou-qwen4-64k"]);
  assert(DEEP_READ_FROM === 65536);
  assertEquals(prompts.filter((prompt) => prompt.name === "sylou-qwen4-32k").length, 1);
});

Deno.test("no window larger than the model was trained for is tried", async () => {
  const { ollama, calls } = fakeOllama({ fitsUpTo: 16384, trained: 32768 });
  const lines: string[] = [];
  const { chosen, attempts, trained } = await findWindow(ollama, "mistral-nemo", WINDOWS, (line) => lines.push(line));

  assertEquals(trained, 32768);
  assertEquals(attempts.map((attempt) => attempt.window), [32768, 16384]);
  assertEquals(chosen?.name, "sylou-mistral-nemo-16k");
  assert(lines.includes("mistral-nemo was trained for windows up to 32k, so larger ones are not tried"), lines.join("\n"));
  assert(!calls.some((call) => call.includes("-128k") || call.includes("-64k")));
});

Deno.test("with none of a model on the card, one size too slow is enough to stop", async () => {
  const { ollama, made } = fakeOllama({ fitsUpTo: 0, spill: 0, speed: 3 });
  const { chosen, attempts } = await findWindow(ollama, "big-one", WINDOWS, () => {});
  assertEquals(chosen, undefined);
  assertEquals(attempts.length, 1);
  assertEquals([...made], []);
});

Deno.test("when Ollama says nothing about speed, only a copy wholly on the card is kept", async () => {
  const { ollama } = fakeOllama({ fitsUpTo: 16384, untimed: true });
  const lines: string[] = [];
  const { chosen, attempts } = await findWindow(ollama, "mistral-nemo", WINDOWS, (line) => lines.push(line));
  assertEquals(chosen?.name, "sylou-mistral-nemo-16k");
  assertEquals(attempts.length, 4);
  assertStringIncludes(lines.join("\n"), "Ollama did not say how fast it was; removing it");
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

Deno.test("a model too slow at every size is not kept", async () => {
  const { ollama, made } = fakeOllama({ fitsUpTo: 0 });
  const { chosen, attempts } = await findWindow(ollama, "big-one", WINDOWS, () => {});
  assertEquals(chosen, undefined);
  // Half of it was on the card each time, so every smaller size was worth a try.
  assertEquals(attempts.length, WINDOWS.length);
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
  /** The window the model was trained for: 32k, unless said. */
  trained?: number;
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
      case "/api/show":
        seen(`show ${model}`);
        return answer(200, {
          parameters: "",
          model_info: { "general.architecture": "qwen4exp", "qwen4exp.context_length": options.trained ?? 32768 },
        });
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
        // Read at 1,000 tokens a second; written at 40 a second on the card, 3 off it.
        const read = Math.round(String(body.prompt).length / 4);
        return answer(200, {
          model,
          response: "ok",
          done: true,
          prompt_eval_count: read,
          prompt_eval_duration: read * 1_000_000,
          eval_count: onCard ? 80 : 6,
          eval_duration: 2_000_000_000,
        });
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
  assertStringIncludes(run.err, "models: none of 32k, 16k, 8k can be used on this computer.");
  // Nothing was too slow: every size was refused, and that is what is said.
  assert(!run.err.includes("a reply needs"), run.err);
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

Deno.test("the copy kept is said to take no extra disk space, although `ollama list` shows its size", async () => {
  const run = await printed(() => models([BASE], { fetcher: ollamaOverHttp({ fitsUpTo: 32768 }).fetcher }));
  assertEquals(run.code, 0);
  assertStringIncludes(
    run.out,
    `sylou-qwen4-32k is a second name for ${BASE}: it uses the same files and takes no extra disk space, ` +
      "although `ollama list` shows the full size beside both names. To free the space, remove both names.",
  );
});

Deno.test("a model too slow at every size is told what fast enough means", async () => {
  const fake = ollamaOverHttp({ fitsUpTo: 0 });
  const run = await printed(() => models([BASE], { fetcher: fake.fetcher }));

  assertEquals(run.code, 1);
  assertStringIncludes(run.err, "models: none of 32k, 16k, 8k can be used on this computer.");
  assertStringIncludes(
    run.err,
    `models: a reply needs at least ${SLOW_TOKENS_PER_SECOND} tokens a second, and a full window must read within 2.5 minutes.`,
  );
  assert(!run.err.includes("the last reason Ollama gave"), run.err);
  assertEquals([...fake.copies.keys()], []);
});

Deno.test("a model trained for less than the smallest window is said so, and nothing is made", async () => {
  const fake = ollamaOverHttp({ fitsUpTo: 32768, trained: 4096 });
  const run = await printed(() => models([BASE], { fetcher: fake.fetcher }));

  assertEquals(run.code, 1);
  assertStringIncludes(run.err, `models: ${BASE} was trained for windows up to 4k, less than the smallest this tries (8k).`);
  assert(!fake.calls.some((call) => call.startsWith("create")), fake.calls.join("\n"));
});
