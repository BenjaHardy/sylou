// Deno unit tests for sanitizeAnthropicSchema, the body translators and
// fetchWithTimeout.
// Run with: deno test supabase/functions/_shared/_llm.test.ts
import { assertEquals, assert, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  extractDeltaText,
  extractProviderError,
  extractStopDetails,
  extractStopReason,
  extractStreamUsage,
  fallbackReplyText,
  isCutOffReply,
  normaliseUsage,
  isProviderTimeout,
  isRefusalStop,
  isThinkingDelta,
  isTruncatedStop,
  defaultTimeoutFor,
  fetchWithTimeout,
  normaliseResponse,
  providerConfigured,
  providerFor,
  ProviderTimeoutError,
  sanitizeAnthropicSchema,
  STRUCTURED_OUTPUT_MAX_TOKENS,
  STRUCTURED_OUTPUT_PARSE_FAIL,
  StructuredOutputError,
  supportsStructuredOutputs,
  toAnthropicBody,
  toOpenAIBody,
  type LLMMessage,
  type ProviderId,
} from "./_llm.ts";

Deno.test("no-op: allowlisted-only schema round-trips structurally identical", () => {
  const input = {
    type: "object",
    required: ["a"],
    description: "obj",
    properties: {
      a: { type: "string", description: "a string" },
      b: {
        type: "array",
        items: { type: "string" },
      },
    },
  };
  const snapshot = JSON.parse(JSON.stringify(input));
  const out = sanitizeAnthropicSchema(input);
  assertEquals(out, input);
  // Caller's input must not be mutated.
  assertEquals(input, snapshot);
});

Deno.test("strips numeric/length/format constraints and merges into description", () => {
  const out = sanitizeAnthropicSchema({
    type: "string",
    description: "Email",
    format: "email",
    maxLength: 256,
    minLength: 3,
  }) as Record<string, unknown>;
  assertEquals(out.type, "string");
  assert(!("format" in out));
  assert(!("maxLength" in out));
  assert(!("minLength" in out));
  // Single parenthetical, all hints collected.
  assertEquals(out.description, "Email (format: email, max 256 chars, min 3 chars)");
});

Deno.test("strips maxItems and uniqueItems; surfaces in description", () => {
  const out = sanitizeAnthropicSchema({
    type: "array",
    items: { type: "string" },
    maxItems: 4,
    uniqueItems: true,
  }) as Record<string, unknown>;
  assert(!("maxItems" in out));
  assert(!("uniqueItems" in out));
  assertEquals(out.description, "(max 4 items, unique items)");
});

Deno.test("minItems: keeps 0 and 1, strips others", () => {
  const keep0 = sanitizeAnthropicSchema({ type: "array", items: { type: "string" }, minItems: 0 }) as Record<string, unknown>;
  const keep1 = sanitizeAnthropicSchema({ type: "array", items: { type: "string" }, minItems: 1 }) as Record<string, unknown>;
  const strip2 = sanitizeAnthropicSchema({ type: "array", items: { type: "string" }, minItems: 2 }) as Record<string, unknown>;
  assertEquals(keep0.minItems, 0);
  assertEquals(keep1.minItems, 1);
  assert(!("minItems" in strip2));
  assertEquals(strip2.description, "(min 2 items)");
});

Deno.test("recurses into properties and anyOf branches", () => {
  const out = sanitizeAnthropicSchema({
    type: "object",
    properties: {
      score: {
        anyOf: [
          { type: "number", minimum: 0, maximum: 5 },
          { type: "null" },
        ],
      },
    },
  }) as any;
  const numericBranch = out.properties.score.anyOf[0];
  const nullBranch = out.properties.score.anyOf[1];
  assert(!("minimum" in numericBranch));
  assert(!("maximum" in numericBranch));
  assertEquals(numericBranch.type, "number");
  assertEquals(numericBranch.description, "(≥ 0, ≤ 5)");
  assertEquals(nullBranch, { type: "null" });
});

Deno.test("boolean schemas pass through unchanged", () => {
  assertEquals(sanitizeAnthropicSchema(true as unknown), true);
  assertEquals(sanitizeAnthropicSchema(false as unknown), false);
});

Deno.test("deep clone: mutating output does not affect input", () => {
  const input = {
    type: "object",
    properties: { a: { type: "string", description: "a" } },
  };
  const out = sanitizeAnthropicSchema(input) as any;
  out.properties.a.description = "MUTATED";
  assertEquals((input.properties.a as any).description, "a");
});

