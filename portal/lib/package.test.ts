import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PACKAGE_MONTHLY_FEE,
  PACKAGE_OPTIONS,
  SIGNAL_PLUS_ENABLED,
  TWO_FEES,
  agreedMonthlyFee,
  expectedMonthlyFee,
  isPackageColumnError,
  monthlyFeeProblem,
  orderOffersPackage,
  orderToSign,
  packageOf,
  sowOffersPackage,
  templateForPackage,
  withPackageFee,
} from "./package.ts";
import { DEFAULT_SERVICE_ORDER, feeCents, monthlyFeeOf, setServiceOrderFees, setupFeeOf } from "./service-order.ts";
import { DEFAULT_STATEMENT_OF_WORK } from "./statement-of-work.ts";

const custom = setServiceOrderFees(DEFAULT_SERVICE_ORDER, { monthly: "$600" }).content;

test("Signal+ is off until it is switched on", () => {
  assert.equal(SIGNAL_PLUS_ENABLED, false);
  assert.equal(sowOffersPackage(DEFAULT_STATEMENT_OF_WORK), false);
  assert.equal(orderOffersPackage(DEFAULT_SERVICE_ORDER), false);
  assert.deepEqual(orderToSign(DEFAULT_SERVICE_ORDER, "signal_plus"), { ok: true, content: DEFAULT_SERVICE_ORDER, package: null });
});

test("a client is on Signal unless the column says otherwise", () => {
  assert.equal(packageOf({ package: "signal_plus" }), "signal_plus");
  for (const client of [{ package: "signal" }, { package: null }, { package: "gold" }, {}, null, undefined]) {
    assert.equal(packageOf(client), "signal");
  }
});

test("each fee's label and cents agree, and the options state them, Signal+ first", () => {
  for (const fee of Object.values(PACKAGE_MONTHLY_FEE)) assert.equal(feeCents(fee.label), fee.cents);
  assert.deepEqual(PACKAGE_OPTIONS.map((option) => option.text), [
    "Signal+ — email and LinkedIn, $1,250 a month",
    "Signal — email, $1,000 a month",
  ]);
});

test("a missing column is told apart from other errors", () => {
  assert.ok(isPackageColumnError("Could not find the 'package' column of 'clients' in the schema cache"));
  assert.ok(isPackageColumnError("column clients.package does not exist"));
  assert.ok(isPackageColumnError('column "package" of relation "clients" does not exist'));
  assert.ok(!isPackageColumnError('new row violates check constraint "clients_package_check"'));
  assert.ok(!isPackageColumnError("Could not find the 'is_match_only' column of 'clients' in the schema cache"));
});

test("the text to sign carries the chosen package's fee everywhere, and nothing else changes", () => {
  const plus = orderToSign(DEFAULT_SERVICE_ORDER, "signal_plus", true);
  assert.ok(plus.ok);
  assert.equal(plus.package, "signal_plus");
  assert.equal(monthlyFeeOf(plus.content), "$1,250");
  assert.equal(setupFeeOf(plus.content), "$250");
  assert.doesNotMatch(plus.content, /\$1,000/);
  assert.equal(plus.content.replaceAll("$1,250", "$1,000"), DEFAULT_SERVICE_ORDER);

  // Issued for Signal+, signed for Signal.
  const back = orderToSign(plus.content, "signal", true);
  assert.ok(back.ok);
  assert.equal(back.content, DEFAULT_SERVICE_ORDER);
});

test("no choice, no signature", () => {
  for (const choice of [undefined, null, "", "gold"]) assert.equal(orderToSign(DEFAULT_SERVICE_ORDER, choice, true).ok, false);
});

test("a fee set for one client is not replaced by the choice", () => {
  assert.equal(orderOffersPackage(custom, true), false);
  assert.deepEqual(orderToSign(custom, "signal_plus", true), { ok: true, content: custom, package: null });
  assert.equal(sowOffersPackage("**Monthly Campaign Fee:** $600", true), false);
  assert.equal(sowOffersPackage(DEFAULT_STATEMENT_OF_WORK, true), true);
  assert.equal(sowOffersPackage("No fee stated", true), true);
});

test("a Service Order with no readable monthly fee offers no choice", () => {
  assert.equal(orderOffersPackage("No fee stated", true), false);
  assert.equal(orderOffersPackage("", true), false);
});

test("the monthly fee: signed, then issued, then the package's", () => {
  const plus = { package: "signal_plus" };
  assert.equal(agreedMonthlyFee({ client: plus }), "$1,250");
  assert.equal(agreedMonthlyFee({ client: {} }), "$1,000");
  assert.equal(agreedMonthlyFee({ issued: custom, client: plus }), "$600");
  assert.equal(agreedMonthlyFee({ signed: withPackageFee(DEFAULT_SERVICE_ORDER, "signal_plus"), issued: DEFAULT_SERVICE_ORDER, client: plus }), "$1,250");
});

