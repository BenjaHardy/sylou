// Behaviour pins for the FLOW report view rendered from a fixture report:
// the loading and empty states, band labels (never raw scores), the Report
// ID and share controls (with the note on a Sylou served from this
// computer, whose links open nowhere else), a share link that outlives closing
// the report, the earlier reports that still have one, the frozen writing
// snapshot on the Writing tab and behind "View Highlighted Text" (paired with
// the frozen provenance map, not any live writing), the per-pillar reasoning
// disclosure, and the note on a borderline collaboration style.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const { invokeMock, toastError, site, db } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  toastError: vi.fn(),
  site: { url: "https://sylou.example" },
  db: { reports: [] as Record<string, unknown>[], error: null as Error | null },
}));

vi.mock("sonner", () => ({ toast: { error: toastError } }));

vi.mock("@/lib/site", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site")>()),
  get PUBLIC_SITE_URL() {
    return site.url;
  },
}));

vi.mock("@/hooks/useUserSettings", () => ({
  useUserSettings: () => ({ settings: { preferred_flow_model: "zai-glm-5-3" } }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke: (...args: unknown[]) => invokeMock(...args) },
    from: () => reportsQuery(db.reports),
  },
}));
// The filters really filter: a row is listed only if the page's query lets it through.
const reportsQuery = (rows: Row[]): Record<string, (...args: string[]) => unknown> => ({
  select: () => reportsQuery(rows),
  eq: (column, value) => reportsQuery(rows.filter((r) => r[column] === value)),
  neq: (column, value) => reportsQuery(rows.filter((r) => r[column] !== value)),
  not: (column) => reportsQuery(rows.filter((r) => r[column] !== null)),
  order: () =>
    Object.assign(Promise.resolve({ data: db.error ? null : rows, error: db.error }), {
      limit: () => ({ maybeSingle: async () => ({ data: rows[0] ?? null, error: null }) }),
    }),
  single: async () => ({ data: { replay_snapshot: null }, error: null }),
});
// The pledge badge draws on a canvas, which jsdom does not implement.
vi.mock("@/components/flow-report/FlowPledgeBadge", () => ({ FlowPledgeBadge: () => null }));

import { FlowReportView } from "@/components/FlowReportView";
import { useFlowAnalysis, type FlowReport } from "@/hooks/useFlowAnalysis";
import { getBandLabel } from "@/lib/flowBands";

const pillar = (score: number, reasoning: string) => ({
  score,
  reasoning,
  evidence: [`Evidence for ${reasoning}`],
  narrative: `Narrative for ${reasoning}`,
});

// "<p>Frozen text written</p>": p(1) + 19 chars + p(1). "text" sits at 8–12.
const FROZEN_HTML = "<p>Frozen text written</p>";
const FROZEN_SEGMENTS = [
  { start: 0, end: 8, source: "typed" as const },
  { start: 8, end: 12, source: "ai_editor" as const },
  { start: 12, end: 21, source: "typed" as const },
];

const SCORES = { find: 3.7, lead: 2.2, organize: 4.1, write: 1.3 };

function makeReport(over: Partial<FlowReport> = {}): FlowReport {
  return {
    id: "r-1",
    project_id: "p-1",
    ai_summary: "Overall summary of the process.",
    ai_find: pillar(SCORES.find, "Find reasoning."),
    ai_lead: pillar(SCORES.lead, "Lead reasoning."),
    ai_organize: pillar(SCORES.organize, "Organize reasoning."),
    ai_write: pillar(SCORES.write, "Write reasoning."),
    key_user_contributions: [
      { contribution: "Outlined the argument", evidence: "The outline", why_it_matters: "Direction" },
    ],
    flow_meta: null,
    metrics_snapshot: null,
    provenance_snapshot: FROZEN_SEGMENTS,
    model_used: "zai-glm-5-3",
    created_at: "2026-10-13T10:00:00.000Z",
    user_feedback_pre: null,
    user_feedback_pre_at: null,
    user_feedback_post: null,
    user_feedback_post_at: null,
    share_token: "tok-1",
    share_enabled: true,
    certificate_id: "FLOW-ABCDEFGH",
    writing_snapshot: FROZEN_HTML,
    ...over,
  };
}

