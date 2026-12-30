import { clientBadge, isMatchOnly } from "@/lib/match-only";
import { PACKAGE_LABELS, packageOf, type ClientPackage } from "@/lib/package";

const pill = "ml-sm inline-flex rounded-full border px-sm py-px align-middle text-label uppercase tracking-label";

/** "Demo", "Matching Only" or "Test" beside an internal client's name, and "Signal+" for a client on that package. */
export function ClientBadge({ client }: { client: { is_demo?: boolean; is_match_only?: boolean; is_test_pilot?: boolean; package?: ClientPackage } }) {
  const badge = clientBadge(client);
  const plus = !isMatchOnly(client) && packageOf(client) === "signal_plus";
  return (
    <>
      {badge ? <span className={`${pill} border-warning/40 text-warning`}>{badge}</span> : null}
      {plus ? <span className={`${pill} border-primary/40 text-primary`}>{PACKAGE_LABELS.signal_plus}</span> : null}
    </>
  );
}
