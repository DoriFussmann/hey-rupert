"use client";

import { useState } from "react";
import { resetNewsletterSetting, saveNewsletterSettings } from "@/app/admin/newsletter-actions";
import { cardClass, fieldClass, labelClass, primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { askConfirm } from "@/components/confirm-dialog";
import { SETTING_LIMITS, SETTINGS_WITHOUT_DEFAULT, type NewsletterSettings, type SettingKey } from "@/lib/newsletter/core";

type FieldProps = {
  name: SettingKey;
  label: string;
  hint: React.ReactNode;
  value: string;
  saved: boolean;
  rows?: number;
};

function SettingField({ name, label, hint, value, saved, rows }: FieldProps) {
  const [text, setText] = useState(value);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const dirty = text.trim() !== value.trim();

  async function onSave() {
    setPending(true);
    setMessage(null);
    try {
      const result = await saveNewsletterSettings({ [name]: text });
      setMessage(result.ok ? { kind: "ok", text: "Saved." } : { kind: "error", text: result.error });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Unable to save." });
    } finally {
      setPending(false);
    }
  }

  const noDefault = SETTINGS_WITHOUT_DEFAULT.includes(name);

  async function onReset() {
    const question = noDefault ? `Clear the ${label.toLowerCase()}? Sending is blocked until it is set again.` : `Remove your saved ${label.toLowerCase()} and go back to the default?`;
    if (!(await askConfirm(question, { confirmLabel: noDefault ? "Clear" : "Reset" }))) return;
    setPending(true);
    setMessage(null);
    try {
      const result = await resetNewsletterSetting(name);
      if (!result.ok) setMessage({ kind: "error", text: result.error });
      else setMessage({ kind: "ok", text: noDefault ? "Cleared." : "Back to the default." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Unable to reset." });
    } finally {
      setPending(false);
    }
  }

  // After a reset or a save the server sends the new value; show it.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(value);
  }

  return (
    <div className="border-b border-border px-lg py-lg last:border-b-0">
      <label className={labelClass}>
        {label}
        {rows ? (
          <textarea
            className={`${fieldClass} resize-y`}
            rows={rows}
            value={text}
            maxLength={SETTING_LIMITS[name]}
            onChange={(event) => setText(event.target.value)}
          />
        ) : (
          <input className={fieldClass} value={text} maxLength={SETTING_LIMITS[name]} onChange={(event) => setText(event.target.value)} />
        )}
      </label>
      <p className="mt-xs text-body-sm text-muted">{hint}</p>
      <div className="mt-sm flex flex-wrap items-center gap-sm">
        <button type="button" className={primaryButton} onClick={onSave} disabled={pending || !dirty || !text.trim()}>
          {pending ? "Saving…" : "Save"}
        </button>
        {saved ? (
          <button type="button" className={smallButton} onClick={onReset} disabled={pending}>
            {noDefault ? "Clear" : "Reset to Default"}
          </button>
        ) : (
          <span className={`text-body-sm ${noDefault ? "text-warning" : "text-muted"}`}>{noDefault ? "Not set yet." : "Using the default."}</span>
        )}
        {message ? (
          <p role={message.kind === "error" ? "alert" : "status"} className={`text-body-sm ${message.kind === "error" ? "text-error" : "text-success"}`}>
            {message.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function SettingsSection({ settings, saved }: { settings: NewsletterSettings; saved: Record<SettingKey, boolean> }) {
  return (
    <div className={cardClass}>
      <div className="border-b border-border px-lg py-lg">
        <h2 className="text-h4">Settings</h2>
        <p className="mt-xs text-body-sm text-muted">These apply to every issue until you change them.</p>
      </div>
      <SettingField
        name="audience"
        label="Default Audience"
        hint="Who the newsletter is for. A new idea starts with this audience, and you can change it on the idea."
        value={settings.audience}
        saved={saved.audience}
      />
      <SettingField
        name="voice"
        label="Voice"
        hint="How the newsletter sounds. Write it as instructions to whoever drafts an issue."
        value={settings.voice}
        saved={saved.voice}
        rows={18}
      />
      <SettingField
        name="ending"
        label="Standard Ending"
        hint={
          <>
            Added to the end of every issue. You can use <code className="font-mono">{"{{article_url}}"}</code>,{" "}
            <code className="font-mono">{"{{subscribe_url}}"}</code> and <code className="font-mono">{"{{feedback_url}}"}</code>; they are filled
            in when the issue is sent.
          </>
        }
        value={settings.ending}
        saved={saved.ending}
        rows={8}
      />
      <SettingField
        name="from_name"
        label="From Name"
        hint="The name each issue is sent from, shown in the inbox, in the footer and in the confirmation email for new subscribers."
        value={settings.from_name}
        saved={saved.from_name}
      />
      <SettingField
        name="postal_address"
        label="Postal Address"
        hint="Shown in the footer of every issue. A postal address in the footer is required for bulk email, so sending is blocked until it is set. One or two lines."
        value={settings.postal_address}
        saved={saved.postal_address}
        rows={2}
      />
    </div>
  );
}
