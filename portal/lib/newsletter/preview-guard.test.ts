import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MAX_EMPHASIS_RUN, PREVIEW_FAILED, PREVIEW_MAX_CHARS, TOO_NESTED, previewText } from "./preview-guard.ts";

test("ordinary text passes unchanged", () => {
  const body = "## A heading\n\n> A quote\n>> nested\n\nSome *emphasis* and __strong__ text.\n\n| a | b |\n| - | - |\n| 1 | 2 |";
  assert.deepEqual(previewText(body), { ok: true, text: body, cut: false });
  assert.deepEqual(previewText(`${"> ".repeat(20)}deep but allowed`), { ok: true, text: `${"> ".repeat(20)}deep but allowed`, cut: false });
});

test("more than 20 > at the start of a line is refused, spaced or not", () => {
  assert.deepEqual(previewText(">".repeat(21)), { ok: false, message: TOO_NESTED });
  assert.deepEqual(previewText(`Intro.\n\n${"> ".repeat(21)}x`), { ok: false, message: TOO_NESTED });
  assert.deepEqual(previewText(">".repeat(20_000)), { ok: false, message: TOO_NESTED });
  assert.ok(previewText(`a${">".repeat(100)}`).ok, "> inside a line is not a quote");
  assert.equal(TOO_NESTED, "This text is too deeply nested to preview.");
});

test("more than 2,000 emphasis markers in one paragraph is refused; spread over paragraphs is fine", () => {
  assert.deepEqual(previewText("*a**b".repeat(700)), { ok: false, message: TOO_NESTED });
  assert.ok(previewText("*".repeat(MAX_EMPHASIS_RUN)).ok);
  assert.ok(!previewText("_".repeat(MAX_EMPHASIS_RUN + 1)).ok);
  assert.ok(previewText(Array.from({ length: 10 }, () => "*a* ".repeat(150)).join("\n\n")).ok);
});

test("long text is capped at the saved limit, and 200 KB of pathological text is handled fast", () => {
  const long = "word ".repeat(10_000);
  const out = previewText(long);
  assert.ok(out.ok && out.cut && out.text.length === PREVIEW_MAX_CHARS);
  const start = Date.now();
  assert.ok(!previewText(">".repeat(200_000)).ok);
  assert.ok(!previewText("*a**b".repeat(40_000)).ok);
  assert.ok(Date.now() - start < 200);
});

test("every markdown preview of the draft goes through the guard and an error boundary", () => {
  const dir = new URL("../../app/admin/newsletter/issues/[id]/", import.meta.url);
  const preview = readFileSync(new URL("site-preview.tsx", dir), "utf8");
  assert.match(preview, /previewText\(/);
  assert.match(preview, /<PreviewBoundary/);
  const editor = readFileSync(new URL("draft-editor.tsx", dir), "utf8");
  assert.match(editor, /previewText\(content\)/);
  assert.match(editor, /<PreviewBoundary/);
  const boundary = readFileSync(new URL("preview-boundary.tsx", dir), "utf8");
  assert.match(boundary, /getDerivedStateFromError/);
  assert.match(boundary, /PREVIEW_FAILED/);
  assert.equal(PREVIEW_FAILED, "The preview could not be drawn. Your text is unchanged.");
  assert.match(readFileSync(new URL("publish-step.tsx", dir), "utf8"), /<SitePreview article=\{article\} \/>/, "step 4 uses the guarded SitePreview");
});
