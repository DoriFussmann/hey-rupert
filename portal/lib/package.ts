// The client's package: Signal (email only) or Signal+ (email and LinkedIn),
// and the monthly fee that follows from it. Pure module (server, browser and tests).
//
// The Service Order is what a client pays by: a fee an admin set for one
// client (any amount that is not a package's fee) always wins over the package.

import { feeCents, monthlyFeeOf, setServiceOrderFees } from "./service-order.ts";

export type ClientPackage = "signal" | "signal_plus";

/**
 * Whether clients are offered Signal+. While false, the client pages are as
 * they were before packages. Before setting it to true, run
 * portal/supabase/client_package.sql: the choice is saved in that column.
 */
export const SIGNAL_PLUS_ENABLED: boolean = false;

export const PACKAGE_LABELS: Record<ClientPackage, string> = { signal: "Signal", signal_plus: "Signal+" };

export const PACKAGE_MONTHLY_FEE: Record<ClientPackage, { label: string; cents: number }> = {
  signal: { label: "$1,000", cents: 100_000 },
  signal_plus: { label: "$1,250", cents: 125_000 },
};

/** The two options as the client reads them, in the order they are shown. */
export const PACKAGE_OPTIONS: { value: ClientPackage; text: string; note: string | null }[] = [
  {
    value: "signal_plus",
    text: `${PACKAGE_LABELS.signal_plus} — email and LinkedIn, ${PACKAGE_MONTHLY_FEE.signal_plus.label} a month`,
    note: "LinkedIn's rules do not allow automation, and LinkedIn may restrict your account. Details are in the Service Order.",
  },
  {
    value: "signal",
    text: `${PACKAGE_LABELS.signal} — email, ${PACKAGE_MONTHLY_FEE.signal.label} a month`,
    note: null,
  },
];

export const PACKAGE_REQUIRED = "Choose your package first.";

export const TWO_FEES =
  "This Service Order can't be signed as it is: it would state two different monthly fees. Please contact Rupert, who will send you a corrected one.";

export const PACKAGE_MIGRATION_MISSING =
  "The package column is missing. Run portal/supabase/client_package.sql in the Supabase SQL editor, then try again.";

/** True when a database error is about the column added by client_package.sql. */
export function isPackageColumnError(message: string) {
  return /'package' column|clients\.package\b|column "package"/.test(message);
}

export function isClientPackage(value: unknown): value is ClientPackage {
  return value === "signal" || value === "signal_plus";
}

/** The client's package; Signal when the column is missing or empty. */
export function packageOf(client: { package?: unknown } | null | undefined): ClientPackage {
  return isClientPackage(client?.package) ? client.package : "signal";
}

/** The package whose monthly fee this is, or null for any other amount. */
function packageWithFee(fee: string | null | undefined): ClientPackage | null {
  const cents = feeCents(fee);
  return PACKAGE_OPTIONS.find((option) => PACKAGE_MONTHLY_FEE[option.value].cents === cents)?.value ?? null;
}

/** The Service Order text with the package's monthly fee in every place that states it. */
export function withPackageFee(content: string, chosen: ClientPackage) {
  return setServiceOrderFees(content, { monthly: PACKAGE_MONTHLY_FEE[chosen].label }).content;
}

/**
 * The Forms template's text for a client on this package. A template that
 * states any fee other than a package's is left exactly as written.
 */
export function templateForPackage(template: string, chosen: ClientPackage) {
  return packageWithFee(monthlyFeeOf(template)) ? withPackageFee(template, chosen) : template;
}

/** Whether this package's fee is stated anywhere, in any wording ("$1,000", "$1000.00", "1,000 USD"). */
function statesFeeOf(content: string, which: ClientPackage) {
  const number = String.raw`\d[\d,]*(?:\.\d+)?`;
  const amounts = content.match(new RegExp(String.raw`(?:\$|USD)\s*${number}|${number}\s*(?:USD|(?:US )?dollars)`, "gi")) ?? [];
  return amounts.some((amount) => feeCents(amount.replace(/[^\d.]/g, "")) === PACKAGE_MONTHLY_FEE[which].cents);
}

const otherPackage = (chosen: ClientPackage): ClientPackage => (chosen === "signal" ? "signal_plus" : "signal");