Deno.test("unknown future keys are stripped", () => {
  const out = sanitizeAnthropicSchema({
    type: "string",
    description: "x",
    someFutureConstraint: { foo: 1 },
  }) as Record<string, unknown>;
  assert(!("someFutureConstraint" in out));
  assert(typeof out.description === "string" && (out.description as string).includes("someFutureConstraint"));
});

Deno.test("toAnthropicBody: json_schema.name is kept internally but NOT forwarded in format", () => {
  const body = toAnthropicBody({
    model: "claude-sonnet-4-6",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 1024,
    json_schema: {
      name: "submit_flow_analysis",
      schema: { type: "object", properties: {} },
    },
  });
  const fmt = (body.output_config as any)?.format;
  assertEquals(fmt?.type, "json_schema");
  assert("schema" in fmt);
  assert(!("name" in fmt), "name must NOT appear in output_config.format — Anthropic rejects it");
});

// --- tool_choice threading (P2-3) ---

const SAMPLE_TOOL = {
  type: "function" as const,
  function: {
    name: "submit_flow_report",
    description: "Submit the FLOW report",
    parameters: { type: "object", properties: {} },
  },
};

Deno.test("toOpenAIBody: tools default to auto", () => {
  const body = toOpenAIBody({
    model: "deepseek-v4-flash",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 100,
    tools: [SAMPLE_TOOL],
  });
  assertEquals(body.tool_choice, "auto");
});

Deno.test("toOpenAIBody: an explicit tool_choice is respected", () => {
  const body = toOpenAIBody({
    model: "mistral-large-3",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 100,
    tools: [SAMPLE_TOOL],
    tool_choice: "none",
  });
  assertEquals(body.tool_choice, "none");
});

Deno.test("toOpenAIBody: no tools -> neither tools nor tool_choice in body", () => {
  const body = toOpenAIBody({
    model: "mistral-large-3",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 100,
    tool_choice: "none",
  });
  assert(!("tools" in body));
  assert(!("tool_choice" in body));
});

Deno.test("toOpenAIBody: reasoning_effort is emitted at any explicit level and omitted for none/undefined", () => {
  // GLM 5.3 (via Mistral) adds "low" to the vocabulary; the builder passes
  // every explicit level through unchanged and keeps "none" off the wire.
  for (const level of ["low", "high", "max"] as const) {
    const body = toOpenAIBody({ model: "zai-glm-5-3", messages: [], max_tokens: 10, reasoning_effort: level });
    assertEquals(body.reasoning_effort, level);
  }
  assert(!("reasoning_effort" in toOpenAIBody({ model: "mistral-medium-3-5", messages: [], max_tokens: 10, reasoning_effort: "none" })));
  assert(!("reasoning_effort" in toOpenAIBody({ model: "mistral-large-2512", messages: [], max_tokens: 10 })));
});

Deno.test("toAnthropicBody: json_schema path sends no tools/tool_choice even when given both", () => {
  const body = toAnthropicBody({
    model: "claude-sonnet-4-6",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 100,
    tools: [SAMPLE_TOOL],
    tool_choice: "none",
    json_schema: { name: "flow", schema: { type: "object", properties: {} } },
  });
  assert(!("tools" in body));
  assert(!("tool_choice" in body));
});

// --- Mistral reasoning-mode content arrays ---
// With reasoning_effort ≠ "none" (Medium 3.5 in chat/context-prompt),
// non-streaming message.content is an ARRAY of ThinkChunk + TextChunk.
// The string-only read dropped the whole answer → "No response generated."

Deno.test("normaliseResponse (OpenAI shape): reasoning array content yields the text chunks", () => {
  const norm = normaliseResponse("mistral", {
    choices: [{
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: [{ type: "text", text: "reasoning trace…" }] },
          { type: "text", text: "Hello! How can I help?" },
        ],
      },
    }],
    usage: { prompt_tokens: 12, completion_tokens: 34 },
  });
  assertEquals(norm.text, "Hello! How can I help?");
  assertEquals(norm.toolCalls, []);
  assertEquals(norm.usage, { input_tokens: 12, output_tokens: 34 });
});

Deno.test("normaliseResponse (OpenAI shape): plain string content is unchanged", () => {
  const norm = normaliseResponse("mistral", {
    choices: [{ message: { role: "assistant", content: "plain answer" } }],
  });
  assertEquals(norm.text, "plain answer");
});

