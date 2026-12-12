// `sylou models <model>`: the largest window this computer runs fast enough.
//
// Ollama gives every model a 4,096-token window unless it is told otherwise,
// and quietly drops whatever does not fit in it. Sylou refuses a model with
// no window of its own, so this makes one: a copy of the model you name, with
// a window written into it. A copy is a second name for the same files, so it
// takes no extra disk space.
//
// It tries 128k, 64k, 32k, 16k and 8k - never more than the model was
// trained for - and keeps the first that is fast enough: it must write at
// least SLOW_TOKENS_PER_SECOND and read a full window within
// LONGEST_READ_SECONDS. Where the model sits does not decide: a
// mixture-of-experts model can keep most of itself in the computer's memory
// and still answer quickly.
//
// A0's trap is handled first: Ollama will answer a request for one copy
// with another copy of the same weights that is already loaded, so every copy
// is unloaded before a size is measured - otherwise the measurement is of
// something else entirely.
//
// Ollama may also refuse a copy outright: its runner can crash while
// loading it. A refusal counts as not fitting - Ollama's reason is printed,
// the copy is taken away, and the next size is tried. Whatever happens, no
// copy but the one kept is left behind.

export interface LoadedModel {
  name: string;
  size?: number;
  size_vram?: number;
}

/** What a generation reports about itself. */
export interface GenerateResult {
  eval_count?: number;
  eval_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
}

/** The windows to try, largest first. */
export const WINDOWS = [131072, 65536, 32768, 16384, 8192];

/** A window as people say it: "32k". */
function k(window: number): string {
  return `${Math.round(window / 1024)}k`;
}

/** What a copy is called: the model, shortened, with its window. */
export function copyName(base: string, window: number): string {
  const stem = base.split(":")[0].split("/").pop() ?? base;
  return `sylou-${stem}-${k(window)}`;
}

/** Where a loaded model sits: the share of it on the card, and the bytes left in the computer's memory. */
export function placement(loaded: LoadedModel | undefined): { onCard: number; inMemory: number } | undefined {
  if (!loaded || !loaded.size) return undefined;
  const onCard = Math.min(loaded.size_vram ?? 0, loaded.size);
  return { onCard: onCard / loaded.size, inMemory: loaded.size - onCard };
}

/** Fully on the card: what Ollama says it put there against its whole size. */
export function fitsOnCard(loaded: LoadedModel | undefined): boolean {
  return (placement(loaded)?.onCard ?? 0) >= 0.99;
}

/** Writing speed, in tokens a second, from what a generation reported about itself. */
export function tokensPerSecond(result: GenerateResult): number | undefined {
  if (!result.eval_count || !result.eval_duration) return undefined;
  return result.eval_count / (result.eval_duration / 1_000_000_000);
}

/** Reading speed, in tokens a second: how fast the generation read its prompt. */
export function readingSpeed(result: GenerateResult): number | undefined {
  if (!result.prompt_eval_count || !result.prompt_eval_duration) return undefined;
  return result.prompt_eval_count / (result.prompt_eval_duration / 1_000_000_000);
}

/**
 * Below this, a reply is too slow to wait for, wherever the model sits: A0
 * measured about 3.3 tokens a second on the processor against tens on the
 * card.
 */
export const SLOW_TOKENS_PER_SECOND = 8;

/** The most a full window may take to read: Ask and Propose read a document twice, within one request's 600 s (functions/main.ts). */
export const LONGEST_READ_SECONDS = 150;

/** The reading test, in tokens: enough to time, and quick even on a slow computer. */
export const READ_TEST_TOKENS = 4_000;

/** The writing test, in tokens. */
export const WRITE_TEST_TOKENS = 128;

/** From this window up, reading is timed again further into the window, where it is slower. */
export const DEEP_READ_FROM = 65536;

/** That second reading test, in tokens. */
export const DEEP_READ_TOKENS = 16_000;

/**
 * Made-up text of about `tokens` tokens (four characters each), never anyone's
 * writing, ending with a request for a short story. `label` starts it, so no
 * two tests share a beginning Ollama could answer from its cache.
 */
