import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import type { ClaudeContentBlock } from "@/lib/anthropic";
import { IMAGE_TYPES, fileKind, fileSkipReason } from "@/lib/material-readability";
import { extractOfficeText } from "@/lib/office-text";
import {
  MATERIALS_BUCKET,
  fileExtension,
  type MaterialFile,
} from "@/lib/setup";

// Turns company materials into content Claude can read: PDFs and images as
// they are, Office files and text as plain text. Used by the intake (files
// shared in the chat), the materials analysis and the test pilot.

type ServiceClient = ReturnType<typeof createServiceClient>;

export type PreparedFiles = {
  blocks: ClaudeContentBlock[];
  read: string[];
  skipped: string[];
};

export async function prepareFiles(
  supabase: ServiceClient,
  files: MaterialFile[],
): Promise<PreparedFiles> {
  const prepared: PreparedFiles = { blocks: [], read: [], skipped: [] };
  let binaryBytes = 0;

  for (const file of files) {
    const reason = fileSkipReason(file, binaryBytes);
    if (reason) {
      prepared.skipped.push(reason);
      continue;
    }
    const extension = fileExtension(file.name);
    const isPdf = extension === "pdf";
    const imageType = IMAGE_TYPES[extension];
    const isOffice = fileKind(file.name) === "office";

    const { data, error } = await supabase.storage.from(MATERIALS_BUCKET).download(file.path);
    if (error || !data) {
      prepared.skipped.push(`${file.name}: could not be downloaded (${error?.message ?? "unknown error"}).`);
      continue;
    }
    const buffer = Buffer.from(await data.arrayBuffer());

    if (isPdf) {
      binaryBytes += buffer.length;
      prepared.blocks.push({
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: buffer.toString("base64") },
        title: file.name,
      });
      prepared.read.push(file.name);
    } else if (imageType) {
      binaryBytes += buffer.length;
      prepared.blocks.push({ type: "text", text: `Image file: ${file.name}` });
      prepared.blocks.push({
        type: "image",
        source: { type: "base64", media_type: imageType, data: buffer.toString("base64") },
      });
      prepared.read.push(file.name);
    } else {
      let content = "";
      try {
        content = isOffice
          ? extractOfficeText(buffer, extension)
          : buffer.toString("utf8").slice(0, 120_000);
      } catch (err) {
        prepared.skipped.push(
          `${file.name}: could not be read (${err instanceof Error ? err.message : "unknown error"}).`,
        );
        continue;
      }
      if (!content.trim()) {
        prepared.skipped.push(`${file.name}: no readable text.`);
        continue;
      }
      prepared.blocks.push({
        type: "document",
        source: { type: "text", media_type: "text/plain", data: content },
        title: file.name,
      });
      prepared.read.push(isOffice ? `${file.name} (text only)` : file.name);
    }
  }
  return prepared;
}
