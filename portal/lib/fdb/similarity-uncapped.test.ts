import { test } from "node:test";
import assert from "node:assert/strict";
import { TOP, buildModel, lookalikesAbove, lookalikesOf, type SimFirm } from "./similarity.ts";

const firm = (id: string, extra: Partial<SimFirm> = {}): SimFirm => ({ id, name: `Fund ${id}`, stage: "Seed", region: "North America", type: "VC", industry: "Software", vertical: "Fintech", description: "payments infrastructure for small businesses", portfolioSectors: null, active: true, ...extra });

test("lookalikes above a score have no count limit; the stored list keeps its top", () => {
  // Thirty funds alike, five unlike, one merged away.
  const firms = [
    ...Array.from({ length: 30 }, (_, i) => firm(`A${String(i).padStart(2, "0")}`)),
    ...Array.from({ length: 5 }, (_, i) => firm(`Z${i}`, { stage: "Series C", region: "Asia", type: "PE", industry: "Mining", vertical: "Metals", description: "copper and nickel extraction" })),
    firm("GONE", { active: false }),
  ];
  const model = buildModel(firms, []);
  assert.equal(lookalikesOf(model, "A00", "2026-12-30").length, TOP);
  const all = lookalikesAbove(model, "A00", 0.5);
  assert.equal(all.length, 29); // every alike fund but itself: more than the stored 20
  assert.ok(all.every((s) => s.firmId.startsWith("A") && s.score >= 0.5));
  assert.ok(!all.some((s) => s.firmId === "A00" || s.firmId === "GONE"));
  // The same score the tab stores, so a cut means the same in both places.
  const stored = new Map(lookalikesOf(model, "A00", "2026-12-30").map((row) => [row.firm_id_b, Number(row.score)]));
  for (const s of all) if (stored.has(s.firmId)) assert.equal(s.score, stored.get(s.firmId));
  // Strongest first; nothing unlike at a high cut; a merged or unknown firm has none.
  assert.deepEqual([...all].sort((a, b) => b.score - a.score).map((s) => s.score), all.map((s) => s.score));
  assert.equal(lookalikesAbove(model, "A00", 0.99).filter((s) => s.firmId.startsWith("Z")).length, 0);
  assert.deepEqual(lookalikesAbove(model, "GONE", 0.2), []);
  assert.deepEqual(lookalikesAbove(model, "NOPE", 0.2), []);
});
