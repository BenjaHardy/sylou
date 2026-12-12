// `sylou models <model>`: the largest window that still runs on the graphics
// card.
//
// Ollama gives every model a 4,096-token window unless it is told otherwise,
// and quietly drops whatever does not fit in it. Sylou refuses a model with
// no window of its own, so this makes one: a copy of the model you name, with
// a window written into it, as large as the card can hold.
//
// It tries 32k, then 16k, then 8k, and keeps the first that runs fully on the
// card. A0's trap is handled first: Ollama will answer a request for one copy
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

export interface GenerateResult {
  eval_count?: number;
  eval_duration?: number;
}

/** The windows to try, largest first. */
export const WINDOWS = [32768, 16384, 8192];

/** What a copy is called: the model, shortened, with its window. */
export function copyName(base: string, window: number): string {
  const stem = base.split(":")[0].split("/").pop() ?? base;
  return `sylou-${stem}-${Math.round(window / 1024)}k`;
}

/** Fully on the card: what Ollama says it put there against its whole size. */
export function fitsOnCard(loaded: LoadedModel | undefined): boolean {
  if (!loaded || !loaded.size) return false;
  const onCard = loaded.size_vram ?? 0;
  return onCard >= loaded.size * 0.99;
}

/** Tokens a second, from what a generation reported about itself. */
export function tokensPerSecond(result: GenerateResult): number | undefined {
  if (!result.eval_count || !result.eval_duration) return undefined;
  return result.eval_count / (result.eval_duration / 1_000_000_000);
}

/**
 * Below this, a model is being read by the processor rather than the card,
 * whatever Ollama reports: A0 measured about 3.3 tokens a second on the
 * processor against tens on the card.
 */
export const SLOW_TOKENS_PER_SECOND = 8;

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
  loaded(): Promise<LoadedModel[]>;
  unload(name: string): Promise<void>;
  create(name: string, from: string, window: number): Promise<void>;
  warm(name: string): Promise<GenerateResult>;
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
    async warm(name) {
      const response = await json("/api/generate", {
        model: name,
        prompt: "Say ok.",
        stream: false,
        keep_alive: "2m",
        options: { num_predict: 16 },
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
  fits: boolean;
  tokensPerSecond?: number;
  /** Ollama's reason, when it would not make or load this copy. */
  refused?: string;
}

export interface Found {
  chosen?: Attempt;
  attempts: Attempt[];
}

/** Makes one copy and measures it, every loaded model unloaded first. */
async function measure(ollama: Ollama, base: string, name: string, window: number): Promise<Attempt> {
  await ollama.create(name, base, window);

  // A0: Ollama answers for one copy with another that is already loaded,
  // so a measurement taken now would be of the wrong thing.
  for (const model of await ollama.loaded()) await ollama.unload(model.name);

  const result = await ollama.warm(name);
  const speed = tokensPerSecond(result);
  const loaded = (await ollama.loaded()).find((model) => model.name.startsWith(name));
  const fits = fitsOnCard(loaded) && (speed === undefined || speed >= SLOW_TOKENS_PER_SECOND);
  return { window, name, fits, tokensPerSecond: speed };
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
 * Makes a copy per window, largest first, and keeps the first that runs on
 * the card. Every copy of these weights is unloaded before each measurement.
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

  for (const window of windows) {
    const name = copyName(base, window);
    log(`trying ${name} (${Math.round(window / 1024)}k)`);
    let kept = false;
    try {
      const attempt = await measure(ollama, base, name, window);
      attempts.push(attempt);
      const speed = attempt.tokensPerSecond ? `, about ${Math.round(attempt.tokensPerSecond)} tokens a second` : "";
      if (attempt.fits) {
        log(`  ${name} runs on the graphics card${speed}`);
        kept = true;
        return { chosen: attempt, attempts };
      }
      log(`  ${name} does not fit the graphics card${speed}; removing it`);
    } catch (error) {
      if (!(error instanceof OllamaRefused)) throw error;
      attempts.push({ window, name, fits: false, refused: error.reason });
      log(`  Ollama would not ${error.action} ${name}; ${error.action === "make" ? "skipping this size" : "removing it"}`);
      log(`  Ollama said: ${error.reason}`);
    } finally {
      if (!kept) await takeAway(ollama, name, log);
    }
  }

  return { attempts };
}

/** The windows of some attempts, as people say them: "32k and 16k". */
function sizes(attempts: Attempt[]): string {
  return attempts.map((attempt) => `${Math.round(attempt.window / 1024)}k`).join(" and ");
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

  const { chosen, attempts } = found;
  const refused = attempts.filter((attempt) => attempt.refused);
  if (!chosen) {
    console.error(
      `models: none of ${attempts.map((attempt) => `${Math.round(attempt.window / 1024)}k`).join(", ")} ran on the ` +
        "graphics card. A smaller model would: this one is read by the processor, which takes minutes rather " +
        "than seconds.",
    );
    if (refused.length) console.error(`models: the last reason Ollama gave: ${refused[refused.length - 1].refused}`);
    console.error(
      "models: another program using the graphics card (another AI app, a game) can cause this too. " +
        `Close it, then ${again}.`,
    );
    return 1;
  }

  console.log("");
  console.log(`models: ${chosen.name} is the one to use.`);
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
