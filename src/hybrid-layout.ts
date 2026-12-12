import { HYBRID_HEADERS } from "./hybrid.js";
import { recordIdPattern, TABS } from "./store.js";

type Sheet = { sheetId: number; title: string };
type Tables = Record<string, string[][]>;
const widths: Record<string, number> = {
  id: 175,
  name: 260,
  aliases: 340,
  scope: 140,
  from: 175,
  relationship: 180,
  to: 175,
  fingerprint: 190,
  keywords: 440,
  model: 400,
  vector: 340,
};

function checkMetadata(sheets: readonly Sheet[]) {
  const ids = new Set<number>();
  const names = new Set<string>();
  for (const { sheetId, title } of sheets) {
    if (!Number.isInteger(sheetId) || sheetId < 0 || sheetId > 2147483647 || ids.has(sheetId))
      throw new Error("Missing, invalid or duplicate sheet ID.");
    const name = title.trim().toLowerCase();
    if (!name || names.has(name)) throw new Error("Missing or duplicate sheet title.");
    ids.add(sheetId);
    names.add(name);
  }
  return { ids, names };
}

/** Opt-in upgrade. Allocate new IDs without assuming a particular order or renaming any tab. */
export function initializeHybridTabs(sheets: readonly Sheet[]) {
  const { ids, names } = checkMetadata(sheets);
  for (const title of Object.values(TABS)) {
    if (!sheets.some((s) => s.title === title)) throw new Error("Missing memory tab " + title);
  }
  const requests: unknown[] = [];
  let sheetId = 0;
  for (const [title, columns] of Object.entries(HYBRID_HEADERS)) {
    if (names.has(title.toLowerCase())) throw new Error("Hybrid tab already exists: " + title);
    while (ids.has(sheetId)) sheetId++;
    const gridProperties = { frozenRowCount: 1, rowCount: 1000, columnCount: columns.length };
    requests.push({ addSheet: { properties: { sheetId, title, gridProperties } } });
    requests.push({
      updateCells: {
        start: { sheetId, rowIndex: 0, columnIndex: 0 },
        rows: [
          {
            values: columns.map((stringValue) => ({
              userEnteredValue: { stringValue },
              userEnteredFormat: {
                backgroundColor: { red: 0.06, green: 0.24, blue: 0.27 },
                textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } },
              },
            })),
          },
        ],
        fields: "userEnteredValue,userEnteredFormat",
      },
    });
    requests.push({
      repeatCell: {
        range: { sheetId, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: columns.length },
        cell: {
          userEnteredFormat: {
            verticalAlignment: "TOP",
            wrapStrategy: title === "Embeddings" || title === "Search Index" ? "CLIP" : "WRAP",
            numberFormat: { type: "TEXT" },
          },
        },
        fields: "userEnteredFormat",
      },
    });
    columns.forEach((key, startIndex) =>
      requests.push({
        updateDimensionProperties: {
          range: { sheetId, dimension: "COLUMNS", startIndex, endIndex: startIndex + 1 },
          properties: { pixelSize: widths[key] },
          fields: "pixelSize",
        },
      }),
    );
    sheetId++;
  }
  return { requests };
}

function indexRows(tables: Tables, title: "Search Index" | "Embeddings", live = false) {
  const grid = tables[title];
  const header = HYBRID_HEADERS[title];
  if (
    !Array.isArray(grid) ||
    !Array.isArray(grid[0]) ||
    grid[0].length !== header.length ||
    header.some((key, i) => grid[0][i] !== key)
  )
    throw new Error("Missing or altered index header in " + title);
  // Some connectors return padded ranges, others omit trailing empty cells.
  const rows = grid.slice();
  while (
    live &&
    rows.length > 1 &&
    Array.isArray(rows.at(-1)) &&
    rows.at(-1)!.every((v) => v === "")
  )
    rows.pop();
  const seen = new Set<string>();
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (
      !Array.isArray(row) ||
      row.length > header.length ||
      (!live && row.length !== header.length) ||
      row.some((value) => typeof value !== "string" || value.length > 50000) ||
      !row[0] ||
      !recordIdPattern.test(row[0]) ||
      seen.has(row[0])
    )
      throw new Error(`Invalid or duplicate index row in ${title} at row ${i + 1}.`);
    if (row.length < header.length) rows[i] = header.map((_, j) => row[j] ?? "");
    seen.add(row[0]);
  }
  return rows;
}

/** Supply compact, complete snapshots of both generated tabs, including their headers. */
export function indexRequests(
  sheets: readonly (Sheet & { rowCount: number })[],
  before: Tables,
  after: Tables,
) {
  checkMetadata(sheets);
  const requests: unknown[] = [];
  for (const title of ["Search Index", "Embeddings"] as const) {
    const sheet = sheets.find((s) => s.title === title);
    const prior = indexRows(before, title, true);
    const next = indexRows(after, title);
    if (!sheet || !Number.isInteger(sheet.rowCount) || sheet.rowCount < prior.length)
      throw new Error("Missing or stale metadata for " + title);
    const { sheetId, rowCount } = sheet;
    if (next.length > rowCount)
      requests.push({
        appendDimension: { sheetId, dimension: "ROWS", length: next.length - rowCount },
      });

    // Combine adjacent edits. Write literals only, even when a keyword starts with '='.
    const changed = (i: number) => next[i].some((cell, j) => cell !== prior[i]?.[j]);
    for (let i = 1; i < next.length;) {
      if (!changed(i)) {
        i++;
        continue;
      }
      const rowIndex = i;
      const rows = [];
      while (i < next.length && changed(i)) {
        rows.push({
          values: next[i++].map((stringValue) => ({ userEnteredValue: { stringValue } })),
        });
      }
      requests.push({
        updateCells: {
          start: { sheetId, rowIndex, columnIndex: 0 },
          rows,
          fields: "userEnteredValue",
        },
      });
    }
    if (prior.length > next.length)
      requests.push({
        repeatCell: {
          range: {
            sheetId,
            startRowIndex: next.length,
            endRowIndex: prior.length,
            startColumnIndex: 0,
            endColumnIndex: prior[0].length,
          },
          cell: {},
          fields: "userEnteredValue",
        },
      });
  }
  return { requests };
}
