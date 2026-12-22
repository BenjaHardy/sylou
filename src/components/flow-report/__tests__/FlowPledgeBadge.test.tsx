// What the pledge badge writes: jsdom has no canvas, so a stand-in context
// records the text drawn on it.
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FlowPledgeBadge } from "@/components/flow-report/FlowPledgeBadge";

const drawn: string[] = [];

beforeEach(() => {
  drawn.length = 0;
  const context = new Proxy({}, {
    get: (_target, name) => {
      if (name === "fillText") return (text: string) => drawn.push(text);
      if (name === "measureText") return () => ({ width: 0 });
      return () => undefined;
    },
    set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
});

const NOTE = "Borderline: may change on a re-run";
const AT_THE_THRESHOLD = { find: 4, lead: 3, organize: 4, write: 1 };

function textOn(props: Partial<Parameters<typeof FlowPledgeBadge>[0]>) {
  render(
    <FlowPledgeBadge
      variant="profile"
      profile={{ code: "FLO-", name: "The Strategist" }}
      scores={AT_THE_THRESHOLD}
      certificateId="FLOW-ABCDEFGH"
      shareUrl="https://sylou.example/report/tok-1"
      {...props}
    />,
  );
  return drawn;
}

describe("FlowPledgeBadge", () => {
  it("the profile badge says when the AI's style is borderline", () => {
    expect(textOn({})).toEqual(expect.arrayContaining(["The Strategist", "AI assessment", NOTE]));
  });

  it("a clear style, a self-assessment and the radar badge carry no such note", () => {
    expect(textOn({ scores: { ...AT_THE_THRESHOLD, lead: 4 } })).toContain("The Strategist");
    expect(textOn({ assessmentSource: "user" })).toContain("Self-assessment");
    expect(textOn({ variant: "radar" })).toContain("FLOW Analysed");
    expect(drawn).not.toContain(NOTE);
  });
});
