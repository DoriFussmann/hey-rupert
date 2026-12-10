import type { WarRoomClient } from "@/lib/outreach/war-room-server";

// "Ready?" for a client's next sending day, shared by the Overview and the Daily Check: are its new
// investors through the pre-send check, and is the campaign running.

export function readiness(next: WarRoomClient["nextDay"], running: { state: string; detail: string }): { ok: boolean; text: string } {
  if (!next) return { ok: true, text: "No sending day in the next 7 days." };
  if (running.state === "problem") return { ok: false, text: running.detail };
  if (next.firsts === 0) return { ok: true, text: next.followups ? "Follow-ups only." : "Nothing planned." };
  const checked = Math.min(next.firsts, next.loaded + next.ready);
  if (checked >= next.firsts) return { ok: true, text: `All ${next.firsts} new investors checked.` };
  return { ok: false, text: `${checked} of ${next.firsts} checked. The other ${next.firsts - checked} get tonight's pre-send check.` };
}
