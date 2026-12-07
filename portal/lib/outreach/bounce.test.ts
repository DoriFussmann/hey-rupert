import assert from "node:assert/strict";
import { test } from "node:test";
import { bounceComment, bounceEmail, correctionsToApply, domainOf, needsRecovery, passedText, splitName, usableNewAddress, validButFormatDiffers } from "./bounce.ts";

const mailbox = (result: string) => ({ result, score: 90, summary: "", suggestedEmail: "" });
const pub = (result: string) => ({ result, summary: "", evidence: [] });
const pattern = (result: string) => ({ result, pattern: "" });

test("validButFormatDiffers: Hunter valid, no page, the firm's format differs", () => {
  assert.equal(validButFormatDiffers({ public: pub("not_found"), mailbox: mailbox("valid"), pattern: pattern("differs") } as never), true);
  assert.equal(validButFormatDiffers({ public: pub("not_found"), mailbox: mailbox("valid"), pattern: pattern("matches") } as never), false);
  assert.equal(validButFormatDiffers({ public: pub("not_found"), mailbox: mailbox("valid"), pattern: pattern("unknown") } as never), false);
  assert.equal(validButFormatDiffers({ public: pub("found"), mailbox: mailbox("valid"), pattern: pattern("differs") } as never), false);
  assert.equal(validButFormatDiffers(null), false);
});

test("passedText: says which step passed it, or the earlier proof", () => {
  assert.match(passedText({ public: pub("found") } as never), /^Web: a page shows/);
  assert.equal(
    passedText({ public: pub("not_found"), mailbox: mailbox("valid"), pattern: pattern("differs") } as never),
    "Web: no page showed this address. Hunter: mailbox valid; the firm's other addresses use a different format.",
  );
  assert.equal(passedText(null, "An earlier email was delivered."), "Earlier proof: An earlier email was delivered.");
  assert.equal(passedText(null, null), "No check on record.");
});

test("splitName drops honorifics; domainOf", () => {
  assert.deepEqual(splitName("Mr. Ping Li", "Ping"), { first: "Ping", last: "Li" });
  assert.deepEqual(splitName("Dr Ana Maria Lopez"), { first: "Ana", last: "Lopez" });
  assert.deepEqual(splitName("Cher"), { first: "Cher", last: "" });
  assert.equal(domainOf("Ping@Accel.com"), "accel.com");
});

test("usableNewAddress: different and valid only", () => {
  assert.equal(usableNewAddress("ping@accel.com", "pli@accel.com", "valid"), true);
  assert.equal(usableNewAddress("ping@accel.com", "PING@accel.com", "valid"), false);
  assert.equal(usableNewAddress("ping@accel.com", "pli@accel.com", "accept_all"), false);
  assert.equal(usableNewAddress("ping@accel.com", null, null), false);
});

test("correctionsToApply: unsent contacts at the same fund still on the old address", () => {
  const messages = [
    { id: "1", firm_id: "F1", pushed_at: null, person: { email: "Ping@accel.com" } },
    { id: "2", firm_id: "F1", pushed_at: "2026-12-01T00:00:00Z", person: { email: "ping@accel.com" } },
    { id: "3", firm_id: "F2", pushed_at: null, person: { email: "ping@accel.com" } },
    { id: "4", firm_id: "F1", pushed_at: null, person: { email: "pli@accel.com" } },
  ];
  assert.deepEqual(correctionsToApply(messages, [{ firm_id: "F1", email_key: "ping@accel.com", email: "pli@accel.com" }]), [["1", "pli@accel.com"]]);
  assert.deepEqual(correctionsToApply(messages, [{ firm_id: "F1", email_key: "ping@accel.com", email: "" }]), []);
});

test("bounceComment: names for Rupert, the fund only and calm words for the client", () => {
  const swapped = { email: "a@x.vc", at: "", action: "removed" as const, replaced_by: "Ben Fox", passed: "Hunter: mailbox valid.", note: "" };
  assert.equal(bounceComment(swapped, { people: true }), "Swapped: Ben Fox.");
  assert.equal(bounceComment(swapped, { fund: "Accel" }), "Passed the Web & Hunter Check. Swapped with another partner at Accel.", "the client's view by default");
  assert.equal(bounceComment({ ...swapped, passed: undefined }, { fund: "Accel" }), "Swapped with another partner at Accel.");
  assert.match(bounceComment({ email: "a@x.vc", at: "", action: "new_address", new_email: "b@x.vc", note: "" }, { people: true }), /New address found \(b@x\.vc\); first in the next batch/);
  assert.doesNotMatch(bounceComment({ email: "a@x.vc", at: "", action: "new_address", new_email: "b@x.vc", note: "" }), /b@x/);
  assert.equal(bounceComment({ email: "a@x.vc", at: "", action: "removed", note: "" }, { people: true }), "No other contact at this fund to Swap in.");
  assert.equal(bounceComment(null), "");
});

