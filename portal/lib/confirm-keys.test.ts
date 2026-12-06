import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CAUTIOUS_DELAY_MS, confirmClickCounts, confirmKeyAction, initialFocus } from "./confirm-keys.ts";

test("an ordinary dialog behaves as before: Enter is yes unless Cancel has focus", () => {
  assert.equal(initialFocus(false), "ok");
  assert.equal(confirmKeyAction({ key: "Enter", cautious: false, elapsedMs: 0, focus: "ok" }), "yes");
  assert.equal(confirmKeyAction({ key: "Enter", cautious: false, elapsedMs: 0, focus: "other" }), "yes");
  assert.equal(confirmKeyAction({ key: "Enter", cautious: false, elapsedMs: 0, focus: "cancel" }), "no");
  assert.equal(confirmKeyAction({ key: " ", cautious: false, elapsedMs: 0, focus: "ok" }), "pass");
  assert.equal(confirmKeyAction({ key: "Escape", cautious: false, elapsedMs: 0, focus: "ok" }), "no");
  assert.equal(confirmKeyAction({ key: "Tab", cautious: false, elapsedMs: 0, focus: "ok" }), "focus-next");
  assert.ok(confirmClickCounts(false, 0));
});

test("a cautious dialog: Cancel first, nothing confirms in the first 800 ms, and Enter is yes only on the confirm button", () => {
  assert.equal(CAUTIOUS_DELAY_MS, 800);
  assert.equal(initialFocus(true), "cancel");
  for (const focus of ["ok", "cancel", "other"] as const) {
    assert.equal(confirmKeyAction({ key: "Enter", cautious: true, elapsedMs: 799, focus }), "ignore", `held Enter, ${focus}`);
    assert.equal(confirmKeyAction({ key: " ", cautious: true, elapsedMs: 0, focus }), "ignore");
  }
  assert.ok(!confirmClickCounts(true, 799));
  assert.ok(confirmClickCounts(true, 800));
  assert.equal(confirmKeyAction({ key: "Enter", cautious: true, elapsedMs: 800, focus: "ok" }), "yes");
  assert.equal(confirmKeyAction({ key: "Enter", cautious: true, elapsedMs: 5000, focus: "cancel" }), "no");
  assert.equal(confirmKeyAction({ key: "Enter", cautious: true, elapsedMs: 5000, focus: "other" }), "ignore", "a bare Enter is not yes");
  assert.equal(confirmKeyAction({ key: " ", cautious: true, elapsedMs: 800, focus: "ok" }), "pass");
  assert.equal(confirmKeyAction({ key: "Escape", cautious: true, elapsedMs: 0, focus: "cancel" }), "no", "Escape always works");
  // Auto-repeat of a held Enter never answers a cautious dialog, even late and on the confirm button.
  assert.equal(confirmKeyAction({ key: "Enter", cautious: true, elapsedMs: 5000, focus: "ok", repeat: true }), "ignore");
  assert.equal(confirmKeyAction({ key: "Enter", cautious: true, elapsedMs: 5000, focus: "ok", repeat: false }), "yes");
  assert.equal(confirmKeyAction({ key: "Enter", cautious: false, elapsedMs: 0, focus: "ok", repeat: true }), "yes", "ordinary dialogs unchanged");
});

test("the final send and schedule confirmations are cautious, guarded against re-entry, and lock the recipients during review", () => {
  const step = readFileSync(new URL("../app/admin/newsletter/issues/[id]/send-step.tsx", import.meta.url), "utf8");
  assert.match(step, /cancelLabel: "Go Back", cautious: true/);
  assert.match(step, /if \(sendingRef\.current\) return;\s*sendingRef\.current = true;/);
  assert.match(step, /finally \{\s*sendingRef\.current = false;/);
  assert.match(step, /disabled=\{busy \|\| !can \|\| Boolean\(review\)\}/);
  const dialog = readFileSync(new URL("../components/confirm-dialog.ts", import.meta.url), "utf8");
  assert.match(dialog, /confirmKeyAction\(/);
  assert.match(dialog, /confirmClickCounts\(cautious, performance\.now\(\) - openedAt\)/);
  assert.match(dialog, /const openedAt = performance\.now\(\);/);
  assert.match(dialog, /repeat: event\.repeat/);
  assert.doesNotMatch(dialog, /Date\.now\(\)/);
});