function renderView(report: FlowReport | null, over: Partial<Parameters<typeof FlowReportView>[0]> = {}) {
  const props = {
    report,
    projectName: "Test project",
    loading: false,
    onBack: vi.fn(),
    onSaveFeedback: vi.fn(),
    onSaveAssessment: vi.fn(),
    onSaveShare: vi.fn(),
    showPreAnalysis: false,
    ...over,
  };
  return { ...render(<FlowReportView {...props} />), props };
}

const button = (name: RegExp | string) => screen.getByRole("button", { name });

/** The view on the real hook, which keeps the report while the view is closed. */
function ProjectReport() {
  const { report, saveShare } = useFlowAnalysis("p-1");
  const [open, setOpen] = useState(true);
  if (!open) return <button onClick={() => setOpen(true)}>View report</button>;
  return (
    <FlowReportView
      report={report}
      projectName="Test project"
      loading={false}
      onBack={() => setOpen(false)}
      onSaveFeedback={vi.fn()}
      onSaveAssessment={vi.fn()}
      onSaveShare={saveShare}
      showPreAnalysis={false}
    />
  );
}
async function openReport(over: Partial<FlowReport> = {}) {
  db.reports = [{ ...makeReport(over) }];
  render(<ProjectReport />);
  await screen.findByText("Share Report");
}
const closeAndReopen = () => {
  fireEvent.click(button("Back to Editor"));
  expect(screen.queryByText("Share Report")).not.toBeInTheDocument();
  fireEvent.click(button("View report"));
};
const NOT_SHARED = { share_token: null, share_enabled: false, certificate_id: null };

const olderReport = (id: string, over: Row = {}): Row => ({
  id,
  project_id: "p-1",
  created_at: "2026-10-01T08:00:00.000Z",
  certificate_id: `FLOW-${id}`,
  share_token: `tok-${id}`,
  share_enabled: true,
  ...over,
});
const olderRows = async () => {
  const heading = await screen.findByText("Older reports with a share link");
  return within(heading.parentElement as HTMLElement).getAllByRole("listitem");
};

beforeAll(() => {
  // jsdom implements neither layout observers nor programmatic scrolling.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.scrollTo = vi.fn();
  Element.prototype.scrollTo = vi.fn();
});

beforeEach(() => {
  invokeMock.mockReset();
  toastError.mockReset();
  site.url = "https://sylou.example";
  db.reports = [];
  db.error = null;
});

