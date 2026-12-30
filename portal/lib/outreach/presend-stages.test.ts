import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterHunter, afterWebSearch, hunterStageGate, presendVerdict, swapStageDecision, webStageDecision } from "./presend.ts";

// The Web & Hunter Check in three stages (Weekly Readiness steps 8 to 10), and a pin on the nightly
// run's own functions, which the stages must leave exactly as they are.

const NOW = Date.parse("2026-12-05T20:00:00Z");
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const role = (result: string) => ({ result, currentTitle: "", newFirm: "", newFirmWebsite: "", newTitle: "", summary: "", evidence: [] }) as never;
const mailbox = (result: string) => ({ result, score: null, summary: "", suggestedEmail: "" }) as never;
const found = { result: "found", summary: "", evidence: [] } as never;
const notFound = { result: "not_found", summary: "", evidence: [] } as never;
const pattern = (result: string) => ({ result, pattern: "first.last@" }) as never;
const verdict = (input: Partial<Parameters<typeof presendVerdict>[0]>) => presendVerdict({ delivery: null, check: null, decision: null, now: NOW, ...input });
const check = (steps: object) => ({ status: null, steps, checked_at: daysAgo(10), had_error: false });

test("web stage: a lead with a valid pass is never checked again", () => {
  // Already passed (send_check), nothing new: kept, no search.
  assert.deepEqual(webStageDecision({ sendCheck: "pass", heldFail: null, blocked: null, verdict: verdict({}) }), { kind: "pass", reason: "Already verified.", how: "verified" });
  // A check under 180 days old that passes: the pass is saved, no search.
  const reused = webStageDecision({ sendCheck: null, heldFail: null, blocked: null, verdict: verdict({ check: check({ public: found, role: role("confirmed") }) }) });
  assert.equal(reused.kind, "pass");
  assert.equal((reused as { how: string }).how, "reused");
  // Delivered recently: pass, no search.
  assert.equal(webStageDecision({ sendCheck: null, heldFail: null, blocked: null, verdict: verdict({ delivery: { last_sent_at: daysAgo(20), delivered_at: daysAgo(20), replied_at: null, bounced_at: null } }) }).kind, "pass");
});

test("web stage: the cheap fails go straight to the Swap stage; the rest get the search or Hunter's lookup", () => {
  assert.deepEqual(webStageDecision({ sendCheck: "pass", heldFail: "An earlier email to this address bounced.", blocked: null, verdict: verdict({}) }), { kind: "swap", reason: "An earlier email to this address bounced." });
  assert.deepEqual(webStageDecision({ sendCheck: null, heldFail: null, blocked: "Blocked: x.vc refuses mail from our senders.", verdict: verdict({}) }), { kind: "swap", reason: "Blocked: x.vc refuses mail from our senders." });
  assert.deepEqual(webStageDecision({ sendCheck: null, heldFail: null, blocked: null, verdict: verdict({ decision: "remove" }) }), { kind: "swap", reason: "Removed by Rupert." });
  // Hunter valid but the firm's format differs: Hunter's lookup, in the Hunter stage.
  const differs = check({ public: notFound, role: role("confirmed"), pattern: pattern("differs"), mailbox: mailbox("valid") });
  assert.deepEqual(webStageDecision({ sendCheck: null, heldFail: null, blocked: null, verdict: verdict({ check: differs }) }), { kind: "lookup" });
  // Nothing on record: the web search, no Hunter result to reuse.
  assert.deepEqual(webStageDecision({ sendCheck: null, heldFail: null, blocked: null, verdict: verdict({}) }), { kind: "search", reuseMailbox: false });
  // A fresh Verify Emails check that never searched for the address: the search, reusing its Hunter result.
  assert.deepEqual(webStageDecision({ sendCheck: null, heldFail: null, blocked: null, verdict: verdict({ check: check({ mailbox: mailbox("unknown") }) }) }), { kind: "search", reuseMailbox: true });
});

