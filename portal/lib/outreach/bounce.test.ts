import assert from "node:assert/strict";
import { test } from "node:test";
import { bounceComment, bounceEmail, correctionsToApply, domainOf, passedText, splitName, usableNewAddress, validButFormatDiffers } from "./bounce.ts";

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
  const swapped = { email: "a@x.vc", at: "", action: "removed" as const, replaced_by: "Ben Fox", note: "" };
  assert.equal(bounceComment(swapped), "Swapped: Ben Fox.");
  assert.equal(bounceComment(swapped, { people: false, fund: "Accel" }), "Passed the Web & Hunter Check. Swapped with another partner at Accel.");
  assert.match(bounceComment({ email: "a@x.vc", at: "", action: "new_address", new_email: "b@x.vc", note: "" }), /New address found \(b@x\.vc\); first in the next batch/);
  assert.doesNotMatch(bounceComment({ email: "a@x.vc", at: "", action: "new_address", new_email: "b@x.vc", note: "" }, { people: false }), /b@x/);
  assert.equal(bounceComment({ email: "a@x.vc", at: "", action: "removed", note: "" }), "No other contact at this fund to Swap in.");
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
  assert.match(text, /Swapped: Mr\. Miles Clements, Accel/);
  assert.match(text, /Client sees: "Bounced · Passed the Web & Hunter Check\. Swapped with another partner at Accel\."/);
  assert.equal((text.match(/Hunter's lookup found no other address/g) ?? []).length, 1);
});
