"use client";

import { useRouter } from "next/navigation";
import { stopCampaignAction } from "@/app/portal/live-campaign/actions";
import { StopCampaign } from "@/components/stop-campaign";

/** The client's Stop Campaign button. Shown only while the campaign is running. */
export function StopCampaignCard({ readOnly }: { readOnly: boolean }) {
  const router = useRouter();
  return (
    <StopCampaign
      disabled={readOnly}
      explain="No more emails go out from your inbox, first emails or follow-ups, from this moment. Rupert is told right away. Only Rupert can start the campaign again, so tell him when you're ready."
      onStop={async (input) => {
        const result = await stopCampaignAction(input);
        if (result.ok) router.refresh();
        return result;
      }}
    />
  );
}
