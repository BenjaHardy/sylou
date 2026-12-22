// Hook-level pins for useChatMessages' failure paths. The chat function
// reports a failure through the `error` field of its done event (a provider
// error on the final call, the persistence warning); that text must reach
// the chat as a bubble, with the user's message kept. It never did: the SSE
// consumer routed error events past the done handler (2026-03 → 2026-10). A
// connection drop keeps the generic bubble.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The rows a fetch of the thread's messages returns. */
const db = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: { access_token: "token" } } }),
    },
    from: () => ({
      select: () => ({
        eq: (_column: string, threadId: string) => ({
          order: () => Promise.resolve({ data: db.rows.filter((r) => r.thread_id === threadId), error: null }),
        }),
      }),
    }),
  },
}));

import { useChatMessages } from "../useChatMessages";

/** A streamed chat response made of the given JSON events. */
function sseResponse(...events: string[]): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const e of events) c.enqueue(enc.encode(`data: ${e}\n\n`));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function sendAgainst(res: Response) {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(res)));
  const { result } = renderHook(() => useChatMessages("t1"));
  // Let the mount-time message fetch settle before the send.
  await act(async () => {});
  await act(async () => {
    await result.current.sendMessage("hello", false);
  });
  return result;
}

describe("useChatMessages failure paths", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "test-key");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("a server-reported error becomes a bubble with the server's text, the question kept", async () => {
    const result = await sendAgainst(sseResponse('{"done":true,"error":"Provider says no"}'));
    expect(result.current.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "hello"],
      ["assistant", "Provider says no"],
    ]);
    expect(result.current.sending).toBe(false);
  });

  it("a stream that ends without any event shows the cut-off message", async () => {
    const result = await sendAgainst(sseResponse('{"token":"par"}'));
    expect(result.current.messages.map((m) => m.content)).toEqual([
      "hello",
      "The request was cut off. Try a lower reasoning level in Settings, or a more focused question.",
    ]);
  });

  it("control: a done event with rows replaces the optimistic message", async () => {
    const user = { id: "u1", thread_id: "t1", role: "user", content: "hello" };
    const assistant = { id: "a1", thread_id: "t1", role: "assistant", content: "hi there" };
    const result = await sendAgainst(
      sseResponse('{"token":"hi there"}', JSON.stringify({ done: true, user_message: user, assistant_message: assistant })),
    );
    expect(result.current.messages.map((m) => m.id)).toEqual(["u1", "a1"]);
    expect(result.current.messages[1].cut_off).toBeUndefined();
  });
});

describe("useChatMessages: a reply cut off at the output limit", () => {
  const user = { id: "u1", thread_id: "t1", role: "user", content: "hello" };
  const assistant = { id: "a1", thread_id: "t1", role: "assistant", content: "hi th" };
  const done = JSON.stringify({ done: true, user_message: user, assistant_message: assistant, truncated: true });
  const flags = (messages: { id: string; cut_off?: boolean }[]) => messages.map((m) => [m.id, m.cut_off === true]);

  beforeEach(() => {
    db.rows = [];
    vi.stubEnv("VITE_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "test-key");
  });
  afterEach(() => {
    db.rows = [];
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("is marked, and stays marked when the rows are fetched again without the mark", async () => {
    const result = await sendAgainst(sseResponse('{"token":"hi th"}', done));
    expect(flags(result.current.messages)).toEqual([["u1", false], ["a1", true]]);

    db.rows = [user, assistant];
    await act(() => result.current.refreshMessages());
    expect(flags(result.current.messages)).toEqual([["u1", false], ["a1", true]]);
  });

  it("is marked on return when it arrived while another thread was on screen", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
    const res = new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(res)));
    const { result, rerender } = renderHook(({ thread }) => useChatMessages(thread), { initialProps: { thread: "t1" } });
    await act(async () => {});

    let sent!: Promise<void>;
    await act(async () => { sent = result.current.sendMessage("hello", false); });
    await act(async () => rerender({ thread: "t2" }));
    db.rows = [user, assistant];
    await act(async () => {
      controller.enqueue(new TextEncoder().encode(`data: ${done}\n\n`));
      controller.close();
      await sent;
    });
    expect(result.current.messages).toEqual([]);

    await act(async () => rerender({ thread: "t1" }));
    expect(flags(result.current.messages)).toEqual([["u1", false], ["a1", true]]);
  });

  it("an Ask reply marked by the selection window stays marked after a refetch too", async () => {
    const { result } = renderHook(() => useChatMessages("t1"));
    await act(async () => {});
    const ask = { ...assistant, id: "a2", source_type: "ask_response" };
    act(() => result.current.appendMessages([{ ...ask, cut_off: true } as never]));
    db.rows = [ask];
    await act(() => result.current.refreshMessages());
    expect(flags(result.current.messages)).toEqual([["a2", true]]);
  });
});