Deno.test("normaliseResponse (OpenAI shape): tool_calls alongside a reasoning array still parse", () => {
  const norm = normaliseResponse("mistral", {
    choices: [{
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: [{ type: "text", text: "…" }] }],
        tool_calls: [{ id: "abc", function: { name: "web_search", arguments: '{"query":"x"}' } }],
      },
    }],
  });
  assertEquals(norm.text, "");
  assertEquals(norm.toolCalls, [{ id: "abc", name: "web_search", arguments: { query: "x" } }]);
});

Deno.test("normaliseResponse (OpenAI shape): assistantMessage echoes ONLY the contract fields", () => {
  // GLM 5.2 (via the Mistral API) decorates its response message with
  // `index` and 422-rejects it (`extra_forbidden`) when the assistant turn
  // is echoed back in a tool loop. The echo must be a whitelisted rebuild,
  // never the provider's raw object.
  const norm = normaliseResponse("mistral", {
    choices: [{
      index: 0,
      message: {
        role: "assistant",
        content: "calling a tool",
        index: 0,
        reasoning_content: "provider-side decoration",
        tool_calls: [{
          id: "abc",
          index: 0,
          function: { name: "web_search", arguments: '{"query":"x"}' },
        }],
      },
    }],
  });
  assertEquals(norm.assistantMessage, {
    role: "assistant",
    content: "calling a tool",
    tool_calls: [{
      id: "abc",
      type: "function",
      function: { name: "web_search", arguments: '{"query":"x"}' },
    }],
  });
});

Deno.test("normaliseResponse (OpenAI shape): reasoning-array content round-trips unchanged in the echo", () => {
  const chunks = [{ type: "thinking", thinking: [{ type: "text", text: "…" }] }];
  const norm = normaliseResponse("mistral", {
    choices: [{ message: { role: "assistant", content: chunks } }],
  });
  assertEquals(norm.assistantMessage, { role: "assistant", content: chunks });
});

Deno.test("normaliseResponse (OpenAI shape): null content echoes as empty string, no tool_calls key when none", () => {
  const norm = normaliseResponse("mistral", {
    choices: [{ message: { role: "assistant", content: null } }],
  });
  assertEquals(norm.assistantMessage, { role: "assistant", content: "" });
  assertEquals("tool_calls" in norm.assistantMessage, false);
});

Deno.test("extractDeltaText: array-of-chunks delta joins only the text chunks", () => {
  const delta = extractDeltaText({
    choices: [{
      delta: {
        content: [
          { type: "thinking", thinking: [] },
          { type: "text", text: "Hel" },
          { type: "text", text: "lo" },
        ],
      },
    }],
  }, "mistral");
  assertEquals(delta, "Hello");
});

// --- fetchWithTimeout (P3-7e): outbound-request timeout wiring ---
// Tested with an injected fetch so no network (or --allow-net) is needed.

Deno.test("fetchWithTimeout: aborts a fetch that never settles", async () => {
  const hangingFetch = (_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("The signal has been aborted", "AbortError")));
    });
  let caught: unknown = null;
  try {
    await fetchWithTimeout("https://example.invalid/", {}, 50, hangingFetch);
  } catch (err) {
    caught = err;
  }
  assert(caught instanceof ProviderTimeoutError, `unexpected: ${String(caught)}`);
  assert((caught as Error).message.includes("timed out after"));
});

Deno.test("fetchWithTimeout: passes a settled response through and clears the timer", async () => {
  const fastFetch = (_url: string, _init?: RequestInit) =>
    Promise.resolve(new Response("ok"));
  const res = await fetchWithTimeout("https://example.invalid/", {}, 50, fastFetch);
  assertEquals(await res.text(), "ok");
  // Give the (cleared) timer a chance to misfire if it wasn't cleared —
  // Deno's test sanitizer would also flag a leaked timer.
  await new Promise((resolve) => setTimeout(resolve, 80));
});

Deno.test("fetchWithTimeout: non-abort errors pass through unchanged", async () => {
  const failingFetch = (_url: string, _init?: RequestInit) =>
    Promise.reject(new Error("ECONNREFUSED"));
  let message = "";
  try {
    await fetchWithTimeout("https://example.invalid/", {}, 1000, failingFetch);
  } catch (err) {
    message = (err as Error).message;
  }
  assertEquals(message, "ECONNREFUSED");
});

// ── stop reasons (2026-09, large-selection safety) ────────────────────

