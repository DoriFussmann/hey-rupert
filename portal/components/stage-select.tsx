"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CLIENT_REPLY_STATUSES, type ClientReplyStatus } from "@/lib/outreach/live";
import { setReplyStatusAction } from "@/app/portal/live-campaign/actions";

// A fund's stage on the Campaign Summary: the same value as "Where It Stands" in the Investor Inbox,
// written to the fund's latest reply.

export function StageSelect({ replyId, fund, status, readOnly }: { replyId: string; fund: string; status: ClientReplyStatus; readOnly?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(status);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const tint = value === "new" ? "bg-[#FBF3E2]" : value === "closed" ? "bg-background" : "bg-primary-tint";
  return (
    <div>
      <label htmlFor={`stage-${replyId}`} className="sr-only">
        Stage for {fund}
      </label>
      <select
        id={`stage-${replyId}`}
        value={value}
        disabled={readOnly || pending}
        onChange={(e) => {
          const next = e.target.value as ClientReplyStatus;
          const before = value;
          setValue(next);
          setError(null);
          start(async () => {
            const saved = await setReplyStatusAction(replyId, next).catch(() => ({ ok: false as const, error: "That didn't save. Try again." }));
            if (!saved.ok) {
              setValue(before);
              setError(saved.error);
            } else router.refresh();
          });
        }}
        className={`min-h-[40px] rounded-md border border-border px-sm text-body-sm text-heading ${tint} disabled:opacity-70`}
      >
        {CLIENT_REPLY_STATUSES.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      {error ? (
        <p role="alert" className="mt-xs text-[12px] text-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
