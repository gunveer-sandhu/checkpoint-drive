import { COLUMNS, TABS, recordIdPattern, statuses, type Row } from "./store.js";

// Stored timestamps are UTC. Check the calendar date before using it for ordering.
function validUTC(value: string) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?Z$/.test(value)
  )
    return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value.slice(0, 10);
}

export function normalize(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

export function sameContent(left: Row, right: Row) {
  return left.kind === right.kind && COLUMNS.every((k) => k === "created_at" || left[k] === right[k]);
}

function validateRow(row: Row) {
  if (
    !Object.hasOwn(TABS, row.kind) ||
    typeof row.id !== "string" ||
    !recordIdPattern.test(row.id) ||
    !validUTC(row.created_at)
  ) {
    throw new Error("Invalid kind, record ID or timestamp. Inspect the project spreadsheet.");
  }
  const limits = { scope: 100, text: 2000, source: 800, next_action: 600, open_questions: 800 };
  for (const [field, limit] of Object.entries(limits)) {
    const value = row[field as keyof typeof limits];
    if (typeof value !== "string" || value.length > limit || value !== value.trim()) {
      throw new Error(`Invalid ${field} on record ${row.id}. Inspect the spreadsheet.`);
    }
  }
  if (!statuses[row.kind].includes(row.status)) {
    throw new Error(`Invalid status for ${row.kind}. Choose ${statuses[row.kind].join(", ")}.`);
  }
  if (!row.scope || !row.text || !row.source || (row.kind === "session" && !row.next_action))
    throw new Error(`Missing required fields on record ${row.id}.`);
  if (row.status === "retired" && !row.supersedes)
    throw new Error("Use supersede to retire an existing record.");
  if (row.kind !== "session" && row.open_questions)
    throw new Error("Only checkpoints can contain open_questions.");
  if (row.kind !== "task" && row.kind !== "session" && row.next_action)
    throw new Error("Only tasks or checkpoints can contain next_action.");
}

/** Validate history even for direct spreadsheet edits. Row position never implies identity. */
export function inspect(rows: Row[]) {
  const records = new Map<string, Row>();
  for (const row of rows) {
    validateRow(row);
    const other = records.get(row.id);
    if (other && !sameContent(other, row))
      throw new Error(`Conflicting records share ID ${row.id}. Resolve in the sheet.`);
    if (!other) records.set(row.id, row);
  }

  const children = new Map<string, string[]>();
  for (const row of records.values()) {
    if (!row.supersedes) continue;
    const prior = records.get(row.supersedes);
    if (
      !prior ||
      prior.kind !== row.kind ||
      prior.scope !== row.scope ||
      prior.status === "retired" ||
      row.kind === "session"
    )
      throw new Error(`Invalid replacement link from ${row.id}. Verify the target, kind and scope.`);
    if (
      ["proposed", "unverified"].includes(row.status) &&
      !["proposed", "unverified"].includes(prior.status)
    )
      throw new Error(
        "An unconfirmed idea cannot replace an established record. Save a separate proposal.",
      );
    const ids = children.get(prior.id) ?? [];
    ids.push(row.id);
    children.set(prior.id, ids);
  }

  // Memoize lineage so a long chain of replacements remains linear, even if sorted by ID.
  const root = new Map<string, string>();
  const heads = new Map<string, Row[]>();
  const ordered = [...records.values()]
    .reverse()
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const latest = new Map<string, Row>();
  for (const row of ordered) {
    if (row.kind === "session") {
      const key = normalize(row.scope);
      if (!latest.has(key)) latest.set(key, row);
      continue;
    }
    let cur = row;
    const route = new Set<string>();
    while (cur.supersedes && !root.has(cur.id)) {
      if (route.has(cur.id)) throw new Error(`Replacement cycle at ${cur.id}. Inspect the sheet.`);
      route.add(cur.id);
      cur = records.get(cur.supersedes)!;
    }
    const ancestor = root.get(cur.id) ?? cur.id;
    for (const id of route) root.set(id, ancestor);
    if (children.has(row.id) || row.status === "retired") continue;
    const group = heads.get(ancestor) ?? [];
    group.push(row);
    heads.set(ancestor, group);
  }
  // Two writers can replace the same record at once. Never select a winner by timestamp.
  const conflicts = [...heads.values()].filter((group) => group.length > 1);
  const disputed = new Set(conflicts.flat().map((row) => row.id));
  const visible = new Set(
    [...heads.values()]
      .flat()
      .concat([...latest.values()])
      .map((r) => r.id),
  );
  return { records, children, ordered, conflicts, disputed, visible };
}
export type History = ReturnType<typeof inspect>;
