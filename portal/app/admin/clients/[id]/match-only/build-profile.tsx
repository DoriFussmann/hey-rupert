"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { buildMatchOnlyProfile } from "@/app/admin/match-only-actions";
import { saveTestWebsite } from "@/app/admin/test-pilot-actions";
import { askConfirm } from "@/components/confirm-dialog";
import { flowButton } from "@/components/flow/flow-layout";
import { buildBlocked, websiteNote } from "@/lib/match-only";

const primaryButton =
  "inline-flex min-h-[40px] items-center justify-center rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";

type Notice = { kind: "ok" | "error" | "warning"; text: string };

/** The website, and the one AI step: files and website in, company profile out. */
export function BuildProfile({
  clientId,
  website: savedWebsite,
  files,
  claudeReady,
  built,
  edited,
  newFiles,
}: {
  clientId: string;
  website: string;
  files: number;
  claudeReady: boolean;
  /** A profile exists: building again replaces it. */
  built: boolean;
  /** Rupert changed the profile by hand since it was built. */
  edited: boolean;
  /** Files added since the profile was built. */
  newFiles: string[];
}) {
  const router = useRouter();
  const [website, setWebsite] = useState(savedWebsite);
  const [pending, setPending] = useState<null | "website" | "build">(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const changed = website.trim() !== savedWebsite.trim();
  const blocked = buildBlocked({ claudeReady, files, website });

  async function saveWebsite() {
    const saved = await saveTestWebsite(clientId, website);
    if (!saved.ok) setNotices([{ kind: "error", text: saved.error }]);
    return saved.ok;
  }

  async function onSave() {
    setPending("website");
    setNotices([]);
    try {
      if (await saveWebsite()) router.refresh();
    } catch (err) {
      setNotices([{ kind: "error", text: err instanceof Error ? err.message : "Unable to save the website." }]);
    } finally {
      setPending(null);
    }
  }

  async function onBuild() {
    if (
      built &&
      !(await askConfirm(
        edited
          ? "Build the profile again? It replaces this one, including your edits. The current one is kept in the version history."
          : "Build the profile again? It replaces this one, which is kept in the version history.",
      ))
    ) {
      return;
    }
    setPending("build");
    setNotices([]);
    try {
      if (changed && !(await saveWebsite())) return;
      const result = await buildMatchOnlyProfile(clientId);
      if (!result.ok) {
        setNotices([{ kind: "error", text: result.error }]);
        return;
      }
      const { from } = result;
      const sources = [...from.read, ...(from.website && from.websiteRead === "read" ? [from.website] : [])];
      const site = websiteNote(from.website, from.websiteRead);
      setNotices([
        { kind: "ok", text: `Profile built from ${sources.join(", ")}. Check it before you match.` },
        ...(site ? [{ kind: "warning" as const, text: `${site}: the profile comes from the files only.` }] : []),
        ...from.skipped.map((text) => ({ kind: "warning" as const, text: `Not read: ${text}` })),
      ]);
      router.refresh();
    } catch (err) {
      setNotices([{ kind: "error", text: err instanceof Error ? err.message : "The profile could not be built." }]);
    } finally {
      setPending(null);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-end gap-sm">
        <label className="min-w-[240px] flex-1 text-label uppercase tracking-label text-muted">
          Company Website
          <input
            className="mt-xs w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm normal-case tracking-normal text-body outline-none focus:border-primary"
            value={website}
            placeholder="acme.com"
            inputMode="url"
            disabled={pending !== null}
            onChange={(event) => setWebsite(event.target.value)}
          />
        </label>
        <button type="button" className={flowButton} disabled={pending !== null || !changed} onClick={() => void onSave()}>
          {pending === "website" ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          className={built && newFiles.length === 0 ? flowButton : primaryButton}
          disabled={pending !== null || Boolean(blocked)}
          onClick={() => void onBuild()}
        >
          {pending === "build" ? "Building… (1 to 2 minutes)" : built ? "Build Again" : "Build Profile"}
        </button>
      </div>
      <p className={`mt-sm text-body-sm ${newFiles.length > 0 ? "text-warning" : "text-muted"}`}>
        {blocked ??
          (newFiles.length > 0
            ? `Added since the profile was built: ${newFiles.join(", ")}. Build again to use ${newFiles.length === 1 ? "it" : "them"}.`
            : "AI reads the files and the website and fills in the company profile the matching runs on.")}
      </p>
      {notices.map((notice) => (
        <p
          key={notice.text}
          role={notice.kind === "error" ? "alert" : "status"}
          className={`mt-sm text-body-sm ${notice.kind === "error" ? "text-error" : notice.kind === "warning" ? "text-warning" : "text-success"}`}
        >
          {notice.text}
        </p>
      ))}
    </div>
  );
}