test("after the web search: settled there (pass, or left the fund), or on to Hunter", () => {
  assert.equal(afterWebSearch({ public: found, role: role("confirmed") }).kind, "pass");
  assert.deepEqual(afterWebSearch({ public: notFound, role: role("left_firm") }), { kind: "swap", reason: "Left the fund." });
  assert.equal(afterWebSearch({ public: notFound, role: role("confirmed"), pattern: pattern("matches") }).kind, "hunter");
});

test("after Hunter: pass, fail to the Swap stage, or Hunter's lookup, as at the end of the nightly chain", () => {
  const web = { public: notFound, role: role("confirmed"), pattern: pattern("matches") };
  assert.equal(afterHunter({ ...web, mailbox: mailbox("valid") }).kind, "pass");
  assert.deepEqual(afterHunter({ ...web, mailbox: mailbox("invalid") }), { kind: "swap", reason: "Hunter: the mailbox does not exist." });
  assert.deepEqual(afterHunter({ ...web, pattern: pattern("differs"), mailbox: mailbox("valid") }), { kind: "lookup" });
  assert.equal(afterHunter({ ...web, mailbox: mailbox("accept_all") }).kind, "pass");
  // No mailbox result (Hunter down): not confirmed, which the nightly run also saves as a fail and Swaps.
  assert.deepEqual(afterHunter({ ...web }, "Hunter 500"), { kind: "swap", reason: "Not confirmed: Hunter 500" });
  assert.deepEqual(afterHunter({ ...web }), { kind: "swap", reason: "Not confirmed." });
});

test("the nightly run's functions are unchanged (the staged check only adds code)", () => {
  // These are the exact bodies on main at 71ff102 (#256). A change here changes the nightly
  // Web & Hunter Check: make it on purpose, in its own change, and update the pin with it.
  const PINNED: Record<string, string> = {
    settle: "3bae436d8e9b3b7a636b0a7a039c28ea116d1d8228bf2c4956d797a6e07272fe",
    lookupInFirmFormat: "5df2e69879e7dae455363a1a43e70a0006eb74e86e6c8e96217e83957002087e",
    // Changed on purpose 2026-12-17 (bounce-firm-block): never Swaps into a domain that refuses our
    // senders (shared firm block); a failed contact at such a domain sets the domain aside instead.
    replace: "3d3f010c3a95ce94236e15eee73443cc84d4f9f1a8e612da5f9f48fa73435526",
    // Changed on purpose 2026-12-06 (pace-first-10-days): its week is now the client's Soft Launch block
    // (paceWeekOf: first 10 sending days at 15), one line; nothing else in the body moved.
    // Changed on purpose 2026-12-10 (send-days): the client's Send Day holds are read once before the
    // rounds (loadSendDays) and passed to paceWeekOf; nothing else in the body moved.
    // Changed on purpose 2026-12-17 (bounce-firm-block): reads the shared firm block once, fails held
    // passes at a blocked domain, passes the block to replace, and (once, after the rounds, at most 5 s) records each checked domain's mail server.
    checkCampaign: "43fb7ee494f2f2e2925862c6c95962f4ffa63fcf439060cb26b851f2e440eadc",
    // Changed on purpose 2026-12-17 (bounce-firm-block): the nightly run (no client) enforces every
    // blocked domain first (unsent contacts set aside, loaded-but-unsent leads pulled from Instantly).
    // Changed on purpose 2026-12-29 (demo-client-flag): skips the demo client's row; nothing else in the body moved.
    // Changed on purpose 2026-12-29 (demo-client-flag, second review): the demo row is also told apart by its
    // campaign ids (two more columns read), and an unread demo flag is a note for the summary, never a stop.
    checkPresend: "c1c1053c838ca10e13173ec456260517e2f655b85545e2ef0462809b3e792721",
    saveVerdict: "806d3579009e8444527c97f10f8c9000432155b28ec59c68f5be14dc954a93e3",
    // Changed on purpose 2026-12-17 (bounce-firm-block): the shared firm block replaces the per-client one.
    blockedCheck: "868168ba9525f3d6910fbd00cac763e587b8491a02a154e552a06985b4c9e2d6",
    webStep: "4af3d3ca5f229455ca745e3e0c223f2c1da69388ed9262c872a6e674318b6e93",
    // Changed on purpose 2026-12-17 (bounce-firm-block): keeps Hunter's full verifier answer (details); no verdict change.
    mailboxStep: "0e5155a5c2dbed387b15cdc168509ad5bc4e62b8266c96d8044ba86ed1b0ad09",
    recoverPendingBounces: "d6cfe99838ffb4fd3f4c7608b2f5f6fb8ab57d50ea713b756e0d0804f0d53ef6",
    // Changed on purpose 2026-12-17 (bounce-firm-block): the shared firm block, also passed to replace.
    checkSwaps: "680b4f56c823596004d2a752e030906713a145bcda3bf36ff587ec6292777645",
  };
  const src = readFileSync(new URL("./presend-server.ts", import.meta.url), "utf8");
  for (const [name, hash] of Object.entries(PINNED)) {
    const m = new RegExp(`\\n(export )?(async )?function ${name}\\(`).exec(src);
    assert.ok(m, `${name} is still there`);
    const start = m.index + 1;
    const body = src.slice(start, src.indexOf("\n}\n", start) + 2);
    assert.equal(createHash("sha256").update(body).digest("hex"), hash, `${name} changed`);
  }
});

