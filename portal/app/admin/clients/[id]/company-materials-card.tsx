import { AdminMaterialUpload } from "@/app/admin/clients/[id]/admin-material-upload";
import { MaterialFileActions } from "@/app/admin/clients/[id]/material-file-actions";
import { formatDate } from "@/lib/format";
import { fileExtension, formatBytes, type MaterialFile } from "@/lib/setup";

/**
 * What the founder shared, at the top of the client page: one line per file
 * with a download link (signed for an hour; reload the page for fresh links).
 * Rupert can add files here too (for example ones the founder emailed), and
 * replace or remove any file, e.g. an old deck superseded by a newer one.
 */
export function CompanyMaterialsCard({
  clientId,
  files,
  links,
  noDeck,
}: {
  clientId: string;
  files: MaterialFile[];
  /** Signed download link per file path. */
  links: Record<string, string>;
  /** The founder's reason for having no deck yet; empty otherwise. */
  noDeck: string;
}) {
  return (
    <section className="mb-lg rounded-card border border-border bg-surface" aria-labelledby="company-materials-title">
      <div className="flex flex-wrap items-baseline justify-between gap-sm border-b border-border px-lg py-md">
        <h2 id="company-materials-title" className="text-h4 text-heading">
          Company Materials
        </h2>
        <div className="flex flex-wrap items-center gap-md">
          <span className="text-body-sm text-muted">
            {files.length} file{files.length === 1 ? "" : "s"}
          </span>
          <AdminMaterialUpload clientId={clientId} />
        </div>
      </div>
      <MaterialFileList clientId={clientId} files={files} links={links} empty={noDeck ? `No deck yet: "${noDeck}"` : "Nothing shared yet."} />
    </section>
  );
}

/** One line per file: download, replace, remove. */
export function MaterialFileList({
  clientId,
  files,
  links,
  empty,
}: {
  clientId: string;
  files: MaterialFile[];
  links: Record<string, string>;
  empty: string;
}) {
  return (
    <>
      {files.length === 0 ? (
        <p className="px-lg py-md text-body-sm text-muted">
          {empty}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {files.map((file) => (
            <li key={file.path} className="flex flex-wrap items-center justify-between gap-sm px-lg py-sm">
              <span className="flex min-w-0 items-center gap-sm">
                <span className="shrink-0 rounded border border-border px-xs text-label uppercase tracking-label text-muted">
                  {fileExtension(file.name) || "file"}
                </span>
                <span className="truncate text-body-sm text-heading">{file.name}</span>
                {file.added_by === "admin" ? <span className="shrink-0 text-body-sm text-muted">Added by Rupert</span> : null}
              </span>
              <span className="flex items-center gap-md text-body-sm text-muted">
                <span>
                  {formatBytes(file.size)}
                  {file.uploaded_at ? ` · ${formatDate(file.uploaded_at)}` : ""}
                </span>
                {links[file.path] ? (
                  <a
                    href={links[file.path]}
                    className="text-primary no-underline hover:text-primary-hover"
                    aria-label={`Download ${file.name}`}
                  >
                    Download
                  </a>
                ) : (
                  <span>Link unavailable</span>
                )}
                <MaterialFileActions clientId={clientId} path={file.path} name={file.name} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