export function filler(tokens: number, label: string): string {
  const lines = [`Timing test ${label}.`];
  let length = lines[0].length;
  for (let i = 1; length < tokens * 4; i++) {
    const line = `Line ${i}: the river runs past the mill, and the bell rings ${(i % 7) + 1} times at noon.`;
    lines.push(line);
    length += line.length + 1;
  }
  return `${lines.join("\n")}\n\nNow write a short story about the river and the mill.`;
}

/** A duration as people say it: "about 40 seconds", "about 2 minutes". */
export function about(seconds: number): string {
  if (seconds < 10) return "a few seconds";
  if (seconds < 90) return `about ${Math.round(seconds / 10) * 10} seconds`;
  return `about ${Math.round(seconds / 60)} minutes`;
}

/** Bytes as people say them: "about 20 GB". */
function gigabytes(bytes: number): string {
  return `about ${Math.max(1, Math.round(bytes / 1_000_000_000))} GB`;
}

/** The longest reason printed: Ollama's can carry a crashed runner's last words. */
export const REASON_LENGTH = 300;

/** A reason on one line, cut to a length a terminal shows whole. */
export function shorten(text: string, max = REASON_LENGTH): string {
  const line = text.replace(/\s+/g, " ").trim();
  // Three plain dots: Windows shows this output in its own code page.
  return line.length <= max ? line : `${line.slice(0, max - 3).trimEnd()}...`;
}

/** Ollama answered, and the answer was no. */
export class OllamaRefused extends Error {
  readonly action: "make" | "load" | "remove";
  readonly status: number;
  /** Ollama's own words, on one line. */
  readonly reason: string;

  constructor(action: "make" | "load" | "remove", status: number, reason: string) {
    super(`Ollama would not ${action} the copy (${status}): ${reason}`);
    this.name = "OllamaRefused";
    this.action = action;
    this.status = status;
    this.reason = reason;
  }
}

/** Ollama gave no answer at all: it stopped, or is not there. */
export class OllamaUnreachable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OllamaUnreachable";
  }
}

