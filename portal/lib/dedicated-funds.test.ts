import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { UMBRELLA, type MandateStrength } from "./fdb/mandates.ts";
import {
  PUSHED_BOXES_KEY,
  asPartnerDedicated,
  boxSuggestions,
  boxesOutdated,
  dedicatedFunds,
  isBoxesColumnError,
  onlyForOthers,
  partnerDedicated,
  readBoxes,
  type MandateFirm,
} from "./match/dedicated.ts";
import { asInvestorList, investorListForClient } from "./setup.ts";

const portal = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(portal, path), "utf8");

const firm = (firmId: string, name: string, mandates: string[], strength: MandateStrength | null = "Priority", more: Partial<MandateFirm> = {}): MandateFirm => ({
  firmId, name, website: `https://www.${name.toLowerCase().replace(/ /g, "")}.vc/`, mandates, strength, sectors: [], ...more,
});
const FIRMS = [
  firm("F1", "Beta Women", ["Women Founders"]),
  firm("F2", "Alpha Women", ["Women Founders", "Black Founders"], "Exclusive"),
  firm("F3", "Umbrella Fund", [UMBRELLA], "Exclusive"),
  firm("F4", "Veteran Fund", ["Veteran Founders"], "Exclusive"),
  firm("F5", "Hubless", ["Outside Major Hubs"], null),
  firm("F6", "Acre Women", ["Women Founders"], "Priority", { sectors: ["Healthcare"] }),
];
const names = (list: { name: string }[]) => list.map((item) => item.name);

test("a box lists the funds that cover it, and any identity box the umbrella; Exclusive, then Priority, then name", () => {
  const women = dedicatedFunds(FIRMS, ["Women Founders"], []);
  assert.deepEqual(names(women), ["Alpha Women", "Umbrella Fund", "Acre Women", "Beta Women"]);
  assert.deepEqual(women[0].covers, ["Women Founders"]);
  assert.deepEqual(women[1].covers, [UMBRELLA]);
  // A business box is not an identity: no umbrella. A stated sector limit never removes a fund.
  assert.deepEqual(names(dedicatedFunds(FIRMS, ["Outside Major Hubs"], [])), ["Hubless"]);
  assert.deepEqual(women[2].sectors, ["Healthcare"]);
  // No stated strength comes last.
  assert.deepEqual(names(dedicatedFunds(FIRMS, ["Women Founders", "Outside Major Hubs"], [])).at(-1), "Hubless");
});

test("no box ticked: no funds, no flags, and nothing for the partner", () => {
  const roster = [{ firmId: "F4", name: "Veteran Fund", website: "" }];
  assert.deepEqual(dedicatedFunds(FIRMS, [], roster), []);
  assert.deepEqual(onlyForOthers(FIRMS, [], roster), []);
  assert.equal(partnerDedicated([]), null);
  assert.equal(partnerDedicated(dedicatedFunds(FIRMS, ["Student Founders"], [])), null);
});

test("on the roster: the same FirmID with the same name, or the same website; never an ID alone or a shared site", () => {
  const on = (roster: { firmId: string; name: string; website: string }[], extra: MandateFirm[] = FIRMS) =>
    names(dedicatedFunds(extra, ["Women Founders"], roster).filter((item) => item.onRoster));
  assert.deepEqual(on([{ firmId: "F1", name: "Beta Women", website: "" }]), ["Beta Women"]);
  assert.deepEqual(on([{ firmId: "RUP-1", name: "Beta W.", website: "http://betawomen.vc/about" }]), ["Beta Women"]);
  assert.deepEqual(on([{ firmId: "F1", name: "Someone Else", website: "https://else.com" }]), []);
  const shared = [firm("F9", "Lin Fund", ["Women Founders"], null, { website: "https://linkedin.com/company/lin" })];
  assert.deepEqual(on([{ firmId: "F8", name: "Other", website: "https://www.linkedin.com/company/other" }], shared), []);
  assert.deepEqual(on([{ firmId: "F8", name: "No Site", website: "" }], [firm("F9", "Bare", ["Women Founders"], null, { website: "" })]), []);
});

