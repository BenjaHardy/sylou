# Model Configuration Reference

This document tracks how Sylou configures each LLM model across the four main edge functions (FLOW analysis, Chat, Editor actions, Context-prompt) and the two summary calls (document import, conversation memory).

**When to update this document:**

- A new model is added to `src/lib/models.ts`
- A temperature, effort, or thinking value is changed in `_temperatures.ts` or `_thinking.ts`
- Observed model behavior changes (e.g., a model's response quality changes after a provider update)

**Last updated:** December 2026

---

## Quick reference (API models)

| Model              | Provider  | Pricing (in/out per 1M) | Context (input token limit) | API ID               |
| ------------------ | --------- | ----------------------- | --------------------------- | -------------------- |
| Claude Sonnet 4.6  | Anthropic | $3.00 / $15.00          | 1M                          | `claude-sonnet-4-6`  |
| Claude Sonnet 5.5  | Anthropic | $2.00 / $10.00          | 1M                          | `claude-sonnet-5-5`  |
| Claude Opus 4.8    | Anthropic | $5.00 / $25.00          | 1M                          | `claude-opus-4-8`    |
| Claude Opus 5.5    | Anthropic | $4.00 / $20.00          | 1M                          | `claude-opus-5-5`    |
| Claude Fable 5.1   | Anthropic | $10.00 / $50.00         | 1M                          | `claude-fable-5-1`   |
| Mistral Large 3    | Mistral   | $0.50 / $1.50           | 256K                        | `mistral-large-2512` |
| Mistral Medium 3.5 | Mistral   | $1.50 / $7.50           | 256K                        | `mistral-medium-3-5` |
| Mistral Small 4    | Mistral   | $0.15 / $0.60           | 256K                        | `mistral-small-2603` |
| DeepSeek V4 Flash** | DeepSeek | $0.30 / $1.20 (peak)    | 1M                          | `deepseek-v4-flash`  |
| Z.ai GLM 5.3       | Mistral*  | $1.40 / $4.40           | 1M                          | `zai-glm-5-3`        |

*Pricing as of October 2026 (Anthropic pricing page, Mistral model cards, DeepSeek pricing page); verify against provider pricing pages before publishing. Cache reads: $0.30 Sonnet 4.6, $0.50 Opus 4.8, $0.20 Sonnet 5.5 and Opus 5.5, $0.25 Fable 5.1, $0.14 GLM 5.3 (cached input), $0.006 DeepSeek (cache hit).*

\* Z.ai GLM 5.3 is a **third-party open model** (Z.ai) hosted unmodified on
the Mistral API on EU infrastructure. It routes through Sylou's Mistral path
and uses the operator's `MISTRAL_API_KEY`. GLM 5.3 is reasoning-only: `reasoning_effort` accepts "low" | "high" | "max", 
where "low" and "max" are **GLM-only** levels (Mistral's own reasoning models
accept "high" | "none" and must never be configured with either).

\*\* `deepseek-v4-flash` is a legacy id: DeepSeek retired V4 Flash and serves
it with DeepSeek-V4.1-Flash at the Flash price (half price off-peak, outside
01:00–04:00 and 06:00–10:00 UTC on weekdays). The model runs in thinking
mode by default; Sylou flags the model as "experimental" and currently does not configure its thinking fields.

Local models (Ollama, Beta) are not in the table above (see [Local models](#local-models-ollama-beta)).

---

## Configuration by model × function

### FLOW (analysis)

The most analytically demanding function. All models targeted for determinism (temperature 0) when possible, with reasoning enabled where supported. Not all models are appropriate: the right ones need to show strong accuracy (being in line with the tester's own critical self-evaluation, and with no bias toward the user), repeatability (consistent outcomes from one run to another), and speed.

| Model              | Temperature                  | Thinking / Effort                                      | max_tokens (output) | Notes                                                                                           |
| ------------------ | ---------------------------- | ------------------------------------------------------ | ------------------- | ----------------------------------------------------------------------------------------------- |
| Claude Sonnet 4.6  | 0.0                          | thinking: off, effort: high (matches provider default) | 8192                | *Alternative* for FLOW; accuracy and repeatability. Actual use cost equivalent to Sonnet 5.5, with slightly poorer results (occasional confusion between pillars). |
| Claude Sonnet 5.5  | undefined (rejects any value) | thinking: adaptive, effort: xhigh                     | 24000               | *Recommended* for FLOW (default Anthropic option); accuracy and repeatability |
| Claude Opus 4.8    | undefined (model-controlled) | thinking: adaptive, effort: high                       | 24000               | Adaptive thinking; supplemented by Opus 5.5.         |
| Claude Opus 5.5    | undefined (rejects any value) | thinking: always on, effort: xhigh                    | 24000               | *Alternative* for FLOW; accuracy and repeatability. More expensive than Sonnet for seemingly equivalent outputs among our tests and edge cases, not recommended by default except for specific scenarios. |
| Claude Fable 5.1   | undefined (rejects any value) | thinking: always on, effort: medium                   | 24000               | *Not* recommended due to cost and speed; needs an Anthropic account with 30-day data retention. |
| Mistral Large 3    | 0.0                          | n/a (no reasoning support)                             | 8192                | *Not* recommended, strong inherent bias towards the user.                                       |
| Mistral Medium 3.5 | 0.0                          | reasoning_effort: off                                  | 8192                | *Not* recommended. Good repeatability, but strong Write pillar and provenance data lead to user-bias on other pillars. |
| Mistral Small 4    | 0.0                          | reasoning_effort: high                                 | 24000               | *Not* recommended, bias towards the user, poor repeatability.  |
| DeepSeek V4 Flash  | 0.0 (no effect in thinking mode) | provider default thinking mode (not configured)    | 8192                | *Not* recommended, bias towards the user, poor repeatability.  |
| Z.ai GLM 5.3       | 0.0                          | reasoning_effort: high                                 | 24000               | *Recommended* for FLOW (default Mistral option); accuracy and repeatability. |

**Rationale for FLOW settings:**

- max_tokens 24000 for reasoning models (in step with chat and context-prompt): thinking chunks consume output budget; insufficient headroom causes truncation and validation failures. FLOW is a single non-streamed call aborted at 145 s; an attempt the provider cut at the ceiling is not retried (the retry exists for format slips).
- Opus 4.7 and later, Sonnet 5.5 and Fable 5.1 are excluded from the temperature setting (any non-default sampling parameter returns 400).

---

### Chat

Conversational responses. The below thinking / effort is the default, and can be modified by the user in Sylou's settings.

| Model              | Temperature                  | Thinking / Effort                | max_tokens (output) | Notes                                                                 |
| ------------------ | ---------------------------- | -------------------------------- | ------------------- | --------------------------------------------------------------------- |
| Claude Sonnet 4.6  | 1.0                          | thinking: off, effort: high      | 4000                | Default chat behavior.                                                |
| Claude Sonnet 5.5  | undefined (rejects any value) | thinking: adaptive, effort: medium | 24000             | "Off" in the picker sends `between_tools`.                            |
| Claude Opus 4.8    | undefined (model-controlled) | thinking: adaptive, effort: high | 24000               | Adaptive thinking; raises max_tokens.                                 |
| Claude Opus 5.5    | undefined (rejects any value) | thinking: always on, effort: medium | 24000            | Thinking cannot be turned off; effort is the only control.            |
| Claude Fable 5.1   | undefined (rejects any value) | thinking: always on, effort: medium | 24000            | Same; the slowest and most expensive model.                           |
| Mistral Large 3    | 0.7                          | n/a                              | 4000                | Standard chat (to be replaced by Mistral Large 4).                     |
| Mistral Medium 3.5 | 0.7                          | reasoning_effort: high           | 24000               | Standard chat with reasoning enabled.                           |
| Mistral Small 4    | 0.7                          | reasoning_effort: none           | 4000                | Mistral "Speed tier" with no thinking chunk; for cheap, fast chat. |
| DeepSeek V4 Flash  | 1.0 (no effect in thinking mode) | provider default thinking mode (not configured) | 4000 | Cheap chat; the default thinking shares the plain ceiling. |
| Z.ai GLM 5.3       | 0.7                          | reasoning_effort: high           | 24000               | Third-party (Z.ai) via Mistral API; 1M context. "max" is its deep-reasoning level. |

**Rationale for Chat settings:**

- Temperature at provider default: 1.0 for Claude Sonnet and DeepSeek, 0.7 for Mistral; allows natural variation for conversational warmth.
- max_tokens 4000, 24000 for reasoning models: see [Output limits](#output-limits-max_tokens).
- Streams send an SSE keep-alive comment every 15 s for their whole life.
- NB: Chat uses 5-minutes prompt caching for token cost efficiency (more details below). 

---

### Editor actions (Translate, Fix Grammar, Rewrite, Simplify, Expand)

Inline rewrites and proposals from within the editor. Latency-sensitive.

| Model              | Temperature                  | Thinking / Effort                | max_tokens (output) | Notes                                           |
| ------------------ | ---------------------------- | -------------------------------- | ------------------- | ----------------------------------------------- |
| Claude Sonnet 4.6  | 1.0                          | thinking: off, effort: high      | 4000                | Fast inline action.                             |
| Claude Sonnet 5.5  | undefined (rejects any value) | thinking: adaptive, effort: low | 6000                | Low keeps the action snappy.                    |
| Claude Opus 4.8    | undefined (model-controlled) | thinking: adaptive, effort: high | 6000                | Adaptive thinking; raises max_tokens.           |
| Claude Opus 5.5    | undefined (rejects any value) | thinking: always on, effort: low | 6000               | Cannot turn thinking off; low is the lightest. |
| Claude Fable 5.1   | undefined (rejects any value) | thinking: always on, effort: low | 6000               | Same.                                           |
| Mistral Large 3    | 0.7                          | n/a                              | 4000                | Standard.                                       |
| Mistral Medium 3.5 | 0.7                          | reasoning_effort: none           | 4000                | No reasoning, editor actions should be snappy. |
| Mistral Small 4    | 0.7                          | reasoning_effort: none           | 4000                | Same as Medium for editor.                      |
| DeepSeek V4 Flash  | 1.0 (no effect in thinking mode) | provider default thinking mode (not configured) | 4000 | Standard.                            |
| Z.ai GLM 5.3       | 0.7                          | reasoning_effort: low            | 6000                | Cannot turn reasoning off; low is the lightest. |

**Rationale for Editor settings:**

- Reasoning disabled by default (or at the lightest level where the model cannot disable it): editor actions are short, standard, latency-sensitive; thinking-chunk overhead isn't justified.
- max_tokens 4000, 6000 with reasoning. NB: The selection window shows a notice (acknowledge to proceed) for selections beyond ~13,600 characters, and a reply the provider cut off at max_tokens arrives flagged `truncated` (through `src/lib/editor-limits.ts`).

---

### Context-prompt (work summarization, Ask/Propose actions)

Provides AI features with context grounded in the written work, used by Ask/Propose and underlying work summaries. This is in effect a 2-steps edge function: first, *summary* of the work; second, *response* to the user's prompt.

| Model | Temperature | Thinking / Effort(*) | max_tokens (summary) (output) | max_tokens (response) (output) | Notes |
|---|---|---|---|---|---|
| Claude Sonnet 4.6 | 1.0 | thinking: off, effort: high | 2000 | 4000 | |
| Claude Sonnet 5.5 | undefined (rejects any value) | thinking: adaptive, effort: medium (summary: low) | 4000 | 24000 | |
| Claude Opus 4.8 | undefined (model-controlled) | thinking: adaptive, effort: high (summary: off) | 2000 | 24000 | |
| Claude Opus 5.5 | undefined (rejects any value) | thinking: always on, effort: medium (summary: low) | 4000 | 24000 | |
| Claude Fable 5.1 | undefined (rejects any value) | thinking: always on, effort: medium (summary: low) | 4000 | 24000 | |
| Mistral Large 3 | 0.7 | n/a | 2000 | 4000 | |
| Mistral Medium 3.5 | 0.7 | reasoning_effort: high | 4000 | 24000 | |
| Mistral Small 4 | 0.7 | reasoning_effort: none | 2000 | 4000 | |
| DeepSeek V4 Flash | 1.0 (no effect in thinking mode) | provider default thinking mode (not configured) | 2000 | 4000 | |
| Z.ai GLM 5.3 | 0.7 | reasoning_effort: high (summary: low) | 4000 | 24000 | |

**Rationale for Context-prompt settings:**

- The response matches Chat defaults: context-prompt powers Ask/Propose user-facing features, so quality posture should align with chat. Just like Chat, the thinking / effort displayed above is the default, and it is affected by the user in Sylou's settings.
- (*)The summary keeps fixed settings (Claude 4.x without thinking, the 5.5 models and Fable 5.1 at low, GLM at low) whatever reasoning level the user picked in the settings. It runs before the stream starts and is a delta summary, not a reply, that should not require extensive thinking.
- max_tokens 4000/24000 for the response and 2000/4000 for the summary (plain / reasoning).

---

### Summaries (document import, conversation memory)

Two small summary calls outside the four functions above, both on the user's Chat model: `extract-text` writes the 3–5 sentence summary of an imported document (the index the assistant reads before deciding whether to open the full text prior to replying to the user), and `_shared/_conversation_memory.ts` maintains the rolling per-thread chat summary (TRANSPARENCY.md §5.5).

| Model | Temperature (document / memory) | Thinking / Effort | max_tokens (document summary) | max_tokens (conversation memory) | Notes |
|---|---|---|---|---|---|
| Claude Sonnet 4.6 | 1.0 / 0.3 | thinking: off, effort: high | 500 | 3000 | Standard. |
| Claude Sonnet 5.5 | undefined (rejects any value) | thinking: adaptive, effort: low | 2000 | 6000 | Low with the reasoning ceilings. |
| Claude Opus 4.8 | undefined (model-controlled) | thinking: off, effort: high | 500 | 3000 | No thinking on these calls. |
| Claude Opus 5.5 | undefined (rejects any value) | thinking: always on, effort: low | 2000 | 6000 | Low with the reasoning ceilings. |
| Claude Fable 5.1 | undefined (rejects any value) | thinking: always on, effort: low | 2000 | 6000 | Same. |
| Mistral Large 3 | 0.7 / 0.3 | n/a | 500 | 3000 | Standard. |
| Mistral Medium 3.5 | 0.7 / 0.3 | reasoning_effort: none | 500 | 3000 | Short summaries don't need reasoning. |
| Mistral Small 4 | 0.7 / 0.3 | reasoning_effort: none | 500 | 3000 | Same. |
| DeepSeek V4 Flash | 1.0 / 0.3 (no effect in thinking mode) | provider default thinking mode (not configured) | 500 | 3000 | Standard. |
| Z.ai GLM 5.3 | 0.7 / 0.3 | reasoning_effort: low | 2000 | 6000 | Low with the reasoning ceilings. |

**Rationale for Summary settings:**

- Document summaries reuse the chat temperature table; conversation memory uses `SUMMARY_TEMPERATURE` (0.3 — faithful carry-over over prose variety).
- max_tokens 500 / 2000 (document) and 3000 / 6000 (memory), plain / reasoning.
- The Claude settings live in `SUMMARY_THINKING` / `SUMMARY_EFFORT`, which the context-prompt writing summary uses too.

---

### User-selectable reasoning (chat and Ask/Propose)

Settings → Models lets each user pick a reasoning level for the selected chat model. It applies to chat replies and to the Ask/Propose response, replacing the default from the Chat and Context-prompt tables above; FLOW, editor actions, the Ask/Propose writing-summary call and the summary calls keep their fixed settings. The level in force is shown next to the model name above the chat. 

| Model | Options (default in bold) | Wire mapping |
|---|---|---|
| Claude Sonnet 4.6 | **Off**, Low, Medium, High | Off = thinking off, effort high; the others = adaptive thinking with that effort |
| Claude Sonnet 5.5 | Off, Low, **Medium**, High, Extra, Max (slow) | Off = `thinking: {type: "between_tools"}` at effort high; Extra = effort xhigh; Max = effort max |
| Claude Opus 4.8 | Off, Low, Medium, **High**, Extra, Max (slow) | as Sonnet 4.6; Extra = effort xhigh; Max = effort max (until October 2026 "Max" meant xhigh) |
| Claude Opus 5.5 | Low, **Medium**, High, Extra, Max (slow) | adaptive thinking cannot be turned off, so no Off; Extra = xhigh, Max = max |
| Claude Fable 5.1 | Low, **Medium**, High, Extra, Max (slow) | same |
| Mistral Medium 3.5 | Off, **High** | reasoning_effort omitted / high |
| Mistral Small 4 | **Off**, High | reasoning_effort omitted / high |
| Z.ai GLM 5.3 | Low, **High**, Max (slow) | reasoning_effort low / high / max |
| Mistral Large 3, DeepSeek V4 Flash | — | no reasoning control |

The max_tokens ceiling follows the choice: the reasoning ceiling applies whenever a level other than Off is in force. "Max (slow)" says slow because the delay is what the user sees; the thinking tokens are billed as output (a 30k-token think costs $0.30 on Sonnet 5.5, $0.60 on Opus 5.5, $1.50 on Fable 5.1) and can exhaust the 24k reasoning ceiling, which surfaces as an empty reply.

---

### Output limits (max_tokens)

Every call to a model comes with a limit on how much it can write: the max_tokens values in the tables above. It is a ceiling, not a target. A model stops once its answer is complete, so a limit costs nothing until it is reached. The limits are a safety net for two things:

- **Cost.** Output is the most expensive part of a call, and the limit stops a model that loops or overthinks from running up the bill.
- **Time.** The host ends a function after a while, whether or not the model has finished: after 150 s on Supabase's Free plan, and 400 s on Pro and above ([Supabase's limits](https://supabase.com/docs/guides/functions/limits)). FLOW ends earlier, at 145 s.

A model's thinking counts toward the same limit as its answer, so reasoning models get a higher one (24,000 tokens instead of 4,000 for a chat reply). When a model spends the whole limit on thinking, there is no answer; a lower reasoning level then helps more than a higher limit.

To change a limit, edit `OUTPUT_BUDGETS` (see [Where to find these settings in code](#where-to-find-these-settings-in-code)), then redeploy the edge functions. Keep the time in mind before raising one: in our tests, Opus 5.5 at Max took 227 s to write 24,000 tokens, which is already too long for the Free plan.

In [Sylou Local](setup-local.md), the code is inside the images, so you first need to [build them yourself](setup-local.md#checking-the-images). After that, `sylou update <backup folder>` builds them again each time you change the code.

---

### Prompt caching

Chat calls ask the provider to cache the prompt prefix, so that the next call that re-sends it (the tool loop's check calls within the same request, and the next turn of a lively exchange) reads it at the cache price instead of the full input price. Outputs are unaffected: the cache is the provider's own intermediate computation for the same bytes, and a changed byte simply misses.

| Provider | Mechanism | What Sylou sends (`CacheHint` on `callLLM`) |
|---|---|---|
| Anthropic | Explicit `cache_control` marks on content blocks; an entry lives 5 minutes from the start of the last request that read or wrote it; minimum cacheable prefix 1,024 tokens on Sonnet 4.6 and Opus 4.8, 512 on the 5.5 family and Fable 5.1 | A mark on the system block and, for the "conversation" scope, on the last message block (the first call, the loop's check calls, the no-tools call). The final call after a loop marks the system block only: its `tool_choice: none` drops the conversation entry by Anthropic's rules. |
| Mistral API (GLM 5.3 included) | `prompt_cache_key`, a routing hint without guarantee; 64-token blocks; cached tokens at 10 % of the input price | The thread id as the key |
| DeepSeek | Automatic | Nothing |

Anthropic prices: a cache write costs 1.25× the input price, a read 0.1× (0.05× on Opus 5.5, 0.025× on Fable 5.1). A written prefix that nothing reads within 5 minutes therefore costs 25 % more than an uncached one. 

Ask/Propose, FLOW, editor actions and the summary calls send no hint, on the basis that they are used on a more ad-hoc basis than Chat and are thus less likely to use the cache.

Verification: every call logs `[usage] {provider, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens}` (streams add `stream: true`). On the second call of a loop, or the second turn within 5 minutes, `cache_read_tokens` covers the previous prefix and `cache_write_tokens` only the delta. Zero reads on an unchanged conversation mean an invalidator: e.g. a changed byte resulting from web search or concise mode toggled, a document imported, removed or favourited, a changed reasoning level, a memory refresh (each an expected one-time miss).

The verbatim history window is anchored to the conversation memory (TRANSPARENCY.md §5.5) so that it only grows between refreshes (`fetchVerbatimWindow` in `_shared/_conversation_memory.ts`: the 20 newest messages the memory already covers, then everything after its watermark; the newest 70 messages before the first memory exists). A window sliding by one message per turn would miss on every turn past its size (byte changed early in the prompt with every single turn).

Turning it off: drop the `cache` option from the chat call sites in `chat/index.ts` (the loop forwards it); the router then sends exactly the previous bytes.

---

## Local models (Ollama, Beta)

An user can list models served by their own [Ollama](https://ollama.com) server with two settings (see `supabase/functions/.env.example`): `OLLAMA_URL`, the server's address as the functions reach it (with Docker Desktop, `http://host.docker.internal:11434`), and `OLLAMA_MODELS`, the model names as `ollama list` shows them, comma-separated. In Sylou Local, both go in `config/settings.env` ([setup-local.md](setup-local.md)). Unset, nothing changes. Each listed model is offered as `ollama/<name>` in the chat picker, in a group of its own with its window and whether it can use tools (the `config` function lists them to signed-in users only). Of note: FLOW analysis is currently not allowed with local models, and thus the FLOW picker doesn't list them.

Before every call, Sylou asks Ollama about the model (`/api/show`) and refuses it when:

- it has no context window of its own (`num_ctx`): Ollama would load it with a window sized to the GPU and silently drop whatever does not fit; in Sylou Local, `sylou models <name>` makes one with the largest window the computer runs fast enough (the copy takes no extra disk space);
- it is one of Ollama's cloud models, which would send the text off the machine. `OLLAMA_NO_CLOUD=1` on the Ollama server blocks them too.

| Function | On a local model |
|---|---|
| Chat | Yes, sized to the window before every call (fit or refuse). A smaller conversation memory (below); a favourite document that does not fit beside a full reply goes in as its summary; tools (documents, web search) only when Ollama lists the model's "tools" capability, a tool result cut to the room left; a prompt still too long after up to three early memory refreshes is refused, with a suggestion to start a new thread. |
| Editor actions | Yes, fit or refuse: a selection too long for the window is refused with a message. Favourites as above. |
| Document summaries | Yes. On failure the summary falls back to the document's first 500 characters, never to a cloud model. |
| Ask/Propose | Yes: both calls are sized before the first runs (600 tokens kept for the summary, 1,000 for the reply). The summary call gets no stored summary and writes a fresh one. Up to three early memory refreshes, then a refusal; favourites and tools as for chat. |
| FLOW analysis | No (400): currently, FLOW runs on cloud models only. |

Settings applied to every local model:

- `reasoning_effort: "none"`: thinking models otherwise reason by default and can spend the whole reply budget on it. Settings shows no reasoning control.
- No temperature (the model's own default) and no prompt-caching hint.
- Output ceilings: the plain `OUTPUT_BUDGETS`, cut to the room the window leaves while that room still holds a useful reply (1,000 tokens for chat and for an Ask/Propose reply, 600 for its summary, about the selection's length for an editor action, the full 500 for a document summary); otherwise the call is refused.
- A longer wait for the first word: 300 s instead of the cloud's 120 s.
- Token counts come from Ollama (`stream_options.include_usage`); local tokens do not count toward the monthly budget.
- Prompts are estimated at 3 bytes of text per token, plus 8 tokens per message, with 256 tokens of the window kept free (used when determining the available token budget).

**Letting a local model think.** If you'd like your local models to think before they answer, change two functions in `supabase/functions/_shared/`, then rebuild as described in [Output limits](#output-limits-max_tokens):

1. In `ollamaBody` (`_ollama.ts`), replace `"none"` with a level your model accepts, such as `"low"` or `"high"`.
2. In `resolveMaxTokens` (`_thinking.ts`), add `if (modelId.startsWith("ollama/")) return budget.reasoning;` as the first line. Without the higher limit, a model can spend all of it on thinking and never answer.

This applies to every call to a local model, summaries included, and works best with a large context window. Replies take longer, and these time limits still apply: 300 s for the model to start writing, or for its whole answer when tools are offered (`OLLAMA_LLM_TIMEOUT_MS` in `_llm.ts`); 60 s for a conversation-memory refresh (`MEMORY_TIMEOUT_MS` in `_conversation_memory.ts`); and 600 s for a whole request in Sylou Local (`workerTimeoutMs` in `sylou-local/functions/main.ts`).

Conversation memory (`localMemoryProfile`; chat, Ask and Propose), against the cloud values: a refresh every 20 uncovered messages from a window of 16,384 tokens, or every 10 below that window (cloud: 50); verbatim messages covering the 5 most recent messages before the latest summary (cloud: 20) + the subsequent ones; a stored summary of at most an eighth of the window and 12,000 characters (cloud: 12,000).

Local-only mode (`SYLOU_LOCAL_ONLY`, set by Sylou Local's `sylou local-only on`): every cloud provider counts as not configured, whatever keys are set, and web search is off. A call to a cloud model is refused.

---

## Where to find these settings in code

| Setting                                       | File                                          | Notes                                                                                             |
| --------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Model registry (which models exist)           | `src/lib/models.ts`                           | Pricing, labels, default chat model, the `flowTier` flag and the groupings behind the Settings pickers (by API for chat, by FLOW recommendation for FLOW). |
| Temperature per function × model              | `supabase/functions/_shared/_temperatures.ts` | Five tables: `FLOW_TEMPERATURE`, `CHAT_TEMPERATURE`, `EDITOR_TEMPERATURE`, `CONTEXT_TEMPERATURE`, `SUMMARY_TEMPERATURE` (conversation-memory consolidation, 0.3 — faithful carry-over over prose variety). |
| Claude thinking + effort per function × model | `supabase/functions/_shared/_thinking.ts`     | Tables: `*_THINKING`, `*_EFFORT`.                                                                 |
| Mistral reasoning_effort per function × model | `supabase/functions/_shared/_thinking.ts`     | Tables: `*_MISTRAL_EFFORT` (FLOW, CHAT, EDITOR, CONTEXT, SUMMARY).                                                                       |
| Reasoning-supported Mistral models            | `supabase/functions/_shared/_thinking.ts`     | `MISTRAL_REASONING_MODELS` set.                                                                   |
| max_tokens ceilings (plain / reasoning pairs) | `supabase/functions/_shared/_models.ts`       | `OUTPUT_BUDGETS`; `resolveMaxTokens()` in `_thinking.ts` picks the member that applies. If you change the one for editor actions, change `src/lib/editor-limits.ts` too: the selection window uses it to warn about long selections. |
| User-selectable reasoning (chat, Ask/Propose) | `supabase/functions/_shared/_thinking.ts`     | `CHAT_REASONING_OPTIONS`, `resolveReasoning()`; UI mirror `CHAT_REASONING_OPTIONS` in `src/lib/models.ts`. |
| Anthropic models without temperature          | `supabase/functions/_shared/_temperatures.ts` | `NO_TEMPERATURE_MODELS` set.                                                                      |
| Claude thinking rules per model               | `supabase/functions/_shared/_models.ts`       | `CLAUDE_ALWAYS_THINKING` (thinking cannot be turned off; forced on by `resolveThinking`), `CLAUDE_THINKING_OFF_BETWEEN_TOOLS` ("off" is sent as `between_tools`). |
| Refusal message                               | `supabase/functions/_shared/_llm.ts`          | `fallbackReplyText` (an explicit message on `stop_reason: "refusal"`, no fallback model). |
| Prompt caching                                | `supabase/functions/_shared/_llm.ts`          | `CacheHint` on `callLLM` (passed by `chat/index.ts`); Anthropic `cache_control` marks, Mistral `prompt_cache_key`; `[usage]` log lines carry the providers' cache fields (`normaliseUsage`). |
| Verbatim history window                       | `supabase/functions/_shared/_conversation_memory.ts` | `fetchVerbatimWindow`, `VERBATIM_TAIL` (20), `VERBATIM_CAP` (100): the memory-anchored window chat and context-prompt inject. A local model's profile (`localMemoryProfile`) keeps 5. |
| Local models (Ollama)                         | `supabase/functions/_shared/_ollama.ts`       | `listedOllamaModels` (`OLLAMA_URL`, `OLLAMA_MODELS`), `fetchLocalModelInfo` (window and tools from `/api/show`; refuses cloud models and models without `num_ctx`), `ollamaBody` (reasoning off, usage on streams). `isAllowedModel` in `_models.ts` admits the listed ones. |
| Sizing a call to a local window               | `supabase/functions/_shared/_fit.ts`          | `estimatePromptTokens`, `fitReply`, `cutToFit`, `tooLongError`; chat's own sizing in `chat/local.ts` (`LOCAL_EARLY_REFRESHES`, `LOCAL_CHAT_MIN_REPLY`). |
| Ask/Propose on a local window                 | `supabase/functions/context-prompt/local.ts`  | `fitLocalSummary`, `fitLocalConversation`, `fitLocalReply`; `LOCAL_SUMMARY_MIN_REPLY` (600), `LOCAL_ANSWER_MIN_REPLY` (1,000), `LOCAL_EARLY_REFRESHES` (3). |
| Favourites beside a local window              | `supabase/functions/_shared/_favourites.ts`   | `splitFavourites`: whole while a full reply still fits, else the stored summary. |
| Local-only mode                               | `supabase/functions/_shared/_local_only.ts`   | `localOnly` (`SYLOU_LOCAL_ONLY`), the refusal sentences, `webSearchConfigured`. |
| Budget counting                               | `supabase/functions/_shared/_billing.ts`      | `countsTowardBudget`: local models' tokens are not counted. |
| Server-side model allowlist + input limits    | `supabase/functions/_shared/_models.ts`       | `ALLOWED_MODELS` (gates the `model` request override), `INPUT_LIMITS` (request text ceilings), `CONTEXT_LIMIT_TOKENS` (per-model context windows, mirrors the registry). |
| FLOW imported-documents budget                | `supabase/functions/analysis/index.ts`        | `FLOW_IMPORTED_DOCS_BUDGET_TOKENS` cost ceiling; effective allowance = min(policy, model-window remainder after the never-truncated sections). |
| Provider request timeout                      | `supabase/functions/_shared/_llm.ts`          | `callLLM` `timeoutMs` — by default (`defaultTimeoutFor`) 120s for the cloud providers, 300s for `ollama/*`; analysis passes 145s (hosted request-idle limit is 150s); Brave web-search fetches use a 10s `AbortSignal.timeout`. A chat call that hits it is answered with a persisted notice (`PROVIDER_TIMEOUT_MESSAGE`), on every provider, so the explanation survives a thread switch; Ask/Propose report it in the selection window. |
| Body-level wire format (per provider)         | `supabase/functions/_shared/_llm.ts`          | `toAnthropicBody`, `toOpenAIBody`.                                                                |

---

## Known model-specific constraints

- **Claude Opus 4.7 and later, Sonnet 5.5, Fable 5.1**: Return 400 if `temperature` (or any sampling parameter) is set to a non-default value. Must omit the field entirely via `NO_TEMPERATURE_MODELS`.
- **Claude Opus 5.5 and Fable 5.1**: Thinking cannot be turned off (`disabled` and `budget_tokens` are 400s); effort is the only control, and Opus 5.5's API default is medium, so Sylou always sends effort explicitly. Fable 5.1 additionally requires an Anthropic organisation with 30-day data retention (zero-data-retention accounts get a 400) and has the slowest turns.
- **Claude Sonnet 5.5**: `thinking: {type: "disabled"}` is a 400; the lowest setting is `between_tools` (effort high or below, no other field), which Sylou sends for "Off".
- **Claude Sonnet 5.5, Opus 5.5, Fable 5.1**: Forced tool choice (`any`, a named tool) is a 400; Sylou's Anthropic FLOW path uses Structured Outputs and sends none. Inside a tool loop their thinking blocks are bound to the exact prefix that produced them (preserved thinking): Sylou echoes assistant turns as received and keeps the tool list on the final call with `tool_choice: none`.
- **Claude refusals**: a safety-classifier decline is an HTTP 200 with `stop_reason: "refusal"`; chat, Ask/Propose and editor actions show an explicit message, FLOW returns its own error, and no other model is tried.
- **Mistral Large 3**: Returns 422 if `reasoning_effort` is set. Field guarded by `MISTRAL_REASONING_MODELS` in `toOpenAIBody`.
- **Z.ai GLM 5.3**: Reasoning-only. `reasoning_effort` accepts "low" | "high" | "max"; omitting the field means the model's own default ("max"), and reasoning cannot be disabled.
- **Mistral Magistral models**: Reason natively; reject `reasoning_effort` parameter (not currently in Sylou's registry but worth noting if added).
- **Anthropic Structured Outputs**: Strips most JSON Schema constraints (`maxItems`, `minLength`, `maximum`, etc.). Schema sanitizer in `_llm.ts` handles this transparently.
- **Mistral API structured outputs**: FLOW sends its report schema as `response_format` (`json_schema`, `strict: true`) with no tools, and without the Anthropic sanitizer.
- **Ollama (OpenAI-compatible `/v1`)**: Ignores `num_ctx` and `tool_choice` in the request, and drops what overflows the window without an error. Sylou reads the window from `/api/show`, sizes every call, and offers no tools on a final call instead of `tool_choice: none`. A thinking model's reasoning arrives in a `reasoning` field, and a stream reports its token usage only when asked (`stream_options.include_usage`).

---

## Checklist: Adding a New (API) Model to Sylou

The below applies to models reached by API, and does not apply to Ollama local models, which are listed in `OLLAMA_MODELS` (see [Local models](#local-models-ollama-beta)).

1. Register the model in the frontend
   
    Add entry to MODELS array in src/lib/models.ts (id, label, provider, pricing, contextLimit, note).
    Add legacy alias to MODEL_LABELS if this model replaces an existing ID (so historical reports/chat messages still render a friendly label).
    Update DEFAULT_CHAT_MODEL and/or DEFAULT_FLOW_MODEL in src/lib/models.ts if this model becomes a new default.

2. Register the model in edge functions
   
    Add the model id to ALLOWED_MODELS in supabase/functions/_shared/_models.ts — requests naming a model not in this set are rejected with 400, so a model missing here is selectable in Settings but unusable via the request override.
   
    Add the model's context window to CONTEXT_LIMIT_TOKENS in the same file (a mirror of contextLimit in src/lib/models.ts): the FLOW imported-documents budget and the report's token-usage disclosure read it. A missing id falls back to a conservative 200k window.
   
    Update fallback model strings in each edge function that references a default:
   
        supabase/functions/chat/index.ts
        supabase/functions/analysis/index.ts
        supabase/functions/editor-action/index.ts
        supabase/functions/context-prompt/index.ts
        supabase/functions/extract-text/index.ts
   
    Add temperature entries in supabase/functions/_shared/_temperatures.ts for every function where behavior should differ from the provider default.
   
        For FLOW_TEMPERATURE, always use 0.0.
        For other functions, use the conservative provider default (e.g., 0.7 for Mistral, 1.0 for Claude/DeepSeek).
        If a model rejects any non-default temperature with HTTP 400, add it to NO_TEMPERATURE_MODELS.
   
    Add reasoning/effort entries in supabase/functions/_shared/_thinking.ts if the model supports configurable reasoning:
   
        Claude: add to every *_THINKING and *_EFFORT table (FLOW, CHAT, EDITOR, CONTEXT, SUMMARY; a test checks every Claude model is in every table). If the model cannot turn thinking off, add it to CLAUDE_ALWAYS_THINKING in _models.ts; if its "off" is `between_tools`, to CLAUDE_THINKING_OFF_BETWEEN_TOOLS.
        Mistral: add to the *_MISTRAL_EFFORT tables (FLOW, CHAT, EDITOR, CONTEXT, SUMMARY) and to the MISTRAL_REASONING_MODELS allowlist. A reasoning-only model needs an explicit level in every table (never "none").
        DeepSeek: deepseek-v4-flash is served in thinking mode by default (V4.1 Flash); its thinking / reasoning_effort fields are not configured yet (follow-up).
   
    Check NO_TEMPERATURE_MODELS in _temperatures.ts (Anthropic Opus 4.7+ rejects temperature).

    If users may pick the reasoning level, add the model's options to CHAT_REASONING_OPTIONS in _thinking.ts and to the mirror in src/lib/models.ts (ids, labels, default); the chat/context tables must name a combination one of the options covers (a test checks this).

3. Adjust token budgets (if needed)
   
    Review the `OUTPUT_BUDGETS` pairs in `_shared/_models.ts`. Only change these if the new model has a hard output limit lower than a current ceiling.
   
        resolveMaxTokens() picks the `reasoning` ceiling automatically when reasoning/thinking is enabled for the model, so the pairs typically stay the same.

4. Update schema defaults (if this is a new system default)
   
    Add a Supabase migration to update column defaults on profiles.preferred_chat_model and/or profiles.preferred_flow_model so new users inherit the new default.

5. Update documentation
   
    Add a row to the configuration tables (FLOW, Chat, Editor, Context-prompt) in this document.

6. Verify and test
   
    Deploy and inspect [callLLM] outbound logs for a test call. Verify:
   
        temperature matches the table value.
        thinking / effort / reasoning_effort are present and correct.
        max_tokens is scaled appropriately when reasoning is on.
        For Mistral at temperature: 0, top_p: 1 is auto-injected (avoids greedy-sampling errors).
        For FLOW on an Anthropic or Mistral API model, the report schema goes out as a structured output (output_config.format / response_format) with no tools, and a test analysis returns all four pillars. FLOW asks every Mistral API model for a structured output, so a new one must pass this check before it is offered for FLOW.

---

## References

- Anthropic thinking (adaptive thinking, effort, preserved thinking): https://platform.claude.com/docs/en/build-with-claude/thinking
- Anthropic Claude migration guide: https://platform.claude.com/docs/en/about-claude/models/migration-guide
- Anthropic Structured Outputs: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
- Mistral adjustable reasoning: https://docs.mistral.ai/capabilities/reasoning/adjustable
- Mistral model overview: https://docs.mistral.ai/getting-started/models/models_overview/
- Mistral model card, Z.ai GLM 5.3: https://docs.mistral.ai/models/zai-glm-5-3
- Z.ai GLM-5.3 guide (reasoning levels, reasoning-only): https://docs.z.ai/guides/llm/glm-5.3