Deno.test("isThinkingDelta: reasoning chunks of every provider are recognised, answer text is not", () => {
  // Mistral reasoning models / GLM via Mistral: content array with a thinking block.
  assert(isThinkingDelta({ choices: [{ delta: { content: [{ type: "thinking", thinking: [{ type: "text", text: "hmm" }] }] } }] }));
  assertEquals(isThinkingDelta({ choices: [{ delta: { content: [{ type: "text", text: "answer" }] } }] }), false);
  assertEquals(isThinkingDelta({ choices: [{ delta: { content: "answer" } }] }), false);
  // DeepSeek-style reasoning_content.
  assert(isThinkingDelta({ choices: [{ delta: { reasoning_content: "hmm" } }] }));
  assertEquals(isThinkingDelta({ choices: [{ delta: { reasoning_content: "", content: "x" } }] }), false);
  // Anthropic: thinking block start and thinking_delta; text_delta and text blocks are not.
  assert(isThinkingDelta({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }));
  assert(isThinkingDelta({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } }));
  assertEquals(isThinkingDelta({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } }), false);
  assertEquals(isThinkingDelta({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }), false);
  for (const junk of [null, undefined, "x", 42, {}, { choices: [] }, { choices: [{}] }]) {
    assertEquals(isThinkingDelta(junk), false, String(junk));
  }
});

Deno.test("extractStopReason: OpenAI finish_reason and Anthropic message_delta stop_reason; null otherwise", () => {
  assertEquals(extractStopReason({ choices: [{ delta: { content: "x" }, finish_reason: "length" }] }), "length");
  assertEquals(extractStopReason({ choices: [{ delta: { content: "x" } }] }), null);
  assertEquals(extractStopReason({ type: "message_delta", delta: { stop_reason: "max_tokens" } }), "max_tokens");
  assertEquals(extractStopReason({ type: "content_block_delta", delta: { text: "x" } }), null);
  assertEquals(extractStopReason(null), null);
  assertEquals(isTruncatedStop("length"), true);
  assertEquals(isTruncatedStop("max_tokens"), true);
  assertEquals(isTruncatedStop("stop"), false);
});

Deno.test("normaliseResponse: exposes the provider stop reason for both wire shapes", () => {
  const anthropic = normaliseResponse("anthropic", { content: [{ type: "text", text: "hi" }], stop_reason: "max_tokens" });
  assertEquals(anthropic.stopReason, "max_tokens");
  const openai = normaliseResponse("mistral", { choices: [{ message: { content: "hi" }, finish_reason: "stop" }] });
  assertEquals(openai.stopReason, "stop");
  const none = normaliseResponse("mistral", { choices: [{ message: { content: "hi" } }] });
  assertEquals(none.stopReason, null);
});

// ── Anthropic assistant turns echoed as received (2026-10) ──────────────
// Inside a tool-use turn the API wants the thinking blocks back complete and
// unmodified; the 5.5 family binds them to the prefix that produced them.

const ANTHROPIC_TURN = [
  { type: "thinking", thinking: "", signature: "sig-1" },
  { type: "redacted_thinking", data: "opaque" },
  { type: "text", text: "Let me check." },
  { type: "tool_use", id: "toolu_1", name: "web_search", input: { query: "x" } },
];

const ECHOED_TOOL_CALL = {
  id: "toolu_1",
  type: "function" as const,
  function: { name: "web_search", arguments: "{\"query\":\"x\"}" },
};

Deno.test("normaliseResponse (Anthropic): keeps the content blocks as received on the assistant message", () => {
  const norm = normaliseResponse("anthropic", { content: ANTHROPIC_TURN, stop_reason: "tool_use" });
  assertEquals(norm.text, "Let me check.");
  assertEquals(norm.toolCalls, [{ id: "toolu_1", name: "web_search", arguments: { query: "x" } }]);
  assertEquals(norm.assistantMessage.raw_content, ANTHROPIC_TURN);
  assertEquals(norm.assistantMessage.content, "Let me check.");
  assertEquals(norm.assistantMessage.tool_calls, [ECHOED_TOOL_CALL]);
  // A reply with no blocks (a refusal before any output) carries no raw_content.
  const empty = normaliseResponse("anthropic", { content: [], stop_reason: "refusal" });
  assertEquals("raw_content" in empty.assistantMessage, false);
  // The OpenAI shape never sets it.
  const openai = normaliseResponse("mistral", { choices: [{ message: { content: "hi" } }] });
  assertEquals("raw_content" in openai.assistantMessage, false);
});

