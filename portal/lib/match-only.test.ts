import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MATCH_ONLY_PAGES,
  buildBlocked,
  clientBadge,
  filesSinceBuild,
  isMatchOnly,
  isMatchOnlyColumnError,
  matchOnlyAllows,
  matchOnlyNames,
  matchOnlyNotes,
  shareEmail,
  shareEmailProblem,
  withoutFillerName,
} from "./match-only.ts";

const portal = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(portal, path), "utf8");

test("the badge says Matching Only, not Test, for a Matching Only client", () => {
  assert.equal(clientBadge({ is_match_only: true, is_test_pilot: true }), "Matching Only");
  assert.equal(clientBadge({ is_test_pilot: true }), "Test");
  assert.equal(clientBadge({}), null);
  assert.equal(isMatchOnly({ is_match_only: undefined }), false);
  assert.equal(isMatchOnly(null), false);
});

test("a missing column is told apart from the test pilot ones", () => {
  assert.ok(isMatchOnlyColumnError("Could not find the 'is_match_only' column of 'clients' in the schema cache"));
  assert.ok(!isMatchOnlyColumnError("Could not find the 'is_test_pilot' column of 'clients' in the schema cache"));
});

test("no contact name: a filler that AI never reads as a person", () => {
  const filler = matchOnlyNames(" ", "");
  assert.deepEqual(filler, { firstName: "Matching", lastName: "Only" });
  assert.deepEqual(matchOnlyNames(" Ana ", ""), { firstName: "Ana", lastName: "" });
  const stripped = withoutFillerName({ first_name: "Matching", last_name: "Only", company_name: "Acme" } as Record<string, unknown>);
  assert.deepEqual(stripped, { first_name: null, last_name: null, company_name: "Acme" });
  assert.equal(withoutFillerName({ first_name: "Ana", last_name: "Only" }).first_name, "Ana");
});

test("the contact's email goes to the notes", () => {
  assert.equal(matchOnlyNotes("Met in Lisbon.", " Ana@Acme.com "), "Met in Lisbon.\n\nContact email: ana@acme.com");
  assert.equal(matchOnlyNotes("", ""), "");
});

test("adding a Matching Only client never uses the typed email, sends the SOW or links the prospect", () => {
  const actions = read("app/admin/actions.ts");
  const create = actions.slice(actions.indexOf("export async function createClientRecord"), actions.indexOf("export async function issueClientSetupLink"));
  assert.match(create, /const testPilot = matchOnly \|\| input\.is_test_pilot === true;/);
  assert.match(create, /\(matchOnly \? "" : typedEmail\) \|\|/);
  assert.match(create, /if \(input\.push_statement_of_work && !matchOnly\)/);
  assert.match(create, /if \(!testPilot\) \{\s*await linkProspectToClient/);
  assert.match(create, /if \(!testPilot\) \{\s*const issued = await issueSetupLink/);
});

test("the portal has two pages and its home", () => {
  assert.ok(matchOnlyAllows("/portal"));
  for (const page of MATCH_ONLY_PAGES) assert.ok(matchOnlyAllows(page.href));
  for (const path of ["/portal/setup", "/portal/setup/framing", "/portal/desk", "/portal/materials/x", "/portal/nda"]) {
    assert.ok(!matchOnlyAllows(path), path);
  }
});

function pages(dir: string): string[] {
  return readdirSync(join(portal, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(portal, path)).isDirectory()) return pages(path);
    return name === "page.tsx" ? [path] : [];
  });
}

test("every other portal page sends a Matching Only client home, before it reads anything", () => {
  const found = pages(join("app", "portal"));
  assert.ok(found.length > 20);
  for (const file of found) {
    const route = `/${dirname(relative(join(portal, "app"), join(portal, file))).split(sep).filter((part) => !part.startsWith("(")).join("/")}`;
    const text = read(file);
    if (matchOnlyAllows(route)) {
      assert.match(text, /isMatchOnly\(client\)/, `${route} must show its Matching Only version`);
      continue;
    }
    // The old inbox, campaigns and pipeline addresses only forward to Live Campaign, which is guarded.
    if (file.includes("(live)")) {
      assert.match(text, /redirect\(\s*[`"]\/portal\/live-campaign/, route);
      continue;
    }
    assert.match(text, /export default async function [\s\S]*?\{\n  await redirectMatchOnly\(\);\n/, `${route} needs redirectMatchOnly()`);
  }
});

test("files added after the build are named; without a build there is nothing to compare", () => {
  const files = [
    { name: "deck.pdf", uploaded_at: "2026-12-20T10:00:00Z" },
    { name: "data.xlsx", uploaded_at: "2026-12-22T10:00:00Z" },
    { name: "old", uploaded_at: null },
  ];
  assert.deepEqual(filesSinceBuild(files, "2026-12-21T00:00:00Z"), ["data.xlsx"]);
  assert.deepEqual(filesSinceBuild(files, null), []);
});

test("building needs AI and something to read", () => {
  assert.equal(buildBlocked({ claudeReady: true, files: 1, website: "" }), null);
  assert.equal(buildBlocked({ claudeReady: true, files: 0, website: "acme.com" }), null);
  assert.match(buildBlocked({ claudeReady: true, files: 0, website: " " })!, /Upload a file/);
  assert.match(buildBlocked({ claudeReady: false, files: 1, website: "" })!, /ANTHROPIC_API_KEY/);
});

const link = "https://heyrupert.com/auth/setup?token=abc";

test("the partner's email talks about the matching, never onboarding, documents or fees", () => {
  const email = shareEmail({
    firstName: "Ana", company: "Acme", email: "ana@acme.com", setupUrl: link,
    linkExpires: "Jan 5, 2027", portalHost: "heyrupert.com", signature: "Dori",
  });
  assert.equal(email.subject, "The investor matching for Acme");
  assert.ok(email.body.startsWith("Hi Ana,"));
  assert.ok(email.body.includes(link) && email.body.includes("ana@acme.com") && email.body.endsWith("Dori"));
  assert.doesNotMatch(email.body, /statement of work|service order|onboarding|fee|nda|invoice/i);
  assert.doesNotMatch(email.body, /—/);
  assert.equal(shareEmailProblem(email.subject, email.body, link), null);
});

test("the partner's email is refused without their own current link", () => {
  assert.match(shareEmailProblem("Hi", "No link here", link)!, /current link/);
  assert.match(shareEmailProblem("Hi", `${link}\nhttps://heyrupert.com/auth/setup?token=other`, link)!, /current link/);
  assert.match(shareEmailProblem("Hi", `Go to ${link}`, null)!, /no working link/);
  assert.match(shareEmailProblem("", `Go to ${link}`, link)!, /subject/);
});