test("Swap stage: only a contact still active, unpushed and not passed is failed and Swapped; never a pushed one", () => {
  const base = { exists: true, pushed: false, slot: "active", sendCheck: null, heldFail: null } as const;
  assert.deepEqual(swapStageDecision(base), { kind: "swap" });
  // The nightly push sent it since: never write a fail on it.
  assert.deepEqual(swapStageDecision({ ...base, pushed: true, sendCheck: "pass" }), { kind: "gone", reason: "Already sent." });
  assert.deepEqual(swapStageDecision({ ...base, pushed: true, sendCheck: null }), { kind: "gone", reason: "Already sent." });
  // A later nightly run passed it, and nothing new fails it.
  assert.deepEqual(swapStageDecision({ ...base, sendCheck: "pass" }), { kind: "gone", reason: "Passed in another run." });
  // ... unless its address has bounced since (or Rupert removed it): then it is still Swapped.
  assert.deepEqual(swapStageDecision({ ...base, sendCheck: "pass", heldFail: "An earlier email to this address bounced." }), { kind: "swap" });
  // Already Swapped out (moved to reserve) or gone.
  assert.deepEqual(swapStageDecision({ ...base, slot: "reserve", sendCheck: "fail" }), { kind: "gone", reason: "Already Swapped." });
  assert.deepEqual(swapStageDecision({ ...base, sendCheck: "fail" }), { kind: "gone", reason: "Already failed and Swapped in another run." });
  assert.deepEqual(swapStageDecision({ ...base, exists: false, slot: null }), { kind: "gone", reason: "No longer in the campaign." });
});

test("Hunter stage: a changed address goes back to the web check instead of mixing with the old web result", () => {
  assert.deepEqual(hunterStageGate({ checkedEmail: "dana@fund.vc", currentEmail: "Dana@Fund.vc ", sendCheck: null }), { kind: "check" });
  const moved = hunterStageGate({ checkedEmail: "dana@fund.vc", currentEmail: "d.lee@fund.vc", sendCheck: null });
  assert.equal(moved.kind, "readdress");
  assert.match((moved as { reason: string }).reason, /now d\.lee@fund\.vc.*re-do step 8/);
  assert.deepEqual(hunterStageGate({ checkedEmail: "dana@fund.vc", currentEmail: "d.lee@fund.vc", sendCheck: "pass" }), { kind: "pass", reason: "Passed in another run." });
  assert.deepEqual(hunterStageGate({ checkedEmail: "", currentEmail: "dana@fund.vc", sendCheck: null }), { kind: "check" });
});