Deno.test("toAnthropicBody: an assistant turn with raw_content is echoed verbatim, thinking blocks included", () => {
  const body = toAnthropicBody({
    model: "claude-sonnet-5-5",
    max_tokens: 100,
    messages: [
      { role: "user", content: "search x" },
      { role: "assistant", content: "Let me check.", tool_calls: [ECHOED_TOOL_CALL], raw_content: ANTHROPIC_TURN },
      { role: "tool", tool_call_id: "toolu_1", content: "results" },
    ],
  });
  const msgs = body.messages as Array<Record<string, unknown>>;
  assertEquals(msgs[1], { role: "assistant", content: ANTHROPIC_TURN });
  assertEquals(msgs[2], { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "results" }] });
});

Deno.test("toAnthropicBody: without raw_content the assistant turn is rebuilt from text and tool calls", () => {
  const body = toAnthropicBody({
    model: "claude-opus-4-8",
    max_tokens: 100,
    messages: [
      { role: "user", content: "search x" },
      { role: "assistant", content: "Let me check.", tool_calls: [ECHOED_TOOL_CALL] },
    ],
  });
  const msgs = body.messages as Array<Record<string, unknown>>;
  assertEquals(msgs[1], {
    role: "assistant",
    content: [
      { type: "text", text: "Let me check." },
      { type: "tool_use", id: "toolu_1", name: "web_search", input: { query: "x" } },
    ],
  });
});

Deno.test("toAnthropicBody: tool_choice none keeps the tool list on the wire as {type: none}; auto sends no tool_choice", () => {
  const none = toAnthropicBody({ model: "claude-sonnet-5-5", messages: [{ role: "user", content: "hi" }], max_tokens: 100, tools: [SAMPLE_TOOL], tool_choice: "none" });
  assertEquals((none.tools as unknown[]).length, 1);
  assertEquals(none.tool_choice, { type: "none" });
  const auto = toAnthropicBody({ model: "claude-sonnet-5-5", messages: [{ role: "user", content: "hi" }], max_tokens: 100, tools: [SAMPLE_TOOL], tool_choice: "auto" });
  assert(!("tool_choice" in auto));
  // Nothing to decline without tools.
  assert(!("tool_choice" in toAnthropicBody({ model: "claude-sonnet-5-5", messages: [], max_tokens: 100, tool_choice: "none" })));
});

Deno.test("toAnthropicBody: thinking on is adaptive; off is between_tools on Sonnet 5.5 and omitted elsewhere", () => {
  const on = toAnthropicBody({ model: "claude-opus-4-8", messages: [], max_tokens: 10, thinking: true, effort: "max" });
  assertEquals(on.thinking, { type: "adaptive" });
  assertEquals(on.output_config, { effort: "max" });
  assertEquals(toAnthropicBody({ model: "claude-sonnet-5-5", messages: [], max_tokens: 10, thinking: false, effort: "high" }).thinking, { type: "between_tools" });
  assertEquals(toAnthropicBody({ model: "claude-sonnet-5-5", messages: [], max_tokens: 10, thinking: true }).thinking, { type: "adaptive" });
  for (const model of ["claude-sonnet-4-6", "claude-opus-4-8", "claude-opus-5-5", "claude-fable-5-1"]) {
    assert(!("thinking" in toAnthropicBody({ model, messages: [], max_tokens: 10, thinking: false })), model);
  }
  // between_tools is accepted at effort high or below: higher levels clamp.
  const clamped = toAnthropicBody({ model: "claude-sonnet-5-5", messages: [], max_tokens: 10, thinking: false, effort: "xhigh" });
  assertEquals(clamped.thinking, { type: "between_tools" });
  assertEquals(clamped.output_config, { effort: "high" });
  const adaptiveMax = toAnthropicBody({ model: "claude-sonnet-5-5", messages: [], max_tokens: 10, thinking: true, effort: "max" });
  assertEquals(adaptiveMax.output_config, { effort: "max" });
});

