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
