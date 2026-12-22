// Which company files the AI can read, from their name and size alone. Used
// when files are prepared for the AI (material-files-server.ts) and to say so
// before they are. Pure module.

import { fileExtension, formatBytes } from "./setup.ts";

export const PDF_IMAGE_BUDGET_BYTES = 20 * 1024 * 1024;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const OFFICE_TEXT_EXTENSIONS = ["docx", "pptx", "xlsx"] as const;
export const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const PLAIN_TEXT = new Set(["txt", "md", "csv"]);
const ASK_FOR_PDF: Record<string, string> = {
  key: "Keynote can't be read. Ask the client for a PDF export.",
  ppt: "Old PowerPoint format can't be read. Ask the client for a PDF.",
  doc: "Old Word format can't be read. Ask the client for a PDF or .docx.",
  xls: "Old Excel format can't be read. Ask the client for .xlsx or CSV.",
};

type NamedFile = { name: string; size: number };

export function fileKind(name: string): "pdf" | "image" | "office" | "text" | null {
  const extension = fileExtension(name);
  if (extension === "pdf") return "pdf";
  if (IMAGE_TYPES[extension]) return "image";
  if ((OFFICE_TEXT_EXTENSIONS as readonly string[]).includes(extension)) return "office";
  return PLAIN_TEXT.has(extension) ? "text" : null;
}

/** PDFs and images share one budget per request. */
export const countsToBudget = (name: string) => ["pdf", "image"].includes(fileKind(name) ?? "");

/** Why the AI can't read this file, or null. `used`: PDF and image bytes already taken by the files before it. */
export function fileSkipReason(file: NamedFile, used: number): string | null {
  const old = ASK_FOR_PDF[fileExtension(file.name)];
  if (old) return `${file.name}: ${old}`;
  const kind = fileKind(file.name);
  if (!kind) return `${file.name}: this file type can't be read.`;
  if (kind === "image" && file.size > IMAGE_MAX_BYTES) {
    return `${file.name}: images over ${formatBytes(IMAGE_MAX_BYTES)} can't be read.`;
  }
  if (countsToBudget(file.name) && used + file.size > PDF_IMAGE_BUDGET_BYTES) {
    return `${file.name}: skipped to stay within the ${formatBytes(PDF_IMAGE_BUDGET_BYTES)} the AI can read in one go.`;
  }
  return null;
}

/** The files the AI won't read, each with its reason, in the order it takes them. */
export function unreadableFiles(files: NamedFile[]): string[] {
  let used = 0;
  const out: string[] = [];
  for (const file of files) {
    const reason = fileSkipReason(file, used);
    if (reason) out.push(reason);
    else if (countsToBudget(file.name)) used += file.size;
  }
  return out;
}
