import assert from "node:assert/strict";
import test from "node:test";
import {
  DB_VERSIONS,
  FIELD_GROUPS,
  LATEST_DB_VERSION,
  dbVersion,
  dbVersionFileName,
  dbVersionOfFile,
  dbVersionPath,
} from "./fund-db-versions.ts";

test("versions are unique, oldest first, and the latest is last", () => {
  const labels = DB_VERSIONS.map((version) => version.label);
  assert.equal(new Set(labels).size, labels.length);
  const numbers = labels.map(Number);
  assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
  assert.equal(LATEST_DB_VERSION.label, "7.2");
  assert.equal(LATEST_DB_VERSION.records, 56632);
});

test("a whole-number version is base or major, a decimal one is a point version", () => {
  for (const version of DB_VERSIONS) {
    assert.equal(version.kind === "Point", version.label.includes("."), `v${version.label}`);
  }
  assert.equal(DB_VERSIONS[0].kind, "Base");
});

test("a file is matched to its version by name", () => {
  assert.equal(dbVersionOfFile("Hey Rupert Funds Database v7.2.xlsx")?.label, "7.2");
  assert.equal(dbVersionOfFile("Hey_Rupert_Funds_Database_v7.xlsx")?.label, "7");
  assert.equal(dbVersionOfFile("Hey Rupert Funds Database v1.1 (1).xlsx")?.label, "1.1");
  assert.equal(dbVersionOfFile("hey rupert funds database V3.XLSX")?.label, "3");
  // v7 must not be read out of v7.1, nor v1 out of v1.1.
  assert.equal(dbVersionOfFile("Hey Rupert Funds Database v7.1.xlsx")?.label, "7.1");
});

test("a file that names no known version, or isn't an .xlsx, is refused", () => {
  assert.equal(dbVersionOfFile("Hey Rupert Funds Database v9.xlsx"), null);
  assert.equal(dbVersionOfFile("Hey Rupert Funds Database v7.2.csv"), null);
  assert.equal(dbVersionOfFile("Funds_Merged_Criteria.xlsx"), null);
  assert.equal(dbVersionOfFile("review7.2.xlsx"), null);
  assert.equal(dbVersionOfFile(""), null);
});

test("every version's own download name maps back to it, and paths stay in the versions folder", () => {
  for (const version of DB_VERSIONS) {
    assert.equal(dbVersionOfFile(dbVersionFileName(version.label))?.label, version.label);
    assert.equal(dbVersionPath(version.label), `versions/v${version.label}.xlsx`);
  }
  assert.equal(dbVersion("../7"), null);
});

test("the field groups cover the 39 columns once each", () => {
  const columns = FIELD_GROUPS.flatMap((group) => group.fields)
    .flatMap((row) => row.field.split(/,| or /))
    .map((name) => name.replace(/\(.*\)/, "").trim());
  // Vertical is listed twice on purpose: it can satisfy "Industry or Vertical" and is recommended on its own.
  const unique = new Set(columns);
  assert.equal(columns.length - unique.size, 1);
  assert.equal(unique.size, 39);
  assert.ok(FIELD_GROUPS.some((group) => group.required));
});
