import { redirect } from "next/navigation";

// The Daily Check page was removed (CEO, 2026-12-11): its verdicts and "Fix now" findings now come in
// the evening email (lib/outreach/daily-summary-server.ts), which also saves each day's row in
// daily_checks for Weekly Readiness's "Lessons from last week". Old links land on the War Room.
export default function DailyCheckGone() {
  redirect("/admin/war-room");
}
