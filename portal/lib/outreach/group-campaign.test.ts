import assert from "node:assert/strict";
import { test } from "node:test";
import { groupCampaignName, groupLeadFor, groupSequenceSteps, matchesGroup, toInstantlyVariables } from "./group-campaign.ts";
import { renderSourceContact } from "./campaign.ts";

const group = {
  emails: [
    { subject: "Post-acute care for health plans", body: "Hi {{first_name}},\n\nSince you invest in {{focus}}, I thought it was worth a shot.\n\nDori" },
    { subject: "", body: "Hi {{first_name}},\n\nFollowing up on Dayroom Labs.\n\nDori" },
  ],
};

test("toInstantlyVariables: Rupert's fields as Instantly variables", () => {
  assert.equal(toInstantlyVariables("Hi {{first_name}}, {{fund_name}} backed {{ backed_company }}; {{focus}} {{other}}"), "Hi {{firstName}}, {{companyName}} backed {{backed_company}}; {{focus}} {{other}}");
});

test("groupSequenceSteps: the real text, variables, footer under every email, follow-up in the thread", () => {
  const steps = groupSequenceSteps(group, { optOutLine: "If this isn't relevant, tell me.", postalAddress: "230 Frankel Ln", delays: [7], delayUnit: "days" });
  assert.equal(steps.length, 2);
  assert.equal(steps[0].variants[0].subject, "Post-acute care for health plans");
  // Every line inside an element: Instantly drops bare text in a sequence body.
  assert.match(steps[0].variants[0].body, /^<div>Hi \{\{firstName\}\},<\/div><div><br \/><\/div><div>Since you invest in \{\{focus\}\}/);
  assert.match(steps[0].variants[0].body, /If this isn&#39;t relevant|If this isn't relevant/);
  assert.match(steps[0].variants[0].body, /<div>230 Frankel Ln<\/div>$/);
  assert.doesNotMatch(steps[0].variants[0].body.replace(/<div>[^<]*<\/div>|<div><br \/><\/div>/g, ""), /\S/);
  assert.equal(steps[0].delay, 7);
  assert.equal(steps[1].variants[0].subject, "");
  assert.match(steps[1].variants[0].body, /<div>230 Frankel Ln<\/div>$/);
  assert.equal(steps[1].delay, 0);
});

test("groupLeadFor: personal details only, the hook as the group's variable", () => {
  const lead = groupLeadFor(
    { person: { email: " ana@north.vc ", name: "Mr. Ana Lopez", first_name: "Ana", title: "Partner" }, fund_name: "North", emails: [], bucket: "market", hook: "Healthtech" },
    "market",
  );
  assert.deepEqual(lead, { email: "ana@north.vc", first_name: "Ana", last_name: "Lopez", company_name: "North", job_title: "Partner", custom_variables: { focus: "Healthtech" } });
  assert.equal(groupCampaignName("Dayroom Labs", "lookalike"), "Dayroom Labs · Look-alike Investors");
});

test("matchesGroup: only a contact whose emails are exactly the group's text with their details", () => {
  const fund = { name: "North", bucket: "market" as const, hook: "Healthtech" };
  const built = renderSourceContact(group, fund, "Ana").emails;
  const message = { person: { email: "ana@north.vc", name: "Ana Lopez", first_name: "Ana" }, fund_name: "North", emails: built, bucket: "market", hook: "Healthtech" };
  assert.equal(matchesGroup(message, group, "market"), true);
  assert.equal(matchesGroup({ ...message, emails: [{ ...built[0], body: built[0].body + " P.S." }, built[1]] }, group, "market"), false);
  assert.equal(matchesGroup({ ...message, person: { ...message.person, first_name: "" } }, group, "market"), false);
});