Deno.test("toAnthropicBody: the cache hint marks the system block, and the last message block for the conversation scope only", () => {
  const base = { model: "claude-sonnet-5-5", max_tokens: 100 };
  const messages: LLMMessage[] = [{ role: "system", content: "SYS" }, { role: "user", content: "hi" }];
  const markedSystem = [{ type: "text", text: "SYS", cache_control: { type: "ephemeral" } }];
  const conversation = toAnthropicBody({ ...base, messages, cache: { key: "t1", scope: "conversation" } });
  assertEquals(conversation.system, markedSystem);
  assertEquals((conversation.messages as unknown[])[0], {
    role: "user",
    content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }],
  });
  const prefix = toAnthropicBody({ ...base, messages, cache: { key: "t1", scope: "prefix" } });
  assertEquals(prefix.system, markedSystem);
  assertEquals((prefix.messages as unknown[])[0], { role: "user", content: "hi" });
  const off = toAnthropicBody({ ...base, messages });
  assertEquals(off.system, "SYS");
  assertEquals((off.messages as unknown[])[0], { role: "user", content: "hi" });
});

Deno.test("toAnthropicBody: in a tool loop the mark lands on the last tool_result block; the echoed turn stays untouched", () => {
  const messages: LLMMessage[] = [
    { role: "user", content: "search x" },
    { role: "assistant", content: "Let me check.", tool_calls: [ECHOED_TOOL_CALL], raw_content: ANTHROPIC_TURN },
    { role: "tool", tool_call_id: "toolu_1", content: "results" },
  ];
  const body = toAnthropicBody({ model: "claude-opus-5-5", max_tokens: 100, messages, cache: { key: "t1", scope: "conversation" } });
  const msgs = body.messages as Array<Record<string, unknown>>;
  assertEquals(msgs[1], { role: "assistant", content: ANTHROPIC_TURN });
  assertEquals(msgs[2], {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "results", cache_control: { type: "ephemeral" } }],
  });
  assertEquals(body.system, undefined);
});

Deno.test("toOpenAIBody: prompt_cache_key is sent when given and absent otherwise", () => {
  const messages: LLMMessage[] = [{ role: "user", content: "hi" }];
  assertEquals(toOpenAIBody({ model: "zai-glm-5-3", max_tokens: 10, messages, prompt_cache_key: "t1" }).prompt_cache_key, "t1");
  assert(!("prompt_cache_key" in toOpenAIBody({ model: "zai-glm-5-3", max_tokens: 10, messages })));
});

Deno.test("normaliseUsage: one shape for Anthropic, Mistral and DeepSeek usage; cache fields only when reported", () => {
  assertEquals(normaliseUsage({ input_tokens: 10, output_tokens: 5 }), { input_tokens: 10, output_tokens: 5 });
  assertEquals(
    normaliseUsage({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 800, cache_creation_input_tokens: 200 }),
    { input_tokens: 10, output_tokens: 5, cache_read_tokens: 800, cache_write_tokens: 200 },
  );
  assertEquals(
    normaliseUsage({ prompt_tokens: 300, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 256 } }),
    { input_tokens: 300, output_tokens: 12, cache_read_tokens: 256 },
  );
  assertEquals(
    normaliseUsage({ prompt_tokens: 300, completion_tokens: 12, prompt_cache_hit_tokens: 128, prompt_cache_miss_tokens: 172 }),
    { input_tokens: 300, output_tokens: 12, cache_read_tokens: 128 },
  );
  assertEquals(normaliseUsage({ output_tokens: 7 }), { output_tokens: 7 });
  assertEquals(normaliseUsage(undefined), undefined);
});

Deno.test("normaliseResponse: the usage carries the cache fields of both wire shapes", () => {
  const anthropic = normaliseResponse("anthropic", {
    content: [{ type: "text", text: "hi" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 },
  });
  assertEquals(anthropic.usage, { input_tokens: 10, output_tokens: 5, cache_read_tokens: 800, cache_write_tokens: 0 });
  const mistral = normaliseResponse("mistral", {
    choices: [{ message: { content: "hi" } }],
    usage: { prompt_tokens: 300, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 256 } },
  });
  assertEquals(mistral.usage, { input_tokens: 300, output_tokens: 12, cache_read_tokens: 256 });
});