test("the Service Order's fee is checked against the package, or the client's own fee", () => {
  assert.equal(expectedMonthlyFee("$1,000", "signal_plus"), "$1,250");
  assert.equal(expectedMonthlyFee("$1,250", "signal"), "$1,250");
  assert.equal(expectedMonthlyFee("$600", "signal_plus"), "$600");
  assert.equal(expectedMonthlyFee(null, "signal"), null);

  const check = (orderFee: string | null, sowFee: string | null, pkg: "signal" | "signal_plus", customTerms = false, enabled = false) =>
    monthlyFeeProblem({ orderFee, sowFee, package: pkg, customTerms }, enabled);
  // As before for Signal.
  assert.equal(check("$1,000", "$1,000", "signal"), null);
  assert.equal(check("$1,000", null, "signal"), null);
  assert.equal(check("$1,000", "$600", "signal"), "Monthly fee is $1,000 here but $600 in the Statement of Work.");
  assert.equal(check("$600", "$1,000", "signal", true), null);
  assert.match(check(null, "$1,000", "signal") ?? "", /doesn't state/);
  // Signal+.
  assert.equal(check("$1,250", "$1,000", "signal_plus"), null);
  assert.equal(check("$1,250", "$1,250", "signal_plus"), null);
  assert.match(check("$1,000", "$1,000", "signal_plus") ?? "", /\$1,250 for Signal\+/);
  assert.equal(check("$1,250", "$1,000", "signal"), "Monthly fee is $1,250 here but $1,000 in the Statement of Work.");
  assert.equal(check("$1,250", "$1,250", "signal"), null);
  assert.equal(check("$1,000", "$1,250", "signal"), "Monthly fee is $1,000 here but $1,250 in the Statement of Work.");
  assert.notEqual(check("$1000", "$1,000", "signal"), null);
});

test("a custom fee equal to the other package's is flagged only when signing would change it", () => {
  const input = { orderFee: "$1,000", sowFee: "$1,000", package: "signal_plus" as const, customTerms: true };
  assert.equal(monthlyFeeProblem(input, false), null);
  assert.match(monthlyFeeProblem(input, true) ?? "", /becomes \$1,250/);
  assert.equal(monthlyFeeProblem({ ...input, orderFee: "$600" }, true), null);
});

test("a template's own fee is left as written; only a package's fee follows the client", () => {
  const at = (monthly: string) => setServiceOrderFees(DEFAULT_SERVICE_ORDER, { monthly }).content;
  for (const pkg of ["signal", "signal_plus"] as const) {
    assert.equal(templateForPackage(at("$1,200"), pkg), at("$1,200"));
    assert.equal(templateForPackage("No fee stated", pkg), "No fee stated");
  }
  assert.equal(templateForPackage(DEFAULT_SERVICE_ORDER, "signal"), DEFAULT_SERVICE_ORDER);
  assert.equal(templateForPackage(DEFAULT_SERVICE_ORDER, "signal_plus"), at("$1,250"));
  assert.equal(templateForPackage(at("$1,250"), "signal"), DEFAULT_SERVICE_ORDER);
});

test("a signed order never states two monthly fees", () => {
  const clause = (amount: string) => `- **Monthly Campaign Fee:** $1,000 per Service Month\n\n5.2 The Monthly Campaign Fee is ${amount} per Service Month.`;
  const refused = { ok: false, error: TWO_FEES };
  for (const amount of ["$1,000", "$1000", "$1,000.00", "US$1,000", "USD 1,000", "1,000 dollars"]) {
    const issued = clause(amount);
    assert.equal(orderOffersPackage(issued, true), false, amount);
    assert.deepEqual(orderToSign(issued, "signal_plus", true), refused, amount);
    // As issued it states one fee: it can still be signed, unchanged.
    assert.deepEqual(orderToSign(issued, undefined, true), { ok: true, content: issued, package: null });
    // Generated for Signal+, it states both: never signed, with or without a choice.
    const mixed = withPackageFee(issued, "signal_plus");
    assert.equal(orderOffersPackage(mixed, true), false);
    assert.deepEqual(orderToSign(mixed, undefined, true), refused);
    assert.deepEqual(orderToSign(mixed, "signal_plus", true), refused);
  }
  // Other amounts and plain numbers are not a fee.
  for (const amount of ["$1,000,000", "$1,000.50", "for 1,000 funds"]) assert.equal(orderOffersPackage(clause(amount), true), true, amount);
});
