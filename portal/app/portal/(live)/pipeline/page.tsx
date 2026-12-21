import { redirect } from "next/navigation";

// The Engagement Tracker became the Campaign Summary (2026-12-21), on the Live Campaign page.
export default function PipelinePage() {
  redirect("/portal/live-campaign?view=summary");
}
