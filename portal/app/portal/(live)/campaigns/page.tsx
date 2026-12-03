import { redirect } from "next/navigation";
import { RANGE_PRESETS } from "@/lib/outreach/day-summary";

// Campaign Analytics now lives on the Live Campaign page, behind the toggle.
export default function CampaignsPage({ searchParams }: { searchParams?: { range?: string } }) {
  const range = RANGE_PRESETS.find((p) => p.value === searchParams?.range)?.value;
  redirect(`/portal/live-campaign?view=analytics${range ? `&range=${range}` : ""}`);
}
