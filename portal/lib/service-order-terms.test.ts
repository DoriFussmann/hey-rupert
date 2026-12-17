import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_SERVICE_ORDER,
  feeLabelFromInput,
  monthlyFeeOf,
  setServiceOrderFees,
  setupFeeOf,
} from "./service-order.ts";

test("typed fees normalize to the document form", () => {
  assert.equal(feeLabelFromInput("200"), "$200");
  assert.equal(feeLabelFromInput("$1000"), "$1,000");
  assert.equal(feeLabelFromInput(" 1,000.50 "), "$1,000.50");
  assert.equal(feeLabelFromInput("0"), null);
  assert.equal(feeLabelFromInput("abc"), null);
  assert.equal(feeLabelFromInput(""), null);
  assert.equal(feeLabelFromInput("-5"), null);
});

test("both fees change in the summary and in Section 5", () => {
  const out = setServiceOrderFees(DEFAULT_SERVICE_ORDER, { setup: "$200", monthly: "$600" });
  assert.equal(out.setupCount, 2);
  assert.equal(out.monthlyCount, 2);
  assert.equal(setupFeeOf(out.content), "$200");
  assert.equal(monthlyFeeOf(out.content), "$600");
  assert.match(out.content, /5\.1 \*\*Setup Fee\.\*\* \$200, one-time/);
  assert.match(out.content, /5\.2 \*\*Monthly Campaign Fee\.\*\* \$600 per Service Month/);
  assert.doesNotMatch(out.content, /\$250|\$1,000/);
});

test("only the fee given changes; running it again is stable", () => {
  const once = setServiceOrderFees(DEFAULT_SERVICE_ORDER, { setup: "$200" });
  assert.equal(monthlyFeeOf(once.content), "$1,000");
  const twice = setServiceOrderFees(once.content, { setup: "$200" });
  assert.equal(twice.content, once.content);
});
