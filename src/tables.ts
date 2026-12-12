import { COLUMNS, TABS, type Row, type Kind } from "./store.js";

export function readTables(tables: Record<string, string[][]>): Row[] {
  const rows: Row[] = [];
  for (const [kind, title] of Object.entries(TABS)) {
    const [header, ...values] = tables[title] ?? [];
    if (
      !Array.isArray(header) ||
      header.length !== COLUMNS.length ||
      COLUMNS.some((key, i) => key !== header[i])
    )
      throw new Error(`Missing or altered ${title} tab or header. Restore the original schema.`);
    for (const [index, cells] of values.entries()) {
      if (
        !Array.isArray(cells) ||
        cells.some((v) => typeof v !== "string") ||
        !cells[0]?.trim() ||
        cells.length > COLUMNS.length
      )
        throw new Error(`Invalid memory row in ${title} at row ${index + 2}.`);
      const row = { kind: kind as Kind } as Row;
      COLUMNS.forEach((key, i) => {
        row[key] = cells[i] ?? "";
      });
      rows.push(row);
    }
  }
  return rows;
}

// Use only on a fully assembled, verified set of bounded ranges. The normal
// readTables contract rejects blank rows on a supposedly compact snapshot.
export function trimGridPadding(tables: Record<string, string[][]>) {
  const trimmed: Record<string, string[][]> = {};
  for (const title of Object.values(TABS)) {
    if (!Array.isArray(tables[title])) throw new Error("Missing memory tab " + title);
    const rows = tables[title].map((cells) => {
      if (!Array.isArray(cells)) throw new Error("Invalid cell row in " + title);
      let end = cells.length;
      while (end && cells[end - 1] === "") end--;
      return cells.slice(0, end);
    });
    while (rows.length && rows.at(-1)!.length === 0) rows.pop();
    trimmed[title] = rows;
  }
  readTables(trimmed);
  return trimmed;
}
