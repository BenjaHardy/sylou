// Hook-level pins for the message of a FLOW run that fails. supabase-js gives
// every error status one text of its own ("Edge Function returned a non-2xx
// status code") and no data: the function's sentence has to be read from the
// answer it keeps. The real client runs here against pretend answers, and the
// tests read the message where the user does, on screen. The last test pins
// that a share answer reaches only the report it was asked for (what sharing
// shows is pinned in FlowReportView.test.tsx).
import { act, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({
  analysis: (): Promise<Response> => Promise.reject(new TypeError("Failed to fetch")),
  share: (): Promise<Response> => Promise.reject(new TypeError("Failed to fetch")),
  reports: [] as Array<{ id: string }>,
}));

vi.mock("@/integrations/supabase/client", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return {
    supabase: createClient("https://project.supabase.co", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (url) => {
          if (String(url).endsWith("/functions/v1/analysis")) return server.analysis();
          if (String(url).endsWith("/functions/v1/share-report")) return server.share();
          return Promise.resolve(Response.json(server.reports));
        },
      },
    }),
  };
});

vi.mock("@/hooks/useUserSettings", () => ({
  useUserSettings: () => ({ settings: { preferred_flow_model: "zai-glm-5-3" } }),
}));

import { Toaster } from "@/components/ui/sonner";
import { useFlowAnalysis } from "../useFlowAnalysis";

const TITLE = "FLOW analysis failed";
const NO_SENTENCE = "The analysis could not be completed. Please try again.";
const NO_KEY = "mistral API key not configured";

const answer = (status: number, body: unknown) => () => Promise.resolve(Response.json(body, { status }));

/** Lets the pretend answers arrive and the message slide in or out. */
const settle = (ms = 500) => act(() => vi.advanceTimersByTimeAsync(ms));

async function openProject() {
  const view = renderHook(({ id }: { id: string | null }) => useFlowAnalysis(id), {
    initialProps: { id: "p-1" as string | null },
    wrapper: ({ children }) => (
      <>
        <Toaster />
        {children}
      </>
    ),
  });
  await settle();
  const run = async () => {
    act(() => void view.result.current.runAnalysis());
    await settle();
  };
  return { ...view, run };
}

describe("useFlowAnalysis: a run that fails", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reports = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    [500, { error: NO_KEY }],
    [400, { error: "No writing to analyze" }],
    [403, { error: "Insufficient token budget for FLOW analysis", estimated_cost: 9000, budget_remaining: 10 }],
  ])("status %i: the function's own sentence is shown", async (status, body) => {
    server.analysis = answer(status, body);
    const { result, run } = await openProject();
    await run();

    expect(screen.getByText(TITLE)).toBeInTheDocument();
    expect(screen.getByText(body.error)).toBeInTheDocument();
    expect(result.current.loading).toBe(false);
  });

  it.each([
    ["a page from the host", () => Promise.resolve(new Response("<h1>502 Bad Gateway</h1>", { status: 502 }))],
    ["JSON without a sentence", answer(504, { code: "IDLE_TIMEOUT", message: "Request idle timeout limit (150s) reached" })],
    ["an error that is not text", answer(500, { error: { code: 1 } })],
  ])("%s: a plain sentence is shown", async (_, analysis) => {
    server.analysis = analysis;
    const { run } = await openProject();
    await run();

    expect(screen.getByText(NO_SENTENCE)).toBeInTheDocument();
  });

  it("no answer at all: the message points at the connection", async () => {
    server.analysis = () => Promise.reject(new TypeError("Failed to fetch"));
    const { result, run } = await openProject();
    await run();

    expect(screen.getByText("Sylou did not answer. Check your connection and try again.")).toBeInTheDocument();
    expect(result.current.loading).toBe(false);
  });

  it("a failed re-analysis keeps the report; the message stays until the next run, which can fail at once", async () => {
    server.reports = [{ id: "r-old" }];
    server.analysis = answer(500, { error: NO_KEY });
    const { result, run } = await openProject();
    await run();
    await settle(10 * 60_000);
    expect(result.current.report?.id).toBe("r-old");
    expect(screen.getByText(NO_KEY)).toBeInTheDocument();

    server.analysis = answer(400, { error: "No writing to analyze" });
    await run();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    expect(screen.getByText("No writing to analyze")).toBeInTheDocument();

    server.analysis = answer(200, { report: { id: "r-new" } });
    await run();
    expect(result.current.report?.id).toBe("r-new");
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });

  it("leaving the project closes the message, and a run that fails after that shows none", async () => {
    server.analysis = answer(500, { error: NO_KEY });
    const { result, run, rerender } = await openProject();
    await run();
    expect(screen.getByText(NO_KEY)).toBeInTheDocument();

    rerender({ id: "p-2" });
    await settle();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();

    act(() => void result.current.runAnalysis());
    rerender({ id: null });
    await settle();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });
});

describe("useFlowAnalysis: sharing", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each([
    ["the same project", "p-1", { id: "r-1", share_token: "tok-1", certificate_id: "FLOW-1", share_enabled: true }],
    ["another project, opened meanwhile", "p-2", { id: "r-2" }],
  ])("an answer that arrives in %s", async (_, id, expected) => {
    let answerShare = (_: Response) => {};
    server.share = () => new Promise((resolve) => (answerShare = resolve));
    server.reports = [{ id: "r-1" }];
    const { result, rerender } = await openProject();
    act(() => void result.current.saveShare());
    await settle();

    if (id !== "p-1") server.reports = [{ id: "r-2" }];
    rerender({ id });
    await settle();
    answerShare(Response.json({ share_token: "tok-1", certificate_id: "FLOW-1" }));
    await settle();
    expect(result.current.report).toEqual(expected);
  });
});
