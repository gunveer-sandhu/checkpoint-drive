// Generated from src/skill.ts by npm run build:skill. No network, file access or external imports.

// src/store.ts
var TABS = {
  decision: "Decisions",
  fact: "Facts",
  constraint: "Constraints",
  task: "Tasks",
  lesson: "Lessons",
  session: "Sessions",
  source: "Sources"
};
var statuses = {
  decision: ["accepted", "proposed", "retired"],
  constraint: ["active", "proposed", "retired"],
  fact: ["confirmed", "unverified", "retired"],
  lesson: ["observed", "retired"],
  task: ["planned", "in_progress", "blocked", "done", "cancelled", "retired"],
  source: ["active", "retired"],
  session: ["checkpoint"]
};
var recordIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
var COLUMNS = [
  "id",
  "created_at",
  "scope",
  "status",
  "text",
  "source",
  "supersedes",
  "next_action",
  "open_questions"
];

// src/history.ts
function validUTC(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?Z$/.test(value))
    return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value.slice(0, 10);
}
function normalize(value) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}
function sameContent(left, right) {
  return left.kind === right.kind && COLUMNS.every((k) => k === "created_at" || left[k] === right[k]);
}
function validateRow(row) {
  if (!Object.hasOwn(TABS, row.kind) || typeof row.id !== "string" || !recordIdPattern.test(row.id) || !validUTC(row.created_at)) {
    throw new Error("Invalid kind, record ID or timestamp. Inspect the project spreadsheet.");
  }
  const limits = { scope: 100, text: 2e3, source: 800, next_action: 600, open_questions: 800 };
  for (const [field, limit] of Object.entries(limits)) {
    const value = row[field];
    if (typeof value !== "string" || value.length > limit || value !== value.trim()) {
      throw new Error(`Invalid ${field} on record ${row.id}. Inspect the spreadsheet.`);
    }
  }
  if (!statuses[row.kind].includes(row.status)) {
    throw new Error(`Invalid status for ${row.kind}. Choose ${statuses[row.kind].join(", ")}.`);
  }
  if (!row.scope || !row.text || !row.source || row.kind === "session" && !row.next_action)
    throw new Error(`Missing required fields on record ${row.id}.`);
  if (row.status === "retired" && !row.supersedes)
    throw new Error("Use supersede to retire an existing record.");
  if (row.kind !== "session" && row.open_questions)
    throw new Error("Only checkpoints can contain open_questions.");
  if (row.kind !== "task" && row.kind !== "session" && row.next_action)
    throw new Error("Only tasks or checkpoints can contain next_action.");
}
function inspect(rows) {
  const records = /* @__PURE__ */ new Map();
  for (const row of rows) {
    validateRow(row);
    const other = records.get(row.id);
    if (other && !sameContent(other, row))
      throw new Error(`Conflicting records share ID ${row.id}. Resolve in the sheet.`);
    if (!other) records.set(row.id, row);
  }
  const children = /* @__PURE__ */ new Map();
  for (const row of records.values()) {
    if (!row.supersedes) continue;
    const prior = records.get(row.supersedes);
    if (!prior || prior.kind !== row.kind || prior.scope !== row.scope || prior.status === "retired" || row.kind === "session")
      throw new Error(`Invalid replacement link from ${row.id}. Verify the target, kind and scope.`);
    if (["proposed", "unverified"].includes(row.status) && !["proposed", "unverified"].includes(prior.status))
      throw new Error(
        "An unconfirmed idea cannot replace an established record. Save a separate proposal."
      );
    const ids = children.get(prior.id) ?? [];
    ids.push(row.id);
    children.set(prior.id, ids);
  }
  const root = /* @__PURE__ */ new Map();
  const heads = /* @__PURE__ */ new Map();
  const ordered = [...records.values()].reverse().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const latest = /* @__PURE__ */ new Map();
  for (const row of ordered) {
    if (row.kind === "session") {
      const key = normalize(row.scope);
      if (!latest.has(key)) latest.set(key, row);
      continue;
    }
    let cur = row;
    const route = /* @__PURE__ */ new Set();
    while (cur.supersedes && !root.has(cur.id)) {
      if (route.has(cur.id)) throw new Error(`Replacement cycle at ${cur.id}. Inspect the sheet.`);
      route.add(cur.id);
      cur = records.get(cur.supersedes);
    }
    const ancestor = root.get(cur.id) ?? cur.id;
    for (const id of route) root.set(id, ancestor);
    if (children.has(row.id) || row.status === "retired") continue;
    const group = heads.get(ancestor) ?? [];
    group.push(row);
    heads.set(ancestor, group);
  }
  const conflicts = [...heads.values()].filter((group) => group.length > 1);
  const disputed = new Set(conflicts.flat().map((row) => row.id));
  const visible = new Set(
    [...heads.values()].flat().concat([...latest.values()]).map((r) => r.id)
  );
  return { records, children, ordered, conflicts, disputed, visible };
}