test("bounceEmail: client, investor, timing, how it passed, what Rupert did", () => {
  const { subject, text } = bounceEmail({
    portalUrl: "https://x.test",
    company: "Argentl",
    clientId: "c1",
    message: { fund_name: "Accel", person: { name: "Ms. Casey Aylward" }, sent_at: "2026-12-02T15:50:24.599Z", last_step: 1 },
    bouncedEmail: "caylward@accel.com",
    at: "2026-12-02T15:50:33.241Z",
    record: { email: "caylward@accel.com", at: "2026-12-02T15:50:33.241Z", action: "removed", replaced_by: "Mr. Miles Clements", passed: "Hunter: mailbox valid.", note: "" },
    lookupNote: "Hunter's lookup found no other address for this person.",
  });
  assert.equal(subject, "Bounce · Argentl · Casey Aylward (Accel)");
  assert.match(text, /^Client: Argentl/);
  assert.match(text, /First email sent Wed, Dec 2, 10:50 AM ET · bounced 9s later/);
  assert.match(text, /Web & Hunter Check: Hunter: mailbox valid\./);
  assert.match(text, /Next at Accel: Mr\. Miles Clements, being checked now/);
  assert.match(text, /Client sees: "Passed the Web & Hunter Check\. Swapped with another partner at Accel\."/);
  assert.equal((text.match(/Hunter's lookup found no other address/g) ?? []).length, 1);
});

test("needsRecovery: unhandled, a corrected address that bounced too, and stale claims on the nightly run", () => {
  const person = { email: "pli@accel.com" };
  assert.equal(needsRecovery({ bounced_at: "t", bounce: null, person }), true);
  assert.equal(needsRecovery({ bounced_at: null, bounce: null, person }), false);
  assert.equal(needsRecovery({ bounced_at: "t", bounce: { email: "ping@accel.com", at: "", action: "new_address", new_email: "pli@accel.com", note: "" }, person }), true);
  assert.equal(needsRecovery({ bounced_at: "t", bounce: { email: "a", at: "", action: "removed", replaced_by: "X", note: "" }, person }), false);
  const claimed = { bounced_at: "t", bounce: { email: "a", at: "", action: "removed" as const, note: "Being handled.", claimed_at: "2026-01-01T00:00:00Z" }, person };
  assert.equal(needsRecovery({ ...claimed, bounce: { ...claimed.bounce, claimed_at: new Date().toISOString() } }, { retryStale: true }), false, "a fresh claim is still running");
  assert.equal(needsRecovery(claimed), false);
  assert.equal(needsRecovery(claimed, { retryStale: true }), true);
});

test("validButFormatDiffers: never for someone who left the fund", () => {
  assert.equal(validButFormatDiffers({ role: { result: "left_firm" }, public: pub("not_found"), mailbox: mailbox("valid"), pattern: pattern("differs") } as never), false);
});

import { domainRejectsInbox } from "./bounce.ts";

test("domainRejectsInbox: two bounces at a domain and nothing ever opened there", () => {
  const b = (email: string, extra = {}) => ({ person: { email }, bounced_at: "t", ...extra });
  assert.equal(domainRejectsInbox([b("a@bvp.com")], "bvp.com"), false, "one bounce is an address problem");
  assert.equal(domainRejectsInbox([b("a@bvp.com"), b("b@bvp.com")], "bvp.com"), true);
  assert.equal(domainRejectsInbox([b("a@bvp.com"), b("b@bvp.com"), { person: { email: "c@bvp.com" }, opened_at: "t" }], "bvp.com"), false, "mail got through once");
  assert.equal(domainRejectsInbox([b("a@bvp.com"), b("b@x.vc")], "bvp.com"), false);
  // A contact moved to a new address keeps its first bounce under the old one.
  assert.equal(domainRejectsInbox([{ person: { email: "new@bvp.com" }, bounce: { email: "old@bvp.com", at: "", action: "new_address" as const, note: "" } }, b("c@bvp.com")], "bvp.com"), true);
});

test("bounceComment: a blocked fund, calm for the client", () => {
  const r = { email: "a@bvp.com", at: "", action: "removed" as const, blocked: true, note: "" };
  assert.equal(bounceComment(r, { fund: "Bessemer" }), "Bessemer's mail server isn't accepting these emails, so we've stopped sending there.");
});
