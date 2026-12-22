import { clientBadge } from "@/lib/match-only";

/** "Matching Only" or "Test" beside an internal client's name; nothing for a real client. */
export function ClientBadge({ client }: { client: { is_match_only?: boolean; is_test_pilot?: boolean } }) {
  const badge = clientBadge(client);
  if (!badge) return null;
  return (
    <span className="ml-sm inline-flex rounded-full border border-warning/40 px-sm py-px align-middle text-label uppercase tracking-label text-warning">
      {badge}
    </span>
  );
}