// src/brief.ts
function inScope(r, scope) {
  return !scope || normalize(r.scope) === "project" || normalize(scope) === normalize(r.scope);
}
function searchable(r) {
  return normalize(
    [r.id, r.kind, r.scope, r.text, r.source, r.status, r.next_action, r.open_questions].join(" ")
  );
}
function paginate(all, { offset = 0, limit = 20 }) {
  const page = [];
  let length = 0;
  for (const item of all.slice(offset, offset + limit)) {
    length += JSON.stringify(item).length;
    if (length > 12e3 && page.length) break;
    page.push(item);
  }
  const next = offset + page.length;
  return { page, total: all.length, next_offset: next < all.length ? next : null };
}
function search(h, args) {
  const terms = args.query ? normalize(args.query).split(" ") : [];
  const hits = h.ordered.filter((row) => {
    if (!args.include_history && !h.visible.has(row.id)) return false;
    if (args.id && row.id !== args.id || args.kind && row.kind !== args.kind || !inScope(row, args.scope))
      return false;
    const text = searchable(row);
    return terms.every((t) => text.includes(t));
  }).map((row) => ({
    ...row,
    current: h.visible.has(row.id) && !h.disputed.has(row.id),
    conflict: h.disputed.has(row.id),
    replaced_by: h.children.get(row.id) ?? []
  }));
  const { page, ...cursor } = paginate(hits, args);
  return { records: page, ...cursor };
}
function compact(row) {
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== ""));
}
function briefing(h, args) {
  const scoped = h.ordered.filter((r) => h.visible.has(r.id) && inScope(r, args.scope));
  const checkpoints = scoped.filter((r) => r.kind === "session");
  const checkpoint = args.scope && checkpoints.find((r) => normalize(r.scope) === normalize(args.scope)) || checkpoints[0];
  const terms = new Set(
    normalize(args.task ?? checkpoint?.next_action ?? "").match(/[\p{L}\p{N}]+/gu) ?? []
  );
  const sections = ["apply", "open_tasks", "pending", "context"];
  const groups = {
    apply: [],
    open_tasks: [],
    pending: [],
    context: []
  };
  const candidates = scoped.flatMap((r) => {
    if (r.kind === "session" || h.disputed.has(r.id) || ["done", "cancelled"].includes(r.status))
      return [];
    const section = ["proposed", "unverified"].includes(r.status) ? 2 : ["decision", "constraint"].includes(r.kind) ? 0 : r.kind === "task" ? 1 : 3;
    const haystack = searchable(r);
    const score = [...terms].reduce((sum, t) => sum + Number(haystack.includes(t)), 0);
    return [{ section, score, row: compact(r) }];
  });
  candidates.sort((a, b) => a.section - b.section || b.score - a.score);
  const { page, ...cursor } = paginate(candidates, args);
  for (const { section, row } of page) groups[sections[section]].push(row);
  const conflicts = h.conflicts.filter((group) => inScope(group[0], args.scope)).map((group) => group.map((r) => r.id));
  return {
    checkpoint: checkpoint ? compact(checkpoint) : null,
    ...groups,
    conflicts,
    ...cursor,
    ...conflicts.length ? { warning: "Conflicting replacements withheld. Recall these IDs before relying on them." } : {}
  };
}

// src/tables.ts
function readTables(tables) {
  const rows = [];
  for (const [kind, title] of Object.entries(TABS)) {
    const [header, ...values] = tables[title] ?? [];
    if (!Array.isArray(header) || header.length !== COLUMNS.length || COLUMNS.some((key, i) => key !== header[i]))
      throw new Error(`Missing or altered ${title} tab or header. Restore the original schema.`);
    for (const [index, cells] of values.entries()) {
      if (!Array.isArray(cells) || cells.some((v) => typeof v !== "string") || !cells[0]?.trim() || cells.length > COLUMNS.length)
        throw new Error(`Invalid memory row in ${title} at row ${index + 2}.`);
      const row = { kind };
      COLUMNS.forEach((key, i) => {
        row[key] = cells[i] ?? "";
      });
      rows.push(row);
    }
  }
  return rows;
}

// src/layout.ts
var tabs = Object.entries(TABS);
var widths = {
  id: 175,
  created_at: 215,
  scope: 140,
  status: 110,
  text: 430,
  source: 295,
  supersedes: 175,
  next_action: 320,
  open_questions: 280
};
function initializeTabs(firstId) {
  const requests = [];
  for (const [i, [, title]] of tabs.entries()) {
    const sheetId = i === 0 ? firstId : i === firstId ? 0 : i;
    const properties = {
      sheetId,
      title,
      gridProperties: { frozenRowCount: 1, rowCount: 1e3, columnCount: 26 }
    };
    requests.push(
      i === 0 ? {
        updateSheetProperties: { properties, fields: "title,gridProperties.frozenRowCount" }
      } : { addSheet: { properties } }
    );
    requests.push({
      updateCells: {
        start: { sheetId, rowIndex: 0, columnIndex: 0 },
        rows: [
          {
            values: COLUMNS.map((stringValue) => ({
              userEnteredValue: { stringValue },
              userEnteredFormat: {
                backgroundColor: { red: 0.06, green: 0.24, blue: 0.27 },
                textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } }
              }
            }))
          }
        ],
        fields: "userEnteredValue,userEnteredFormat"
      }
    });
    requests.push({
      repeatCell: {
        range: { sheetId, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: COLUMNS.length },
        cell: {
          userEnteredFormat: {
            verticalAlignment: "TOP",
            wrapStrategy: "WRAP",
            numberFormat: { type: "TEXT" }
          }
        },
        fields: "userEnteredFormat"
      }
    });
    COLUMNS.forEach(
      (key, startIndex) => requests.push({
        updateDimensionProperties: {
          range: { sheetId, dimension: "COLUMNS", startIndex, endIndex: startIndex + 1 },
          properties: { pixelSize: widths[key] },
          fields: "pixelSize"
        }
      })
    );
  }
  return { requests };
}

// src/skill.ts
function resolveMemory(tabs2, options = {}) {
  return briefing(inspect(readTables(tabs2)), { project: "", ...options });
}
function recallMemory(tabs2, options = {}) {
  return search(inspect(readTables(tabs2)), { project: "", ...options });
}
export {
  initializeTabs,
  recallMemory,
  resolveMemory
};
