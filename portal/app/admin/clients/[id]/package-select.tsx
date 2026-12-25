"use client";

import { useState } from "react";
import { updateClientPackage } from "@/app/admin/actions";
import { Select } from "@/components/select";
import { setAdminFlash, useAdminFlash } from "@/lib/admin-flash";
import { PACKAGE_LABELS, PACKAGE_MONTHLY_FEE, PACKAGE_OPTIONS, isClientPackage, type ClientPackage } from "@/lib/package";

/** The client's package, and changing it. A Service Order already sent is not touched. */
export function ClientPackageSelect({ clientId, current }: { clientId: string; current: ClientPackage }) {
  const [value, setValue] = useState<ClientPackage>(current);
  const [pending, setPending] = useState(false);
  const flash = useAdminFlash("package");

  async function onChange(event: React.ChangeEvent<HTMLSelectElement>) {
    const next = event.target.value;
    if (!isClientPackage(next) || next === value) return;

    const previous = value;
    setValue(next);
    setPending(true);
    setAdminFlash("package", null);

    try {
      const result = await updateClientPackage(clientId, next);
      if (!result.ok) {
        setValue(previous);
        setAdminFlash("package", { kind: "error", text: result.error });
        return;
      }
      setAdminFlash("package", {
        kind: "ok",
        text: "Package updated. To change the fee in a Service Order already sent, archive it and send a new one.",
      });
    } catch (err) {
      setValue(previous);
      setAdminFlash("package", { kind: "error", text: err instanceof Error ? err.message : "Unable to update the package." });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="min-w-[12rem] max-w-[16rem]">
      <label className="block text-label uppercase tracking-label text-muted">
        Package
        <Select value={value} onChange={onChange} disabled={pending}>
          {PACKAGE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {PACKAGE_LABELS[option.value]} · {PACKAGE_MONTHLY_FEE[option.value].label} a month
            </option>
          ))}
        </Select>
      </label>
      {flash ? (
        <p role={flash.kind === "error" ? "alert" : "status"} className={`mt-sm text-body-sm ${flash.kind === "error" ? "text-error" : "text-success"}`}>
          {flash.text}
        </p>
      ) : null}
    </div>
  );
}
