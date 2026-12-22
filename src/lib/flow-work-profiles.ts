// Licensing (see LICENSING.md): this file is AGPL-3.0-only code; the
// 16-style taxonomy data below — codes, names, descriptions,
// and pillar highlights — is CC BY-SA 4.0 FLOW methodology.

export type FlowProfile = {
  code: string;
  name: string;
  description: string;
  pillarHighlights: {
    find: boolean;
    lead: boolean;
    organize: boolean;
    write: boolean;
  };
};

export const FLOW_PROFILES: FlowProfile[] = [
  {
    code: "FLOW",
    name: "The Architect",
    description:
      "You drove the research, led with your own ideas, shaped the structure, and wrote the prose. The AI was there, but you were in charge at every stage. This is full-spectrum ownership of your work.",
    pillarHighlights: { find: true, lead: true, organize: true, write: true },
  },
  {
    code: "FLO-",
    name: "The Strategist",
    description:
      "You researched, thought deeply, and structured your argument yourself. When it came to writing the actual prose, you leaned on the AI, but the intellectual backbone is unmistakably yours.",
    pillarHighlights: { find: true, lead: true, organize: true, write: false },
  },
  {
    code: "FL-W",
    name: "The Essayist",
    description:
      "You did the thinking and the writing. The structure and argumentation leaned more on AI assistance, but the ideas and the voice are yours. Some of the best writing finds its structure along the way.",
    pillarHighlights: { find: true, lead: true, organize: false, write: true },
  },
  {
    code: "FL--",
    name: "The Visionary",
    description:
      "Strong research and original ideas, but you handed off both structure and prose to the AI. You're the thinker in this collaboration, the one who knows what to say, if not always how to say it.",
    pillarHighlights: { find: true, lead: true, organize: false, write: false },
  },
  {
    code: "F-OW",
    name: "The Editor",
    description:
      "You did serious research and built the architecture and prose yourself, but the core ideas and perspectives drew more heavily from AI. You're the one who took inputs and crafted them into a coherent piece.",
    pillarHighlights: { find: true, lead: false, organize: true, write: true },
  },
  {
    code: "F-O-",
    name: "The Analyst",
    description:
      "Your research and structural thinking carried the project, while ideas and final writing leaned more on AI. You're the methodical planner who ensures everything stands on solid ground.",
    pillarHighlights: { find: true, lead: false, organize: true, write: false },
  },
  {
    code: "F--W",
    name: "The Researcher-Writer",
    description:
      "Research and prose are your domain, the intellectual framing and structure came more from the AI. You're the kind of collaborator who knows what's true and knows how to say it well.",
    pillarHighlights: { find: true, lead: false, organize: false, write: true },
  },
  {
    code: "F---",
    name: "The Investigator",
    description:
      "Your research and critical thinking stood out, but you relied on AI for ideas, structure, and writing. The intellectual curiosity was yours.",
    pillarHighlights: { find: true, lead: false, organize: false, write: false },
  },
  {
    code: "-LOW",
    name: "The Auteur",
    description:
      "Ideas, structure, prose: all predominantly yours. The one area where AI contributed more was research and fact-finding. You know what you want to say and how to say it; you just needed someone to help check the facts.",
    pillarHighlights: { find: false, lead: true, organize: true, write: true },
  },
  {
    code: "-LO-",
    name: "The Thinker",
    description:
      "Original ideas and strong structural thinking, but both the research and the final prose leaned on AI. You're the intellectual core of this project, even if you didn't do all the legwork or wordsmithing.",
    pillarHighlights: { find: false, lead: true, organize: true, write: false },
  },
  {
    code: "-L-W",
    name: "The Voice",
    description:
      "Strong opinions and distinctive writing, but research and structure leaned on AI. You know what you think and you know how to express it, you just prefer to let someone else handle the organization and fact-checking.",
    pillarHighlights: { find: false, lead: true, organize: false, write: true },
  },
  {
    code: "-L--",
    name: "The Spark",
    description:
      "Your core contribution was original thinking, the perspectives and opinions that define the work. Research, structure, and writing all relied more on the AI. Sometimes one strong spark is all a project needs.",
    pillarHighlights: { find: false, lead: true, organize: false, write: false },
  },
  {
    code: "--OW",
    name: "The Craftsperson",
    description:
      "Structure and writing were your domain, you organized the material and wrote it yourself. But the underlying research and ideas drew more from AI. You're the builder who turns raw material into a finished product.",
    pillarHighlights: { find: false, lead: false, organize: true, write: true },
  },
  {
    code: "--O-",
    name: "The Organizer",
    description:
      "Your main contribution was structural, shaping the argumentation and flow of the work. Research, ideas, and prose leaned more on AI. Every good project needs someone who can see the big picture and make things click into place.",
    pillarHighlights: { find: false, lead: false, organize: true, write: false },
  },
  {
    code: "---W",
    name: "The Scribe",
    description:
      "You wrote the prose yourself, but research, ideas, and structure relied more on AI. There's genuine craft in putting things into words: tone, rhythm, clarity. That part was all you.",
    pillarHighlights: { find: false, lead: false, organize: false, write: true },
  },
  {
    code: "----",
    name: "The Conductor",
    description:
      "The AI contributed heavily across all pillars, and your role was more curatorial: selecting, approving, and steering. Depending on context, it can be a legitimate collaboration style. The baton matters (sometimes).",
    pillarHighlights: { find: false, lead: false, organize: false, write: false },
  },
];

const profileMap = new Map<string, FlowProfile>(
  FLOW_PROFILES.map((p) => [p.code, p])
);

type PillarScores = {
  find: number | null;
  lead: number | null;
  organize: number | null;
  write: number | null;
};

export function getProfileCode(scores: PillarScores): string {
  return [
    (scores.find ?? 0) >= 3 ? "F" : "-",
    (scores.lead ?? 0) >= 3 ? "L" : "-",
    (scores.organize ?? 0) >= 3 ? "O" : "-",
    (scores.write ?? 0) >= 3 ? "W" : "-",
  ].join("");
}

export function getFlowProfile(scores: PillarScores): FlowProfile {
  const code = getProfileCode(scores);
  return profileMap.get(code)!;
}

/** The pillars whose AI score sits right at the threshold above. The AI scores
 *  in half-points, so one step up or down on another run changes the letter,
 *  and the style with it. */
export function getBorderlinePillars(scores: PillarScores): (keyof PillarScores)[] {
  return (["find", "lead", "organize", "write"] as const).filter((key) => {
    const score = scores[key];
    return score !== null && score >= 2.5 && score <= 3;
  });
}
