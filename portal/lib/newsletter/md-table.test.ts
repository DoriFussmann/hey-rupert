import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { splitTables, stripTables, tableCells } from "./md-table.ts";

test("tables are found with their header, alignment and rows; the text around them is kept in order", () => {
  const md = "Intro line.\n\n| Region | Funds |\n| :--- | ---: |\n| United States | 4,210 |\n| Europe \\| UK | 30 |\n\nAfter.";
  const segments = splitTables(md);
  assert.deepEqual(
    segments.map((s) => s.kind),
    ["text", "table", "text"],
  );
  const table = segments[1].kind === "table" ? segments[1].table : null;
  assert.deepEqual(table, {
    header: ["Region", "Funds"],
    align: ["left", "right"],
    rows: [
      ["United States", "4,210"],
      ["Europe | UK", "30"],
    ],
  });
  assert.equal(segments[2].kind === "text" && segments[2].text, "\nAfter.");
});

test("not a table: no delimiter row, a mismatched delimiter, or inside fenced code", () => {
  assert.deepEqual(
    splitTables("a | b\nc | d").map((s) => s.kind),
    ["text"],
  );
  assert.deepEqual(
    splitTables("| a | b |\n| --- |\n| 1 | 2 |").map((s) => s.kind),
    ["text"],
  );
  assert.deepEqual(
    splitTables("```\n| a | b |\n| --- | --- |\n```").map((s) => s.kind),
    ["text"],
  );
  // Short rows are padded, long rows cut, to the header's width.
  const t = splitTables("| a | b |\n| --- | --- |\n| 1 |\n| 1 | 2 | 3 |")[0];
  assert.ok(t.kind === "table");
  assert.deepEqual(t.table.rows, [
    ["1", ""],
    ["1", "2"],
  ]);
  assert.deepEqual(tableCells("| x | y |"), ["x", "y"]);
  assert.deepEqual(tableCells("x | y"), ["x", "y"]);
});

test("stripTables takes every table out and says how many", () => {
  assert.deepEqual(stripTables("Hello."), { text: "Hello.", removed: 0 });
  const out = stripTables("A.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nB.\n\n| c |\n| --- |\n| 3 |\n\nC.");
  assert.equal(out.removed, 2);
  assert.equal(out.text, "A.\n\nB.\n\nC.");
});

test("the newsletter draft preview draws tables; the shared markdown preview is unchanged", () => {
  const editor = readFileSync(new URL("../../app/admin/newsletter/issues/[id]/draft-editor.tsx", import.meta.url), "utf8");
  // Tables are split from the guarded text (preview-guard.ts), never the raw content.
  assert.match(editor, /splitTables\(safe\.text\)/);
  assert.match(editor, /<DraftPreview content=\{value\} \/>/);
  // Cells are text children, never injected HTML.
  assert.doesNotMatch(editor, /dangerouslySetInnerHTML/);
  const shared = readFileSync(new URL("../../components/markdown-body.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(shared, /remark-gfm|md-table/);
});