describe("FlowReportView", () => {
  it("shows the analysing state while loading and a notice when there is no report", () => {
    const first = renderView(null, { loading: true });
    expect(screen.getByText("Analyzing your project…")).toBeInTheDocument();
    first.unmount();

    renderView(null);
    expect(screen.getByText("No report data available.")).toBeInTheDocument();
    expect(button("Back to Editor")).toBeInTheDocument();
  });

  it("shows each pillar's band label and never a raw score", () => {
    renderView(makeReport());

    for (const score of Object.values(SCORES)) {
      expect(screen.getAllByText(getBandLabel(score)).length).toBeGreaterThan(0);
    }
    const text = document.body.textContent ?? "";
    for (const score of Object.values(SCORES)) {
      expect(text).not.toMatch(new RegExp(`\\b${String(score).replace(".", "\\.")}\\b`));
    }
    expect(screen.getByText("Overall summary of the process.")).toBeInTheDocument();
    expect(screen.getByText("Outlined the argument")).toBeInTheDocument();
  });

  it("Explain this assessment reveals the pillar's reasoning", () => {
    renderView(makeReport());
    expect(screen.queryByText("Find reasoning.")).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: "Explain this assessment" })[0]);
    expect(screen.getByText("Find reasoning.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide reasoning" })).toBeInTheDocument();
  });

  it("share links from a Sylou on this computer: the share box says they open only here; a public Sylou says nothing", () => {
    site.url = "http://localhost:8080";
    const local = renderView(makeReport());
    expect(screen.getByText(/This Sylou runs on this computer, so its share links, and the QR codes on the badges,\s+open only here\./)).toBeInTheDocument();
    expect(screen.getByDisplayValue("http://localhost:8080/report/tok-1")).toBeInTheDocument();
    local.unmount();

    site.url = "https://sylou.example";
    renderView(makeReport());
    expect(screen.queryByText(/open only here/)).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("https://sylou.example/report/tok-1")).toBeInTheDocument();
  });

  it("a shared report shows its Report ID; the switch toggles sharing through the share-report function, for good", async () => {
    invokeMock.mockResolvedValue({ data: {}, error: null });
    await openReport();

    expect(screen.getByText("FLOW Report ID #FLOW-ABCDEFGH")).toBeInTheDocument();
    expect(screen.getByText("Sharing enabled")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch"));
    expect(await screen.findByText("Sharing disabled")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("share-report", {
      body: { report_id: "r-1", action: "toggle", share_enabled: false },
    });

    closeAndReopen();
    expect(screen.getByText("Sharing disabled")).toBeInTheDocument();
  });

  it("an unshared report offers to generate a link, and offers no other once it has one", async () => {
    invokeMock.mockResolvedValue({ data: { share_token: "tok-new", certificate_id: "FLOW-NEWREPORT" }, error: null });
    await openReport(NOT_SHARED);

    expect(screen.queryByText(/FLOW Report ID #/)).not.toBeInTheDocument();
    fireEvent.click(button("Generate Share Link"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("share-report", { body: { report_id: "r-1" } }));
    expect(await screen.findByText("FLOW Report ID #FLOW-NEWREPORT")).toBeInTheDocument();

    // A second link would replace the first, already handed out or on a badge.
    closeAndReopen();
    expect(screen.queryByRole("button", { name: "Generate Share Link" })).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("https://sylou.example/report/tok-new")).toBeInTheDocument();
  });

  it.each([
    ["the self-assessment", /Include my self-assessment/, "share_include_feedback"],
    ["the replay", /Include project replay/, "share_include_replay"],
  ])("including %s in the shared report is saved, for good", async (_, name, setting) => {
    invokeMock.mockResolvedValue({ data: {}, error: null });
    await openReport();

    for (const included of [true, false, true]) {
      fireEvent.click(screen.getByRole("checkbox", { name }));
      await waitFor(() => expect(screen.getByRole("checkbox", { name })).toHaveAttribute("aria-checked", String(included)));
      expect(invokeMock).toHaveBeenLastCalledWith("share-report", {
        body: { report_id: "r-1", action: "toggle", [setting]: included },
      });
    }

    closeAndReopen();
    expect(screen.getByRole("checkbox", { name })).toBeChecked();
  });

  it("a badge that shows the self-assessment includes it in the shared report", async () => {
    invokeMock.mockResolvedValue({ data: {}, error: null });
    await openReport({ user_feedback_pre: { find: 3, lead: 3, organize: 2.5, write: 3 } });

    fireEvent.click(button("Self-assessment"));
    const included = screen.getByRole("checkbox", { name: /Include my self-assessment/ });
    await waitFor(() => expect(included).toBeChecked());
    expect(included).toBeDisabled();
    expect(invokeMock).toHaveBeenCalledWith("share-report", {
      body: { report_id: "r-1", action: "toggle", share_include_feedback: true },
    });
  });

  it.each([
    ["creating the link", () => button("Generate Share Link"), NOT_SHARED],
    ["the switch", () => screen.getByRole("switch"), {}],
    ["including the self-assessment", () => screen.getByRole("checkbox", { name: /Include my self-assessment/ }), {}],
    ["including the replay", () => screen.getByRole("checkbox", { name: /Include project replay/ }), {}],
  ])("%s: takes one click at a time, and stays as it was, with a message, when it failed", async (_, control, over) => {
    invokeMock.mockResolvedValue({ data: null, error: new Error("offline") });
    await openReport(over);
    const before = control().getAttribute("aria-checked");

    fireEvent.click(control());
    expect(control()).toBeDisabled();
    await waitFor(() => expect(control()).toBeEnabled());
    expect(control().getAttribute("aria-checked")).toBe(before);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("lists the project's earlier reports that have a share link, also when the latest has none, each with its own switch", async () => {
    invokeMock.mockResolvedValue({ data: {}, error: null });
    db.reports = [
      olderReport("OLD-1"),
      olderReport("OLD-2", { share_enabled: false }),
      olderReport("r-1"), // the report on screen
      olderReport("NEVER-SHARED", { share_token: null, certificate_id: null, share_enabled: false }),
      olderReport("OTHER-PROJECT", { project_id: "p-2" }),
    ];
    renderView(makeReport(NOT_SHARED));

    const [first, second, ...others] = await olderRows();
    expect(others).toEqual([]);
    expect(first).toHaveTextContent(/#FLOW-OLD-1.*Sharing enabled/);
    expect(within(first).getByRole("link", { name: "Open" })).toHaveAttribute("href", "https://sylou.example/report/tok-OLD-1");
    expect(second).toHaveTextContent(/#FLOW-OLD-2.*Sharing disabled/);
    expect(within(second).queryByRole("link")).not.toBeInTheDocument();

    for (const enabled of [false, true]) {
      fireEvent.click(within(first).getByRole("switch"));
      await waitFor(() => expect(first).toHaveTextContent(enabled ? "Sharing enabled" : "Sharing disabled"));
      expect(invokeMock).toHaveBeenLastCalledWith("share-report", {
        body: { report_id: "OLD-1", action: "toggle", share_enabled: enabled },
      });
    }
    expect(second).toHaveTextContent("Sharing disabled");
  });

  it("an older report's switch stays as it was, with a message, when the change failed", async () => {
    invokeMock.mockResolvedValue({ data: null, error: new Error("offline") });
    db.reports = [olderReport("OLD-1")];
    renderView(makeReport());

    const [row] = await olderRows();
    fireEvent.click(within(row).getByRole("switch"));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(within(row).getByRole("switch")).toBeChecked();
    expect(within(row).getByRole("switch")).toBeEnabled();
  });

  it("without older shared reports the share box says nothing; when they could not be loaded, it says so", async () => {
    const none = renderView(makeReport());
    await act(async () => {});
    expect(screen.queryByText(/older/i)).not.toBeInTheDocument();
    none.unmount();

    db.error = new Error("offline");
    renderView(makeReport());
    expect(await screen.findByText(/Your older shared reports could not be loaded/)).toBeInTheDocument();
  });

  it("the Writing tab shows the frozen snapshot, not anything live", () => {
    renderView(makeReport());
    expect(screen.queryByText("Frozen text written")).not.toBeInTheDocument();

    fireEvent.click(button("Writing"));
    expect(screen.getByText("Writing snapshot")).toBeInTheDocument();
    expect(screen.getByText("Frozen text written")).toBeInTheDocument();
  });

  it("View Highlighted Text pairs the frozen snapshot with the frozen provenance map", () => {
    renderView(makeReport());

    fireEvent.click(button("View Highlighted Text"));
    expect(screen.getByText("Text Provenance")).toBeInTheDocument();

    const annotated = document.querySelector(".font-mono") as HTMLElement;
    expect(annotated.textContent).toBe("Frozen text written");
    const aiSpans = Array.from(annotated.querySelectorAll("span")).filter((s) => s.className.includes("bg-blue-200/60"));
    expect(aiSpans.map((s) => s.textContent).join("")).toBe("text");

    // The close button is the only button in the panel header.
    const header = screen.getByText("Text Provenance").parentElement as HTMLElement;
    fireEvent.click(within(header).getByRole("button"));
    expect(screen.queryByText("Text Provenance")).not.toBeInTheDocument();
  });

  it("without a provenance map the highlighted view is not offered", () => {
    renderView(makeReport({ provenance_snapshot: null }));
    expect(screen.queryByRole("button", { name: "View Highlighted Text" })).not.toBeInTheDocument();
  });

  it("the Collaboration Style tab names the model that produced the report", () => {
    renderView(makeReport());
    fireEvent.click(button("FLOW Collaboration Style"));
    expect(screen.getByText(/Model: Z\.ai GLM 5\.3 \(via Mistral\)/)).toBeInTheDocument();
    expect(screen.getByText("Project: Test project")).toBeInTheDocument();
    expect(screen.queryByText(/Borderline/)).not.toBeInTheDocument();
  });

  it("an AI assessment at the threshold is flagged beside the style; the same self-assessment is not", () => {
    renderView(
      makeReport({
        ai_find: pillar(3, "Find reasoning."),
        ai_organize: pillar(2.5, "Organize reasoning."),
        ai_write: pillar(3, "Write reasoning."),
        user_feedback_pre: { find: 3, lead: 3, organize: 2.5, write: 3 },
      }),
    );
    fireEvent.click(button("FLOW Collaboration Style"));
    expect(
      screen.getByText(
        /assessment of Find, Organize and Write is right at the line between “Collaborative” and “Human-led, AI-assisted”/,
      ),
    ).toBeInTheDocument();

    fireEvent.click(button("Self-assessment (pre)"));
    expect(screen.queryByText(/Borderline/)).not.toBeInTheDocument();
  });
});
