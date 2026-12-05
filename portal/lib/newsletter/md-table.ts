// Markdown tables (GitHub style) in a newsletter draft: found, split out for
// the admin's preview, or taken out of the email body. Pure module, no
// dependencies: cells are plain text, never HTML.

export type TableAlign = "left" | "right" | "center" | null;
export type MdTable = { header: string[]; align: TableAlign[]; rows: string[][] };
export type MdSegment = { kind: "text"; text: string } | { kind: "table"; table: MdTable };

const DELIMITER_CELL = /^\s*:?-{3,}:?\s*$/;

/** The cells of one table line: split on "|" not escaped with "\", outer pipes dropped. */
export function tableCells(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "\\" && line[i + 1] === "|") {
      cell += "|";
      i += 1;
    } else if (ch === "|") {
      cells.push(cell);
      cell = "";
    } else cell += ch;
  }
  cells.push(cell);
  const trimmed = line.trim();
  if (trimmed.startsWith("|")) cells.shift();
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) cells.pop();
  return cells.map((c) => c.trim());
}

function isDelimiter(line: string): boolean {
  if (!line.includes("-")) return false;
  const cells = tableCells(line);
  return cells.length > 0 && cells.every((c) => DELIMITER_CELL.test(c)) && (line.includes("|") || cells.length > 1);
}

function alignOf(cell: string): TableAlign {
  const c = cell.trim();
  if (c.startsWith(":") && c.endsWith(":")) return "center";
  if (c.endsWith(":")) return "right";
  if (c.startsWith(":")) return "left";
  return null;
}

/** The text split into plain markdown and tables, in order. Fenced code is never read as a table. */
export function splitTables(md: string): MdSegment[] {
  const lines = md.split("\n");
  const out: MdSegment[] = [];
  let text: string[] = [];
  let fence = false;
  const flush = () => {
    if (text.length) out.push({ kind: "text", text: text.join("\n") });
    text = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const next = lines[i + 1];
    if (!fence && line.includes("|") && next !== undefined && isDelimiter(next)) {
      const header = tableCells(line);
      const delimiter = tableCells(next);
      if (header.length === delimiter.length) {
        const rows: string[][] = [];
        let j = i + 2;
        for (; j < lines.length && lines[j].trim() !== "" && lines[j].includes("|"); j += 1) {
          const cells = tableCells(lines[j]);
          rows.push(Array.from({ length: header.length }, (_, k) => cells[k] ?? ""));
        }
        flush();
        out.push({ kind: "table", table: { header, align: delimiter.map(alignOf), rows } });
        i = j - 1;
        continue;
      }
    }
    text.push(line);
  }
  flush();
  return out;
}

/** The text with every table taken out, and how many were. */
export function stripTables(md: string): { text: string; removed: number } {
  const segments = splitTables(md);
  const removed = segments.filter((s) => s.kind === "table").length;
  if (removed === 0) return { text: md, removed: 0 };
  const text = segments
    .flatMap((s) => (s.kind === "text" ? [s.text] : []))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, removed };
}
