// ============================================================
// Canonical FLOW report repair helper.
//
// Single source of truth, imported via `../_shared/_repair.ts` by:
//   supabase/functions/analysis/attempt.ts
//
// (Not used by chat/, editor-action/, or context-prompt/ — those
// don't drive tool-call responses through schema validation.)
//
// WORKAROUND: a report returned through a tool call occasionally
// carries pillar fields as stringified JSON instead of nested
// objects (Claude's tool_use first, GLM 5.3's tool calls in
// 2026-12). This layer normalizes the response before schema
// validation runs. Claude and the Mistral API now answer FLOW as
// structured outputs held to the schema, where the layer should
// stay inert; DeepSeek still answers through a tool call.
//
// It can go once no FLOW route uses a tool call. Grep the logs
// for "[FLOW repair]" to see whether it is still doing any work.
//
// This is NOT a permanent architectural decision — it is a
// targeted fix for an upstream model bug. Do not generalize.
// ============================================================

const PILLAR_KEYS = ["find", "lead", "organize", "write"] as const;
const REQUIRED_PILLAR_FIELDS = ["reasoning", "evidence", "score", "narrative"] as const;

function isPillarObject(v: unknown): boolean {
  if (typeof v !== "object" || v === null) return false;
  const obj = v as Record<string, unknown>;
  return REQUIRED_PILLAR_FIELDS.every((k) => k in obj);
}

/**
 * Normalize a tool_use input object so that any pillar field
 * delivered as a stringified JSON object becomes a parsed object.
 * Returns a new object — does not mutate the input — plus the list of
 * pillar keys that were repaired, so the caller can disclose the repair
 * in the stored report metadata (engineering-standards §5: a repaired
 * or defaulted section must be flagged, never silently substituted).
 * Pillars that cannot be repaired are passed through unchanged so
 * downstream schema validation (and the retry layer) can handle them.
 */
export function repairToolOutput(
  input: Record<string, unknown>,
): { output: Record<string, unknown>; repairedPillars: string[] } {
  const out: Record<string, unknown> = { ...input };
  const repairedPillars: string[] = [];
  for (const key of PILLAR_KEYS) {
    const value = out[key];
    if (isPillarObject(value)) continue;
    if (typeof value === "string" && value.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(value);
        if (isPillarObject(parsed)) {
          out[key] = parsed;
          repairedPillars.push(key);
          console.warn(
            "[FLOW repair UNEXPECTED] Structured Outputs returned non-conforming output for pillar",
            { pillar: key },
          );
        }
      } catch {
        // Leave the original value alone; validation + retry handle it.
      }
    }
  }
  return { output: out, repairedPillars };
}
