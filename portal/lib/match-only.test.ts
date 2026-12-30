import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MATCH_ONLY_PAGES,
  MATCH_ONLY_OLD_PUSH,
  buildBlocked,
  builtFromNote,
  clientBadge,
  contactName,
  filesSinceBuild,
  filesWording,
  isMatchOnly,
  isMatchOnlyColumnError,
  matchOnlyAllows,
  matchOnlyNames,
  matchOnlyNotes,
  ownSkipText,
  shareEmail,
  shareEmailProblem,
  viewerHasAccess,
  websiteNote,
  websiteRead,
  withoutFillerName,
} from "./match-only.ts";
import { PDF_IMAGE_BUDGET_BYTES, unreadableFiles } from "./material-readability.ts";
import { countWebFetches } from "./web-fetches.ts";

const portal = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(portal, path), "utf8");

test("the badge says Matching Only, not Test, for a Matching Only client", () => {
  assert.equal(clientBadge({ is_match_only: true, is_test_pilot: true }), "Matching Only");
  assert.equal(clientBadge({ is_test_pilot: true }), "Test");
  assert.equal(clientBadge({}), null);
  assert.equal(clientBadge({ is_demo: true, is_test_pilot: true }), "Demo");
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

test("the build claims the website only when a fetch brought back a usable page", () => {
  const page = (data: string) => ({ type: "web_fetch_tool_result", content: { type: "web_fetch_result", content: { source: { type: "text", data } } } });
  const count = (blocks: { type?: string; content?: unknown }[]) => {
    const counts = { ok: 0, failed: 0 };
    countWebFetches(blocks, counts);
    return counts;
  };
  assert.deepEqual(count([{ type: "text" }, page("A company page. ".repeat(40))]), { ok: 1, failed: 0 });
  assert.deepEqual(count([page("Loading"), { type: "web_fetch_tool_result", content: { type: "web_fetch_tool_result_error" } }]), { ok: 0, failed: 2 });

  assert.equal(websiteRead({ serverToolsSkipped: true, webFetches: { ok: 0, failed: 0 } }), "not_read");
  assert.equal(websiteRead({ serverToolsSkipped: false, webFetches: { ok: 0, failed: 0 } }), "not_read");
  assert.equal(websiteRead({ serverToolsSkipped: false, webFetches: { ok: 0, failed: 1 } }), "failed");
  assert.equal(websiteRead({ serverToolsSkipped: false, webFetches: { ok: 1, failed: 1 } }), "read");

  const from = { read: ["deck.pdf"], skipped: ["old.ppt: no."], website: "https://acme.com" };
  assert.equal(builtFromNote({ ...from, skipped: [], websiteRead: "read" }), "built from deck.pdf, https://acme.com.");
  assert.equal(
    builtFromNote({ ...from, websiteRead: "not_read" }),
    "built from deck.pdf. The website https://acme.com was not read. Not read: old.ppt: no.",
  );
  assert.match(websiteNote("https://acme.com", "failed")!, /nothing usable/);
  assert.equal(websiteNote("https://acme.com", "read"), null);
  assert.equal(websiteNote(null, null), null);
});

test("with no readable file, web access is required and an unread website saves nothing", () => {
  const server = read("lib/match-only-server.ts");
  assert.match(server, /requireServerTools: noFile,/);
  assert.ok(server.indexOf('if (noFile && site !== "read")') > 0);
  assert.ok(server.indexOf('if (noFile && site !== "read")') < server.indexOf("await saveProfileState("));
});

test("the older push is refused for a Matching Only client before anything is built or written", () => {
  const actions = read("app/admin/match-actions.ts");
  const push = actions.slice(actions.indexOf("export async function pushRunToClient"), actions.indexOf("async function deliverList"));
  assert.ok(push.indexOf("return { ok: false, error: MATCH_ONLY_OLD_PUSH }") > 0);
  assert.ok(push.indexOf("MATCH_ONLY_OLD_PUSH") < push.indexOf("loadPlanForRun("));
  assert.doesNotMatch(actions.slice(actions.indexOf("async function deliverList")), /match_?only/i);
  assert.match(read("app/admin/matching/match-controls.tsx"), /\{matchOnly \? null : \(\s*<button[^>]*onClick=\{push\}/);
  assert.match(MATCH_ONLY_OLD_PUSH, /never publish/);
});

test("files the AI can't read are known from their name and size", () => {
  const mb = 1024 * 1024;
  assert.equal(PDF_IMAGE_BUDGET_BYTES, 20 * mb);
  const out = unreadableFiles([
    { name: "deck.pdf", size: 15 * mb },
    { name: "data.pdf", size: 10 * mb },
    { name: "small.pdf", size: 4 * mb },
    { name: "model.xlsx", size: 45 * mb },
    { name: "photo.png", size: 6 * mb },
    { name: "old.ppt", size: mb },
  ]);
  assert.deepEqual(out.map((line) => line.split(":")[0]), ["data.pdf", "photo.png", "old.ppt"]);
  assert.match(out[0], /20\.0 MB the AI can read in one go/);
  assert.equal(ownSkipText(out[2]), "old.ppt: Old PowerPoint format can't be read. Upload a PDF instead.");
  assert.match(out[2], /Ask the client for a PDF\.$/);
  assert.equal(ownSkipText("a.xls: Old Excel format can't be read. Ask the client for .xlsx or CSV."), "a.xls: Old Excel format can't be read. Upload .xlsx or CSV instead.");
});

test("archiving closes a Matching Only portal to partners, never a real client's", () => {
  assert.equal(viewerHasAccess({ is_match_only: true, archived_at: "2026-12-22" }), false);
  assert.equal(viewerHasAccess({ is_match_only: true, archived_at: null }), true);
  assert.equal(viewerHasAccess({ archived_at: "2026-12-22" }), true);
  assert.equal(viewerHasAccess(null), false);
});

test("lists show no name when none was typed", () => {
  assert.equal(contactName({ is_match_only: true, first_name: "Matching", last_name: "Only" }, "Matching Only"), "");
  assert.equal(contactName({ is_match_only: true, first_name: "Ana" }, "Ana"), "Ana");
  assert.equal(contactName({ first_name: "Matching", last_name: "Only" }, "Matching Only"), "Matching Only");
});

test("open points read as built from the files, and other messages are left alone", () => {
  // The exact texts core.ts writes: a reworded one there must be reworded here.
  const core = read("lib/company-profile/core.ts");
  for (const text of ["nothing the founder said or shared supports it", "a secondary sub-sector needs its own founder evidence and justification."]) assert.ok(core.includes(text), text);
  assert.equal(
    filesWording("Fintech: needs confirmation (nothing the founder said or shared supports it)."),
    "Fintech: built from the files and website. Check it and confirm.",
  );
  assert.equal(filesWording("No HQ country."), "No HQ country.");
});