test("a roster fund that invests only in others is flagged for the admin and never reaches the partner's group", () => {
  const roster = FIRMS.map(({ firmId, name, website }) => ({ firmId, name, website }));
  assert.deepEqual(names(onlyForOthers(FIRMS, ["Women Founders"], roster)), ["Veteran Fund"]);
  assert.deepEqual(names(onlyForOthers(FIRMS, ["Women Founders"], [])), []);
  const shown = partnerDedicated(dedicatedFunds(FIRMS, ["Women Founders"], roster))!;
  assert.ok(!names(shown).includes("Veteran Fund"));
});

test("the partner gets each fund's own focus, not what was ticked, and it survives being stored", () => {
  const shown = partnerDedicated(dedicatedFunds(FIRMS, ["Women Founders"], []))!;
  assert.deepEqual(shown[0], {
    name: "Alpha Women", website: "https://www.alphawomen.vc/", focus: ["Women Founders", "Black Founders"], strength: "Exclusive", sectors: [], onRoster: false,
  });
  assert.ok(shown.every((item) => !("covers" in item) && !("firmId" in item)));
  assert.deepEqual(asInvestorList(JSON.parse(JSON.stringify({ rows: [], source_file: "", dedicated: shown }))).dedicated, shown);
  assert.equal(asPartnerDedicated([]), undefined);
  assert.equal(asPartnerDedicated("x"), undefined);
});

test("a real client's list never carries the group", () => {
  assert.ok(!("dedicated" in asInvestorList({ rows: [], source_file: "" })));
  assert.ok(!("dedicated" in investorListForClient(asInvestorList({ rows: [], source_file: "", dedicated: [{ name: "A" }] }))));
  const push = read("app/admin/summary-actions.ts");
  assert.match(push, /const boxes = matchOnly \? readBoxes\(client\) : \[\];/);
});

test("the published match is older than the boxes once they change", () => {
  const draft = { [PUSHED_BOXES_KEY]: ["Women Founders"] };
  assert.equal(boxesOutdated(["Women Founders"], draft, true), false);
  assert.equal(boxesOutdated([], draft, true), true);
  assert.equal(boxesOutdated(["Women Founders", "Student Founders"], draft, true), true);
  assert.equal(boxesOutdated(["Women Founders"], draft, false), false);
  // Published before the boxes existed.
  assert.equal(boxesOutdated([], {}, true), false);
  assert.equal(boxesOutdated(["Women Founders"], {}, true), true);
});

test("the boxes hold values of the list only, and a missing column reads as none", () => {
  assert.deepEqual(readBoxes({ mandate_boxes: ["women founders", "Tall Founders"] }), ["Women Founders"]);
  assert.deepEqual(readBoxes({}), []);
  assert.deepEqual(readBoxes(null), []);
  assert.ok(isBoxesColumnError("Could not find the 'mandate_boxes' column of 'clients' in the schema cache"));
  assert.match(read("supabase/match_only_mandates.sql"), /add column if not exists mandate_boxes text\[\] not null default '\{\}'/);
});

test("no AI fills the boxes, and they are not carried with the client to other pages", () => {
  for (const file of ["lib/match-only-server.ts", "lib/intake-server.ts", "lib/data.ts", "lib/types.ts"]) {
    assert.doesNotMatch(read(file), /mandate_boxes|readBoxes/, file);
  }
});

test("a new-engine run gets the boxes as suggestions, for a Matching Only client only", () => {
  const said = [{ label: "Women Founders", why: "said so" }, { label: "Student Founders", why: "said so" }];
  const boxes = { is_match_only: true, mandate_boxes: ["Women Founders"] };
  assert.deepEqual(boxSuggestions(boxes, said), [{ label: "Women Founders", why: "ticked on the Matching Only page" }, said[1]]);
  assert.equal(boxSuggestions({ ...boxes, is_match_only: false }, said), said);
  assert.equal(boxSuggestions(null, said), said);
});