/** The `error` of one line of an answer, if that line has one. */
function errorIn(line: string): string | undefined {
  try {
    const error = (JSON.parse(line) as { error?: unknown } | null)?.error;
    return typeof error === "string" && error.trim() ? error : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What went wrong, by an answer's own account: the `error` Ollama puts in it
 * (in the last line that has one, if it streamed), or nothing when all went
 * well. An error answer with no `error` is described by its text.
 */
async function refusalIn(response: Response): Promise<string | undefined> {
  const text = await response.text().catch(() => "");
  const said = text.split("\n").map(errorIn).filter((error) => error !== undefined).at(-1);
  if (said !== undefined) return shorten(said);
  if (response.ok) return undefined;
  return shorten(text) || `no reason given (answer ${response.status})`;
}

export type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface Ollama {
  tags(): Promise<string[]>;
  /** The window the model was trained for, when Ollama says. */
  trainedWindow(model: string): Promise<number | undefined>;
  loaded(): Promise<LoadedModel[]>;
  unload(name: string): Promise<void>;
  create(name: string, from: string, window: number): Promise<void>;
  /** Loads the copy if it is not loaded, reads `prompt` and writes at most `predict` tokens. */
  generate(name: string, prompt: string, predict: number): Promise<GenerateResult>;
  remove(name: string): Promise<void>;
}

/** Ollama over HTTP, with the one awkward call it has two spellings for. */
export function ollamaAt(address: string, fetcher?: Fetcher): Ollama {
  const send: Fetcher = fetcher ?? ((path, init) => fetch(`${address}${path}`, init));
  // No answer at all is told apart from an answer that says no.
  const call: Fetcher = async (path, init) => {
    try {
      return await send(path, init);
    } catch (error) {
      throw new OllamaUnreachable(shorten(error instanceof Error ? error.message : String(error)));
    }
  };
  const json = async (path: string, body: unknown, method = "POST") => {
    const response = await call(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return response;
  };

  return {
    async tags() {
      const response = await call("/api/tags");
      const body = await response.json().catch(() => ({}));
      return ((body as { models?: { name: string }[] }).models ?? []).map((model) => model.name);
    },
    async trainedWindow(model) {
      const response = await json("/api/show", { model });
      const body = await response.json().catch(() => ({}));
      const info = (body as { model_info?: Record<string, unknown> }).model_info ?? {};
      // Ollama names it after the model's architecture: `llama.context_length`.
      const trained = Object.entries(info).find(([key]) => key.endsWith(".context_length"))?.[1];
      return typeof trained === "number" && trained > 0 ? trained : undefined;
    },
    async loaded() {
      const response = await call("/api/ps");
      const body = await response.json().catch(() => ({}));
      return (body as { models?: LoadedModel[] }).models ?? [];
    },
    async unload(name) {
      await json("/api/generate", { model: name, keep_alive: 0 });
    },
    async create(name, from, window) {
      // Newer Ollama takes the window as a parameter; older ones take a
      // Modelfile. Try the first, fall back to the second. Neither as a
      // stream: streamed, a refusal is a line inside an answer that began
      // with 200 OK.
      const newer = await json("/api/create", {
        model: name,
        from,
        parameters: { num_ctx: window },
        stream: false,
      });
      const newerSaid = await refusalIn(newer);
      if (newer.ok && newerSaid === undefined) return;
      const older = await json("/api/create", {
        name,
        modelfile: `FROM ${from}\nPARAMETER num_ctx ${window}\n`,
        stream: false,
      });
      const olderSaid = await refusalIn(older);
      if (older.ok && olderSaid === undefined) return;
      // The answer to the older spelling is the reason only from an Ollama
      // that did not understand the newer one (400); otherwise it is noise.
      if (newer.status === 400 && older.status !== 400) {
        throw new OllamaRefused("make", older.status, olderSaid ?? "");
      }
      throw new OllamaRefused("make", newer.status, newerSaid ?? "");
    },
    async generate(name, prompt, predict) {
      const response = await json("/api/generate", {
        model: name,
        prompt,
        stream: false,
        keep_alive: "2m",
        options: { num_predict: predict },
      });
      if (!response.ok) throw new OllamaRefused("load", response.status, (await refusalIn(response)) ?? "");
      return await response.json().catch(() => ({}));
    },
    async remove(name) {
      const response = await json("/api/delete", { model: name, name }, "DELETE");
      const said = await refusalIn(response);
      // Not there is as good as removed: a copy Ollama would not make never was.
      if (response.ok || response.status === 404) return;
      throw new OllamaRefused("remove", response.status, said ?? "");
    },
  };
}

export interface Attempt {
  window: number;
  name: string;
  /** Kept: fast enough on this computer. */
  fits: boolean;
  /** Writing speed, in tokens a second. */
  tokensPerSecond?: number;
  /** Reading speed, in tokens a second: the slower of its tests. */
  readsPerSecond?: number;
  /** The share of the copy on the card, from 0 to 1. */
  onCard?: number;
  /** The bytes of the copy left in the computer's memory. */
  inMemory?: number;
  /** What made it too slow. */
  tooSlow?: "writing" | "reading";
  /** Ollama's reason, when it would not make or load this copy. */
  refused?: string;
}

export interface Found {
  chosen?: Attempt;
  attempts: Attempt[];
  /** The window the model was trained for, when Ollama says. */
  trained?: number;
}

/** Makes one copy and times it, every loaded model unloaded first. */
async function measure(ollama: Ollama, base: string, name: string, window: number): Promise<Attempt> {
  await ollama.create(name, base, window);

  // A0: Ollama answers for one copy with another that is already loaded,
  // so a measurement taken now would be of the wrong thing.
  for (const model of await ollama.loaded()) await ollama.unload(model.name);

  const test = await ollama.generate(name, filler(READ_TEST_TOKENS, `${name} a`), WRITE_TEST_TOKENS);
  const where = placement((await ollama.loaded()).find((model) => model.name.startsWith(name)));
  const attempt: Attempt = {
    window,
    name,
    fits: false,
    tokensPerSecond: tokensPerSecond(test),
    readsPerSecond: readingSpeed(test),
    onCard: where?.onCard,
    inMemory: where?.inMemory,
  };
  const writes = attempt.tokensPerSecond;
  let reads = attempt.readsPerSecond;

  // Untimed, only a copy wholly on the card is trusted, as before speeds were read.
  if (writes === undefined || reads === undefined) return { ...attempt, fits: (where?.onCard ?? 0) >= 0.99 };
  if (writes < SLOW_TOKENS_PER_SECOND) return { ...attempt, tooSlow: "writing" };
  if (window >= DEEP_READ_FROM && window / reads <= LONGEST_READ_SECONDS) {
    const deep = readingSpeed(await ollama.generate(name, filler(DEEP_READ_TOKENS, `${name} b`), 16));
    if (deep !== undefined) reads = Math.min(reads, deep);
  }
  if (window / reads > LONGEST_READ_SECONDS) return { ...attempt, readsPerSecond: reads, tooSlow: "reading" };
  return { ...attempt, readsPerSecond: reads, fits: true };
}

/** What timing one copy showed, a line each. */
function describe(attempt: Attempt): string[] {
  const { tokensPerSecond: writes, readsPerSecond: reads, onCard, inMemory } = attempt;
  const lines: string[] = [];
  if (writes !== undefined && reads !== undefined) {
    lines.push(`  writes about ${Math.round(writes)} tokens a second, reads about ${Math.round(reads)} a second`);
  }
  if (onCard !== undefined && onCard < 0.99) {
    lines.push(
      `  about ${Math.round(onCard * 100)}% of it is on the graphics card, and ${gigabytes(inMemory ?? 0)} ` +
        "of it in the computer's memory",
    );
  }
  if (attempt.fits) {
    lines.push(reads !== undefined ? `  fast enough: a full window reads in ${about(attempt.window / reads)}` : "  runs on the graphics card");
  } else if (attempt.tooSlow === "writing") {
    lines.push(`  writes too slowly to wait for (under ${SLOW_TOKENS_PER_SECOND} tokens a second); removing it`);
  } else if (attempt.tooSlow === "reading" && reads !== undefined) {
    lines.push(
      `  a full window would take ${about(attempt.window / reads)} to read ` +
        `(${LONGEST_READ_SECONDS / 60} minutes at most); removing it`,
    );
  } else {
    lines.push("  does not fit the graphics card, and Ollama did not say how fast it was; removing it");
  }
  return lines;
}

/**
 * Unloads and removes a copy that is not kept. It never throws: what went
 * wrong before it is the thing to report, and a copy it cannot remove is
 * named, with the command that removes it.
 */
async function takeAway(ollama: Ollama, name: string, log: (line: string) => void): Promise<void> {
  try {
    await ollama.unload(name);
  } catch {
    // Removing it is what matters, and that is tried either way.
  }
  try {
    await ollama.remove(name);
  } catch (error) {
    const why = error instanceof OllamaRefused ? error.reason : error instanceof Error ? error.message : String(error);
    log(`  could not remove ${name} (${why}); to remove it yourself: ollama rm ${name}`);
  }
}

/**
 * Makes a copy per window, largest first, and keeps the first that is fast
 * enough. Every copy of these weights is unloaded before each measurement.
 * A copy Ollama will not make or load counts as not fitting, and every copy
 * but the one kept is taken away again, whatever happened.
 */
export async function findWindow(
  ollama: Ollama,
  base: string,
  windows: number[] = WINDOWS,
  log: (line: string) => void = console.log,
): Promise<Found> {
  const attempts: Attempt[] = [];
  const trained = await ollama.trainedWindow(base);
  const tried = trained ? windows.filter((window) => window <= trained) : windows;
  if (trained && tried.length < windows.length) {
    log(`${base} was trained for windows up to ${k(trained)}, so larger ones are not tried`);
  }

  for (const window of tried) {
    const name = copyName(base, window);
    log(`trying ${name} (${k(window)})`);
    let kept = false;
    try {
      const attempt = await measure(ollama, base, name, window);
      attempts.push(attempt);
      for (const line of describe(attempt)) log(line);
      if (attempt.fits) {
        kept = true;
        return { chosen: attempt, attempts, trained };
      }
      // With none of it on the card, a smaller window is no faster.
      if (attempt.tooSlow && attempt.onCard !== undefined && attempt.onCard < 0.01) return { attempts, trained };
    } catch (error) {
      if (!(error instanceof OllamaRefused)) throw error;
      attempts.push({ window, name, fits: false, refused: error.reason });
      log(`  Ollama would not ${error.action} ${name}; ${error.action === "make" ? "skipping this size" : "removing it"}`);
      log(`  Ollama said: ${error.reason}`);
    } finally {
      if (!kept) await takeAway(ollama, name, log);
    }
  }

  return { attempts, trained };
}

/** The windows of some attempts, as people say them: "32k and 16k". */
function sizes(attempts: Attempt[]): string {
  return attempts.map((attempt) => k(attempt.window)).join(" and ");
}

export interface ModelsOptions {
  /** Answers in Ollama's place, for the tests. */
  fetcher?: Fetcher;
}

export async function models(args: string[], options: ModelsOptions = {}): Promise<number> {
  const base = args[0] ?? "";
  if (!base) {
    console.error("models: name the model to make a window for, for example\n  sylou models mistral-nemo");
    return 2;
  }
  const address = (Deno.env.get("OLLAMA_URL") ?? "http://host.docker.internal:11434").replace(/\/+$/, "");
  const ollama = ollamaAt(address, options.fetcher);
  const again = `run \`sylou models ${base}\` again`;

  try {
    const names = await ollama.tags();
    if (!names.some((name) => name === base || name.startsWith(`${base}:`))) {
      console.error(`models: Ollama does not have ${base}. Pull it first: ollama pull ${base}`);
      return 1;
    }
  } catch {
    console.error(`models: Ollama did not answer at ${address}.`);
    return 1;
  }

  let found: Found;
  try {
    found = await findWindow(ollama, base);
  } catch (error) {
    if (!(error instanceof OllamaUnreachable)) throw error;
    console.error(`models: Ollama stopped answering at ${address} (${error.message}). When it is back, ${again}.`);
    return 1;
  }

  const { chosen, attempts, trained } = found;
  const refused = attempts.filter((attempt) => attempt.refused);
  if (!chosen) {
    if (attempts.length === 0) {
      console.error(
        `models: ${base} was trained for windows up to ${k(trained ?? 0)}, less than the smallest this tries ` +
          `(${k(WINDOWS[WINDOWS.length - 1])}). Pick another model.`,
      );
      return 1;
    }
    console.error(`models: none of ${attempts.map((attempt) => k(attempt.window)).join(", ")} can be used on this computer.`);
    if (attempts.some((attempt) => attempt.tooSlow)) {
      console.error(
        `models: a reply needs at least ${SLOW_TOKENS_PER_SECOND} tokens a second, and a full window must read within ` +
          `${LONGEST_READ_SECONDS / 60} minutes. A smaller model would manage.`,
      );
    }
    if (refused.length) console.error(`models: the last reason Ollama gave: ${refused[refused.length - 1].refused}`);
    console.error(
      "models: another program using the graphics card (another AI app, a game) can cause this too. " +
        `Close it, then ${again}.`,
    );
    return 1;
  }

  console.log("");
  console.log(`models: ${chosen.name} is the one to use.`);
  console.log(
    `${chosen.name} is a second name for ${base}: it uses the same files and takes no extra disk space, ` +
      "although `ollama list` shows the full size beside both names. To free the space, remove both names.",
  );
  console.log("Add it to OLLAMA_MODELS in config/settings.env, then run `sylou start` again:");
  console.log("");
  console.log(`  OLLAMA_MODELS=${chosen.name}`);
  console.log("");
  if (refused.length) {
    console.log(
      `models: Ollama refused ${sizes(refused)} (see above). If another program was using the graphics card ` +
        `(another AI app, a game), close it, then ${again}: ${sizes(refused)} may fit then.`,
    );
    console.log("");
  }
  return 0;
}
