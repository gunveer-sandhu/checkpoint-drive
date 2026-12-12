// Pure planner. The designated writer must verify the complete literal grids,
// run all requests in one Sheets batch, then compare both tabs to the plan.
import { COLUMNS, TABS, graphContext, inspect, normalize, readTables } from "./resolve.mjs";

export const ARCHIVE_TAB = "Session Archive";
const liveTab = TABS.session;
const width = COLUMNS.length;

function partitionHistory(tables, archive) {
  if (
    !Array.isArray(archive) ||
    !Array.isArray(archive[0]) ||
    archive[0].length !== width ||
    !COLUMNS.every((key, i) => archive[0][i] === key)
  )
    throw new Error("Missing or altered Session Archive header.");
  if (!Array.isArray(tables[liveTab]) || Object.hasOwn(tables, ARCHIVE_TAB))
    throw new Error("Supply the live Sessions and Session Archive grids separately.");
  const sessions = tables[liveTab];
  const combined = { ...tables, [liveTab]: sessions.concat(archive.slice(1)) };
  const rows = readTables(combined);
  const history = inspect(rows);
  if (history.records.size !== rows.length)
    throw new Error("Duplicate record ID in active or archived memory.");

  // An archive must never introduce a new scope or change the winning handoff,
  // including a tie resolved by the physical order of rows.
  const latest = new Map();
  const activeIds = new Set();
  for (const [id, date, scope] of sessions.slice(1)) {
    const key = normalize(scope);
    activeIds.add(id);
    latest.set(key, Math.max(latest.get(key) ?? -Infinity, Date.parse(date)));
  }
  const linked = new Set();
  if (tables.Entities || tables.Relationships) {
    graphContext(tables, rows, new Set(), "");
    for (const [from, , to] of (tables.Relationships ?? []).slice(1)) {
      linked.add(from);
      linked.add(to);
    }
  }
  for (const [id, date, scope] of archive.slice(1)) {
    if (!(Date.parse(date) < latest.get(normalize(scope))))
      throw new Error("Archived session " + id + " needs a newer active handoff in its scope.");
    if (linked.has(id))
      throw new Error(
        "Graph references archived session " + id + ". Restore it before continuing.",
      );
  }
  return { combined, linked, history, activeIds };
}

// Explicit history queries only. Do not write this merged view into the live cache.
export function mergeArchive(tables, archive = [COLUMNS]) {
  return partitionHistory(tables, archive).combined;
}

function checkedLayout(tables, sheets, archive) {
  const tabs = new Map();
  const names = new Set();
  const ids = new Set();
  for (const tab of sheets) {
    const { sheetId, title } = tab;
    if (
      !Number.isInteger(sheetId) ||
      sheetId < 0 ||
      sheetId > 2147483647 ||
      ids.has(sheetId) ||
      typeof title !== "string" ||
      !title.trim() ||
      names.has(normalize(title)) ||
      (normalize(title) === normalize(ARCHIVE_TAB) && title !== ARCHIVE_TAB)
    )
      throw new Error("Invalid or duplicate archive tab metadata.");
    ids.add(sheetId);
    names.add(normalize(title));
    tabs.set(title, tab);
  }
  if (tabs.has(ARCHIVE_TAB) !== (archive !== undefined))
    throw new Error("Session Archive metadata and verified snapshot must agree.");
  for (const title of ["Entities", "Relationships"]) {
    if (tabs.has(title) !== Object.hasOwn(tables, title))
      throw new Error("Missing graph snapshot or metadata for " + title + ".");
  }
  for (const title of [...Object.values(TABS), ...(archive ? [ARCHIVE_TAB] : [])]) {
    const tab = tabs.get(title);
    const grid = title === ARCHIVE_TAB ? archive : tables[title];
    if (
      !Array.isArray(grid) ||
      !Number.isInteger(tab?.rowCount) ||
      tab.rowCount < grid.length ||
      !Number.isInteger(tab.columnCount) ||
      tab.columnCount < width
    )
      throw new Error("Missing or stale metadata for " + title + ".");
  }
  let freeId = 0;
  while (ids.has(freeId)) freeId++;
  return { source: tabs.get(liveTab), target: tabs.get(ARCHIVE_TAB), freeId };
}

function rectangle(sheetId, startRowIndex, length) {
  return {
    sheetId,
    startRowIndex,
    endRowIndex: startRowIndex + length,
    startColumnIndex: 0,
    endColumnIndex: width,
  };
}

export function planArchive({ tables, sheets, archive, keepPerScope = 1 }) {
  if (!Number.isSafeInteger(keepPerScope) || keepPerScope < 1)
    throw new Error("Keep at least one live session per scope.");
  const { source, target, freeId } = checkedLayout(tables, sheets, archive);
  const archived = archive ? archive.slice() : [[...COLUMNS]];
  const { linked, history, activeIds } = partitionHistory(tables, archived);
  const counts = new Map();
  const cutoff = new Map();
  // Retain all ties at the boundary and any additional graph-linked rows.
  for (const row of history.ordered) {
    if (!activeIds.has(row.id)) continue;
    const key = normalize(row.scope);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count === keepPerScope) cutoff.set(key, Date.parse(row.created_at));
  }
  const rows = tables[liveTab];
  const active = [rows[0]];
  const blocks = [];
  for (let i = 1; i < rows.length; i++) {
    const [id, date, scope] = rows[i];
    if (linked.has(id) || !(Date.parse(date) < cutoff.get(normalize(scope)))) {
      active.push(rows[i]);
      continue;
    }
    const previous = blocks.at(-1);
    if (previous && previous.start + previous.length === i) previous.length++;
    else blocks.push({ start: i, destination: archived.length, length: 1 });
    archived.push(rows[i]);
  }
  const moved = rows.length - active.length;
  const remaining = active.length - 1;
  const requests = [];
  const archiveSheetId = target?.sheetId ?? (moved ? freeId : undefined);
  if (moved && !target) {
    requests.push({
      addSheet: {
        properties: {
          title: ARCHIVE_TAB,
          sheetId: archiveSheetId,
          gridProperties: { rowCount: archived.length, columnCount: width, frozenRowCount: 1 },
        },
      },
    });
    requests.push({
      copyPaste: {
        source: rectangle(source.sheetId, 0, 1),
        destination: rectangle(archiveSheetId, 0, 1),
        pasteType: "PASTE_VALUES",
      },
    });
  } else if (moved && archived.length > target.rowCount) {
    requests.push({
      appendDimension: {
        sheetId: archiveSheetId,
        dimension: "ROWS",
        length: archived.length - target.rowCount,
      },
    });
  }
  // Copy all blocks before deleting any source rows. Delete from the bottom so
  // every range refers to its original coordinates, even after a manual sort.
  for (const { start, destination, length } of blocks)
    requests.push({
      copyPaste: {
        source: rectangle(source.sheetId, start, length),
        destination: rectangle(archiveSheetId, destination, length),
        pasteType: "PASTE_VALUES",
      },
    });
  for (const { start, length } of blocks.reverse())
    requests.push({
      deleteDimension: {
        range: {
          sheetId: source.sheetId,
          dimension: "ROWS",
          startIndex: start,
          endIndex: start + length,
        },
      },
    });
  return { requests, moved, remaining, archiveSheetId, active, archived };
}
