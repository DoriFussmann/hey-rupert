import assert from "node:assert/strict";
import test from "node:test";
import { safeLocalPath } from "./safe-local-path.ts";

test("safeLocalPath keeps paths on this site and refuses everything else", () => {
  assert.equal(safeLocalPath("/login?next=%2Fportal"), "/login?next=%2Fportal");
  assert.equal(safeLocalPath("/portal"), "/portal");
  for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "evil", "", null, undefined, "/x\r\nSet-Cookie: a=b"]) assert.equal(safeLocalPath(bad), "/login");
});
