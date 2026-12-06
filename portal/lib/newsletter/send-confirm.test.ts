import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmationProblem } from "./send-confirm.ts";

test("a send needs both confirmations and the same number of people", () => {
  assert.equal(confirmationProblem({ reviewed: true, final: true, count: 12 }, 12), null);
  for (const bad of [undefined, null, {}, "yes", { reviewed: true, count: 12 }, { final: true, count: 12 }, { reviewed: true, final: false, count: 12 }, { reviewed: "true", final: true, count: 12 }]) {
    assert.match(String(confirmationProblem(bad, 12)), /confirm twice/);
  }
  assert.match(String(confirmationProblem({ reviewed: true, final: true, count: 11 }, 12)), /list changed/);
  assert.match(String(confirmationProblem({ reviewed: true, final: true, count: "12" }, 12)), /list changed/);
  assert.match(String(confirmationProblem({ reviewed: true, final: true }, 12)), /list changed/);
});
