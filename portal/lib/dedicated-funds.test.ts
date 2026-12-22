import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { UMBRELLA, type MandateStrength } from "./fdb/mandates.ts";
import {
  DEDICATED_PARTNER_LINE,
  PUSHED_BOXES_KEY,
  PUSHED_ROSTER_KEY,
  asPartnerDedicated,
  boxSuggestions,
  dedicatedFunds,
  dedicatedOutdated,
  isBoxesColumnError,
  onlyForOthers,
  partnerDedicated,
  pushedRoster,
  readBoxes,
  withDedicated,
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

test("on the roster: the same name, or the same website with related names; never an ID, a site or a shared page alone", () => {
  const fund = (name: string, website: string, firmId = "F1") => firm(firmId, name, ["Women Founders"], null, { website });
  const on = (roster: { firmId?: string; name: string; website: string }, item: MandateFirm) =>
    dedicatedFunds([item], ["Women Founders"], [{ firmId: "X", ...roster }])[0].onRoster;
  assert.ok(on({ firmId: "F1", name: "Beta Women", website: "https://old.com" }, fund("Beta Women", "https://new.com")));
  assert.ok(on({ name: "Beta Women", website: "" }, fund("Beta women", "betawomen.vc")));
  assert.ok(!on({ name: "Beta Women", website: "https://other.com" }, fund("Beta Women", "https://betawomen.vc")));
  assert.ok(!on({ firmId: "F1", name: "Someone Else", website: "https://else.com" }, fund("Beta Women", "betawomen.vc")));
  // The same website: one name holds the other, or both start with the same distinctive word.
  assert.ok(on({ name: "Backstage", website: "http://backstage.vc/about" }, fund("Backstage Capital", "https://www.backstage.vc")));
  assert.ok(on({ name: "Halogen Partners", website: "halogen.vc" }, fund("Halogen Ventures", "halogen.vc")));
  // A program on its parent's site is not the parent, and a common word ties nothing.
  assert.ok(!on({ name: "Parent Capital", website: "https://parent.com" }, fund("Rising Founders Program", "https://parent.com/program")));
  assert.ok(!on({ name: "Women Forward", website: "parent.com" }, fund("Women Rising", "parent.com/program")));
  assert.ok(!on({ name: "The Fund", website: "parent.com" }, fund("Rising Fund", "parent.com/program")));
  assert.ok(!on({ name: "Lin Capital", website: "https://linkedin.com/company/x" }, fund("Lin Fund", "https://www.linkedin.com/company/y")));
  assert.ok(!on({ name: "No Site", website: "" }, fund("Bare", "")));
  // Two firms on one site: the related one is found whichever comes first.
  const two = [{ firmId: "A", name: "Parent Capital", website: "parent.com" }, { firmId: "B", name: "Rising", website: "parent.com" }];
  assert.ok(dedicatedFunds([fund("Rising Program", "parent.com/program")], ["Women Founders"], two)[0].onRoster);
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

const group = (boxes: string[], firms = FIRMS, roster: { firmId: string; name: string; website: string }[] = []) => partnerDedicated(dedicatedFunds(firms, boxes, roster));
const women = ["Women Founders"];

test("out of date: other boxes, or other funds behind the same boxes", () => {
  const draft = { [PUSHED_BOXES_KEY]: women };
  const base = { published: true, boxes: women, draft, shown: group(women)!, current: { group: group(women) } };
  assert.equal(dedicatedOutdated(base), false);
  assert.equal(dedicatedOutdated({ ...base, published: false, boxes: [] }), false);
  assert.equal(dedicatedOutdated({ ...base, boxes: [], current: { group: null } }), true);
  assert.equal(dedicatedOutdated({ ...base, boxes: [...women, "Student Founders"] }), true);
  // A mandate published since, a fund gone, its strength, its focus, its roster mark.
  const changed = (firms: MandateFirm[], roster: { firmId: string; name: string; website: string }[] = []) =>
    dedicatedOutdated({ ...base, current: { group: group(women, firms, roster) } });
  assert.equal(changed([...FIRMS, firm("F9", "New Women", women)]), true);
  assert.equal(changed(FIRMS.filter((item) => item.firmId !== "F1")), true);
  assert.equal(changed(FIRMS.map((item) => (item.firmId === "F1" ? { ...item, strength: "Exclusive" as const } : item))), true);
  assert.equal(changed(FIRMS.map((item) => (item.firmId === "F1" ? { ...item, mandates: [...item.mandates, "Student Founders"] } : item))), true);
  assert.equal(changed(FIRMS, [{ firmId: "F1", name: "Beta Women", website: "" }]), true);
  // A fund the boxes don't touch changes nothing; an unreadable database says nothing.
  assert.equal(changed([...FIRMS, firm("F9", "More Veterans", ["Veteran Founders"])]), false);
  assert.equal(dedicatedOutdated({ ...base, current: null }), false);
  // Published before the boxes existed.
  const before = { ...base, draft: {}, shown: undefined };
  assert.equal(dedicatedOutdated({ ...before, boxes: [], current: { group: null } }), false);
  assert.equal(dedicatedOutdated(before), true);
});

test("updating the portal replaces only the group, and takes it out when nothing matches", () => {
  const published = { rows: [], source_file: "", summaries: { matching: { title: "M", steps: [] } }, questions: [{ id: "q" }], dedicated: group(women) };
  const { dedicated: _, ...rest } = published;
  void _;
  const next = group(["Outside Major Hubs"]);
  assert.deepEqual(withDedicated(published, next), { ...rest, dedicated: next });
  assert.deepEqual(withDedicated(published, null), rest);
  assert.deepEqual(withDedicated(rest, null), rest);
  // Only onto the row that was read, from the saved boxes, without the matching's own state.
  const server = read("lib/match/portal-list-server.ts");
  const update = server.slice(server.indexOf("export async function updatePublishedDedicated"));
  assert.match(update, /\.eq\("version", row\.version\)\s*\.eq\("updated_at", row\.updated_at\)/);
  assert.doesNotMatch(update, /finaliz|published_at|version:/i);
});

test("the marks follow the matched list the partner sees, not today's roster", () => {
  const kept = [{ firmId: "F1", name: "Beta Women", website: "" }];
  assert.deepEqual(pushedRoster({ [PUSHED_ROSTER_KEY]: kept }, undefined), kept);
  // Published before it was kept: read from the list itself.
  const matching = {
    kind: "matching" as const, title: "M", clientName: "A",
    steps: [{
      key: "step4", button: "Step 4", title: "Matched Investors", headline: null,
      tables: [
        { columns: [], rows: [{ source: "Dry Match" }] },
        { search: true, columns: [], rows: [{ name: "Acme" }, { name: "Bolt" }], details: [[{ label: "Website", value: { text: "acme.vc", href: "https://acme.vc" } }], [{ label: "Website", value: "" }]] },
      ],
    }],
  };
  assert.deepEqual(pushedRoster({}, { matching, landscape: null }), [
    { firmId: "", name: "Acme", website: "https://acme.vc" },
    { firmId: "", name: "Bolt", website: "" },
  ]);
  assert.deepEqual(pushedRoster(null, undefined), []);
});

test("the partner's line says what the funds are, nothing about the company", () => {
  assert.doesNotMatch(DEDICATED_PARTNER_LINE, /like this|this one|your/i);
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
