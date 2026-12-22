import "server-only";
import { redirect } from "next/navigation";
import { getPortalShell } from "@/lib/data";
import { MATCH_ONLY_HOME, isMatchOnly } from "@/lib/match-only";

/**
 * First line of every portal page a Matching Only client doesn't have
 * (matchOnlyAllows lists the ones it does): sends them to the portal home.
 * It asks for the client in the session, so it holds for a signed-in partner
 * as well as for View as Client.
 */
export async function redirectMatchOnly() {
  const { client } = await getPortalShell();
  if (isMatchOnly(client)) redirect(MATCH_ONLY_HOME);
}