Deno.test("extractStreamUsage: message_start, message_delta and the OpenAI final chunk; nothing elsewhere", () => {
  assertEquals(
    extractStreamUsage({ type: "message_start", message: { usage: { input_tokens: 100, cache_read_input_tokens: 80, output_tokens: 1 } } }),
    { input_tokens: 100, output_tokens: 1, cache_read_tokens: 80 },
  );
  assertEquals(extractStreamUsage({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } }), { output_tokens: 7 });
  assertEquals(
    extractStreamUsage({ choices: [{ delta: { content: "" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } }),
    { input_tokens: 3, output_tokens: 4 },
  );
  assertEquals(extractStreamUsage({ choices: [{ delta: { content: "x" } }] }), undefined);
  assertEquals(extractStreamUsage("nope"), undefined);
});

Deno.test("fallbackReplyText: explicit messages on a refusal and on a ceiling spent thinking, the placeholder otherwise", () => {
  assert(fallbackReplyText("refusal").includes("declined"));
  assert(fallbackReplyText("max_tokens").includes("output limit"));
  assert(fallbackReplyText("length").includes("output limit"));
  assertEquals(fallbackReplyText("end_turn"), "No response generated.");
  assertEquals(fallbackReplyText(null), "No response generated.");
  assertEquals(fallbackReplyText(undefined), "No response generated.");
  assertEquals(isRefusalStop("refusal"), true);
  assertEquals(isRefusalStop("max_tokens"), false);
  // Cut off: text that stops at the limit, not the explanation given when there is none.
  assertEquals(isCutOffReply("The tide", "length"), true);
  assertEquals(isCutOffReply("The tide", "stop"), false);
  assertEquals(isCutOffReply(fallbackReplyText("length"), "length"), false);
  assertEquals(isProviderTimeout(new ProviderTimeoutError(120_000, null)), true);
  assertEquals(isProviderTimeout(new Error("boom")), false);
  // The class is the signal, never the wording.
  assertEquals(isProviderTimeout(new Error("Provider request timed out after 120s")), false);
});

Deno.test("stop_details: carried from a non-streamed Anthropic refusal and from a streaming message_delta, null elsewhere", () => {
  const details = { type: "refusal", category: "reasoning_extraction", explanation: "x" };
  const refused = normaliseResponse("anthropic", { content: [], stop_reason: "refusal", stop_details: details });
  assertEquals(refused.stopDetails, details);
  assertEquals(normaliseResponse("anthropic", { content: [{ type: "text", text: "hi" }], stop_reason: "end_turn" }).stopDetails, null);
  assertEquals(normaliseResponse("mistral", { choices: [{ message: { content: "hi" }, finish_reason: "stop" }] }).stopDetails, null);
  assertEquals(extractStopDetails({ type: "message_delta", delta: { stop_reason: "refusal", stop_details: details } }), details);
  assertEquals(extractStopDetails({ type: "message_delta", delta: { stop_reason: "end_turn" } }), null);
  assertEquals(extractStopDetails({ type: "content_block_delta", delta: { text: "x" } }), null);
  assertEquals(extractStopDetails(null), null);
});

Deno.test("toOpenAIBody: raw_content never reaches the OpenAI-shape wire", () => {
  const body = toOpenAIBody({
    model: "zai-glm-5-3",
    max_tokens: 100,
    messages: [
      { role: "assistant", content: "x", raw_content: [{ type: "text", text: "x" }] },
      { role: "user", content: "y" },
    ],
  });
  assertEquals(body.messages, [{ role: "assistant", content: "x" }, { role: "user", content: "y" }]);
});

Deno.test("providerConfigured: true exactly when the provider's API key is set", () => {
  const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] });
  assert(providerConfigured("mistral", env({ MISTRAL_API_KEY: "k" })));
  assert(providerConfigured("anthropic", env({ ANTHROPIC_API_KEY: "k" })));
  assert(providerConfigured("deepseek", env({ DEEPSEEK_API_KEY: "k" })));
  assert(!providerConfigured("anthropic", env({ MISTRAL_API_KEY: "k" })));
  assert(!providerConfigured("mistral", env({ MISTRAL_API_KEY: "" })));
});

Deno.test("ollama/ ids: routed to the local server, which needs OLLAMA_URL rather than a key", () => {
  assertEquals(providerFor("ollama/sylou-nemo-16k"), "ollama");
  assertEquals(providerFor("mistral-small-2603"), "mistral");
  const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] });
  assert(providerConfigured("ollama", env({ OLLAMA_URL: "http://host.docker.internal:11434" })));
  assert(!providerConfigured("ollama", env({ MISTRAL_API_KEY: "k" })));
});

Deno.test("local-only mode: every cloud provider counts as not configured, the local server still does", () => {
  const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] });
  const keys = { MISTRAL_API_KEY: "k", ANTHROPIC_API_KEY: "k", DEEPSEEK_API_KEY: "k" };
  for (const provider of ["mistral", "anthropic", "deepseek"] as const) {
    assert(providerConfigured(provider, env(keys)));
    assert(!providerConfigured(provider, env({ ...keys, SYLOU_LOCAL_ONLY: "true" })));
  }
  assert(providerConfigured("ollama", env({ OLLAMA_URL: "http://ollama.test:11434", SYLOU_LOCAL_ONLY: "true" })));
});

