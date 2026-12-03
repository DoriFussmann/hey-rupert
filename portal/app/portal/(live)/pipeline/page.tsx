import { redirect } from "next/navigation";

// The Engagement Tracker now lives on the Live Campaign page, behind the toggle.
export default function PipelinePage({ searchParams }: { searchParams?: { tier?: string } }) {
  const tier = Number(searchParams?.tier) || null;
  redirect(`/portal/live-campaign?view=tracker${tier ? `&tier=${tier}` : ""}`);
}