// ---------------------------------------------------------------------------
// The client's choice

/**
 * Whether the Statement of Work asks for the package. Not when it states a fee
 * set for this client: the two standard prices would contradict it.
 */
export function sowOffersPackage(content: string | null | undefined, enabled = SIGNAL_PLUS_ENABLED) {
  const fee = monthlyFeeOf(content);
  return enabled && (fee === null || packageWithFee(fee) !== null);
}

/**
 * Whether the Service Order asks for the package. Only when it states a
 * package's fee (a fee set for this client stays as it was issued), and either
 * choice gives a text with one monthly fee.
 */
export function orderOffersPackage(content: string | null | undefined, enabled = SIGNAL_PLUS_ENABLED) {
  if (!enabled || !content || !packageWithFee(monthlyFeeOf(content))) return false;
  return PACKAGE_OPTIONS.every(({ value }) => !statesFeeOf(withPackageFee(content, value), otherPackage(value)));
}

/**
 * The Service Order text to sign, from the text that was issued and the
 * client's choice. `package` is null when there was nothing to choose, and the
 * text is then exactly what was issued. Refused when the text would state both
 * packages' fees.
 */
export function orderToSign(
  issued: string,
  choice: unknown,
  enabled = SIGNAL_PLUS_ENABLED,
): { ok: true; content: string; package: ClientPackage | null } | { ok: false; error: string } {
  const issuedFor = packageWithFee(monthlyFeeOf(issued));
  if (!enabled || !issuedFor) return { ok: true, content: issued, package: null };
  if (!isClientPackage(choice)) {
    if (orderOffersPackage(issued, enabled)) return { ok: false, error: PACKAGE_REQUIRED };
    // Not offered: signed as issued, if that states one fee.
    return statesFeeOf(issued, otherPackage(issuedFor)) ? { ok: false, error: TWO_FEES } : { ok: true, content: issued, package: null };
  }
  const content = withPackageFee(issued, choice);
  return statesFeeOf(content, otherPackage(choice)) ? { ok: false, error: TWO_FEES } : { ok: true, content, package: choice };
}

// ---------------------------------------------------------------------------
// The fee to expect

/**
 * The monthly fee this client pays: what they signed, else what was issued,
 * else their package's fee.
 */
export function agreedMonthlyFee(source: {
  signed?: string | null;
  issued?: string | null;
  client: { package?: unknown } | null | undefined;
}) {
  return monthlyFeeOf(source.signed) ?? monthlyFeeOf(source.issued) ?? PACKAGE_MONTHLY_FEE[packageOf(source.client)].label;
}

/**
 * The monthly fee a Service Order should state after this Statement of Work:
 * the same one. For Signal+, a Statement of Work with a package's fee expects
 * the Signal+ fee instead. Null when the Statement of Work states none.
 */
export function expectedMonthlyFee(sowFee: string | null, chosen: ClientPackage) {
  if (!sowFee) return null;
  return chosen === "signal_plus" && packageWithFee(sowFee) ? PACKAGE_MONTHLY_FEE[chosen].label : sowFee;
}

/** What is wrong with the monthly fee of a Service Order about to be sent, or null. */
export function monthlyFeeProblem(
  input: { orderFee: string | null; sowFee: string | null; package: ClientPackage; customTerms: boolean },
  enabled = SIGNAL_PLUS_ENABLED,
) {
  const { orderFee, sowFee, customTerms } = input;
  if (!orderFee) return "The Service Order doesn't state a Monthly Campaign Fee.";
  const label = PACKAGE_LABELS[input.package];
  if (customTerms) {
    // Signing replaces a package's fee with the fee of the package chosen.
    const other = packageWithFee(orderFee);
    return enabled && other && other !== input.package
      ? `Monthly fee is ${orderFee}, the ${PACKAGE_LABELS[other]} price, but this client is on ${label}. If they sign for ${label}, it becomes ${PACKAGE_MONTHLY_FEE[input.package].label}.`
      : null;
  }
  const expected = expectedMonthlyFee(sowFee, input.package);
  if (!expected || expected === orderFee) return null;
  return expected === sowFee
    ? `Monthly fee is ${orderFee} here but ${sowFee} in the Statement of Work.`
    : `Monthly fee is ${orderFee} here but ${expected} for ${label}, this client's package.`;
}