Deno.test("a local model gets longer to start answering than a cloud one", () => {
  assertEquals(defaultTimeoutFor("ollama"), 300_000);
  for (const provider of ["mistral", "anthropic", "deepseek"] as const) {
    assertEquals(defaultTimeoutFor(provider), 120_000);
  }
});

Deno.test("Ollama: its streamed reasoning is a thinking signal, and its errors are labelled Ollama", () => {
  assert(isThinkingDelta({ choices: [{ delta: { reasoning: "Weighing it up." } }] }));
  assert(!isThinkingDelta({ choices: [{ delta: { reasoning: "", content: "Hi" } }] }));
  assertEquals(
    extractProviderError("ollama", 404, JSON.stringify({ error: { message: "model 'x' not found" } })),
    "Ollama: model 'x' not found",
  );
});

// ── Structured outputs on the Mistral API (2026-12) ─────────────────────

const STRUCTURED = { structuredOutputName: "submit_flow_analysis" };
const REPORT = { summary: "s" };
const REPORT_CALL = [{ id: "structured-output", name: "submit_flow_analysis", arguments: REPORT }];
/** A Mistral reply: a string, or a reasoning model's chunk array. */
const mistralReply = (content: unknown, finish = "stop") => ({
  choices: [{ message: { role: "assistant", content }, finish_reason: finish }],
  usage: { prompt_tokens: 12, completion_tokens: 34 },
});

Deno.test("supportsStructuredOutputs: Anthropic and the Mistral API; DeepSeek and a local server answer through a tool call", () => {
  const providers: ProviderId[] = ["anthropic", "mistral", "deepseek", "ollama"];
  assertEquals(providers.map((p) => supportsStructuredOutputs(p)), [true, true, false, false]);
});

Deno.test("toOpenAIBody: json_schema becomes a strict response_format, sent without the tools", () => {
  const schema = { type: "object", properties: { summary: { type: "string" } } };
  const base = { model: "zai-glm-5-3", messages: [{ role: "user" as const, content: "hi" }], max_tokens: 100 };
  const body = toOpenAIBody({
    ...base,
    tools: [SAMPLE_TOOL],
    tool_choice: "none",
    json_schema: { name: "submit_flow_analysis", schema },
  });
  assertEquals(body.response_format, {
    type: "json_schema",
    json_schema: { name: "submit_flow_analysis", schema, strict: true },
  });
  assert(!("tools" in body));
  assert(!("tool_choice" in body));
  assert(!("response_format" in toOpenAIBody(base)));
});

Deno.test("normaliseResponse: a structured output becomes the same synthetic call in both wire shapes, thinking left out", () => {
  // Thinking that is itself JSON: read along with the answer, the parse would fail.
  const answers: Array<[ProviderId, unknown]> = [
    ["mistral", mistralReply(JSON.stringify(REPORT))],
    ["mistral", mistralReply([
      { type: "thinking", thinking: [{ type: "text", text: "{\"draft\": true}" }] },
      { type: "text", text: JSON.stringify(REPORT) },
    ])],
    ["anthropic", {
      content: [{ type: "thinking", thinking: "{\"draft\": true}" }, { type: "text", text: JSON.stringify(REPORT) }],
      stop_reason: "end_turn",
    }],
  ];
  for (const [provider, raw] of answers) {
    assertEquals(normaliseResponse(provider, raw, STRUCTURED).toolCalls, REPORT_CALL);
  }
  // Only when asked: elsewhere the same reply stays plain text.
  assertEquals(normaliseResponse("mistral", mistralReply(JSON.stringify(REPORT))).toolCalls, []);
});

Deno.test("normaliseResponse (OpenAI shape): a structured output cut at the limit, empty, or not JSON throws its tagged error", () => {
  const cases: Array<[string, string, string]> = [
    ["{\"summary\":", "length", STRUCTURED_OUTPUT_MAX_TOKENS],
    ["", "stop", STRUCTURED_OUTPUT_PARSE_FAIL],
    ["Here is the report.", "stop", STRUCTURED_OUTPUT_PARSE_FAIL],
  ];
  for (const [content, finish, code] of cases) {
    const error = assertThrows(
      () => normaliseResponse("mistral", mistralReply(content, finish), STRUCTURED),
      StructuredOutputError,
    );
    assertEquals(error.code, code);
  }
});
