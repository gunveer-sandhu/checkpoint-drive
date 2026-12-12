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
function briefingSection(r) {
  if (r.status === "proposed" || r.status === "unverified") return 2;
  if (r.kind === "decision" || r.kind === "constraint") return 0;
  if (r.kind === "task") return 1;
  return 3;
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
    const section = briefingSection(r);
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
function trimGridPadding(tables) {
  const trimmed = {};
  for (const title of Object.values(TABS)) {
    if (!Array.isArray(tables[title])) throw new Error("Missing memory tab " + title);
    const rows = tables[title].map((cells) => {
      if (!Array.isArray(cells)) throw new Error("Invalid cell row in " + title);
      let end = cells.length;
      while (end && cells[end - 1] === "") end--;
      return cells.slice(0, end);
    });
    while (rows.length && rows.at(-1).length === 0) rows.pop();
    trimmed[title] = rows;
  }
  readTables(trimmed);
  return trimmed;
}

// src/selection.ts
var tabs = Object.entries(TABS);
var resumeIndexRanges = Object.freeze(
  tabs.flatMap(([, t]) => [`'${t}'!A1:J1`, `'${t}'!A2:D`, `'${t}'!G2:G`])
);
var FullReadRequired = class extends Error {
};
function indexRows(values) {
  if (values.length !== resumeIndexRanges.length)
    throw new Error("Incomplete memory index. Read all seven tabs.");
  const ids = /* @__PURE__ */ new Set();
  return tabs.flatMap(([kind, title], i) => {
    const [header, rows, links] = values.slice(i * 3, i * 3 + 3);
    if (header.length !== 1 || header[0].length !== COLUMNS.length || COLUMNS.some((key, j) => key !== header[0][j]))
      throw new Error(`Missing or altered ${title} tab or header.`);
    if (links.length > rows.length) throw new Error(`Orphaned replacement link in ${title}.`);
    return rows.map((cells, j) => {
      const link = links[j] ?? [];
      if (cells.length !== 4 || link.length > 1 || link.length && typeof link[0] !== "string")
        throw new Error(`Invalid memory index in ${title} at row ${j + 2}.`);
      const [id, created_at, scope, status] = cells;
      if (ids.has(id))
        throw new FullReadRequired("Duplicate record ID. Compare the complete rows.");
      ids.add(id);
      const row = {
        kind,
        id,
        created_at,
        scope,
        status,
        supersedes: link[0] ?? "",
        text: "?",
        source: "?",
        next_action: kind === "session" ? "?" : "",
        open_questions: ""
      };
      return { row, number: j + 2 };
    });
  });
}
function planResume(indexValues, options = {}) {
  const snapshot = JSON.stringify(indexValues);
  const args = { project: "", ...options };
  const indexed = indexRows(indexValues);
  const history = inspect(indexed.map(({ row }) => row));
  const scope = args.scope && normalize(args.scope);
  const eligible = (r) => history.visible.has(r.id) && !history.disputed.has(r.id) && (!scope || normalize(r.scope) === "project" || normalize(r.scope) === scope);
  const sessions = history.ordered.filter((r) => r.kind === "session" && eligible(r));
  const handoff = scope && sessions.find((r) => normalize(r.scope) === scope) || sessions[0];
  const candidates = indexed.filter(
    ({ row }) => eligible(row) && row.kind !== "session" && !["done", "cancelled"].includes(row.status)
  );
  const counts = [0, 0, 0, 0];
  for (const { row } of candidates) counts[briefingSection(row)]++;
  const pageEnd = (args.offset ?? 0) + (args.limit ?? 20);
  let lastSection = 0;
  let available = counts[0];
  while (lastSection < counts.length - 1 && available < pageEnd) available += counts[++lastSection];
  const blocks = [];
  for (const { row, number } of indexed) {
    if (!eligible(row) || ["done", "cancelled"].includes(row.status)) continue;
    if (row.kind === "session" ? row !== handoff : briefingSection(row) > lastSection) continue;
    const last = blocks.at(-1);
    if (last?.kind === row.kind && last.start + last.rows.length === number) last.rows.push(row);
    else blocks.push({ kind: row.kind, start: number, rows: [row] });
  }
  const ranges = blocks.map(
    ({ kind, start, rows }) => `'${TABS[kind]}'!A${start}:J${start + rows.length - 1}`
  );
  function resolve(rowValues, freshIndexValues) {
    if (JSON.stringify(freshIndexValues) !== snapshot)
      throw new FullReadRequired("Memory index changed during resume. Read a fresh snapshot.");
    if (rowValues.length !== blocks.length) throw new Error("Incomplete selected ranges.");
    const loaded = /* @__PURE__ */ new Map();
    for (const [i, block] of blocks.entries()) {
      const data = rowValues[i];
      if (data.length !== block.rows.length) throw new Error("Incomplete selected rows.");
      for (const [j, expected] of block.rows.entries()) {
        const cells = data[j];
        if (cells.length > COLUMNS.length || cells.some((v) => typeof v !== "string"))
          throw new Error("Invalid selected row. Expected nine literal text fields.");
        const row = { kind: block.kind };
        COLUMNS.forEach((key, k) => {
          row[key] = cells[k] ?? "";
        });
        for (const key of ["id", "created_at", "scope", "status", "supersedes"])
          if (expected[key] !== row[key])
            throw new FullReadRequired(
              "Selected row changed during resume. Read a fresh snapshot."
            );
        loaded.set(row.id, row);
      }
    }
    const checked = inspect(indexed.map(({ row }) => loaded.get(row.id) ?? row));
    const page = briefing(
      { ...checked, ordered: checked.ordered.filter((r) => loaded.has(r.id)) },
      args
    );
    if (page.total < candidates.length) {
      page.next_offset ??= page.total;
      page.total = candidates.length;
    }
    return page;
  }
  return { ranges, resolve };
}

// src/migration.ts
var fields = /* @__PURE__ */ new Set([
  "doc_id",
  "locator",
  "key",
  "kind",
  "status",
  "text",
  "scope",
  "supersedes",
  "next_action",
  "open_questions"
]);
var forValidation = (row) => ({ ...row, created_at: "1970-01-01T00:00:00Z" });
function parse(candidate) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    throw new Error("Expected a migration candidate.");
  for (const [field, value] of Object.entries(candidate)) {
    if (!fields.has(field) || typeof value !== "string" || value !== value.trim() || /[\x00-\x08\x0b-\x1f\x7f]/.test(value))
      throw new Error(`Invalid candidate field: ${field}.`);
  }
  const { key, doc_id, locator } = candidate;
  if (typeof key !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key))
    throw new Error("Use a stable lowercase project key, 1\u201364 characters.");
  if (typeof doc_id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(doc_id) || !locator || typeof locator !== "string" || /\p{Cc}/u.test(locator))
    throw new Error(`Invalid Google Doc ID or locator for ${key}.`);
  const row = {
    id: `doc.${key}.1`,
    kind: candidate.kind,
    scope: candidate.scope ?? "project",
    status: candidate.status,
    text: candidate.text,
    source: `https://docs.google.com/document/d/${doc_id}/edit \u2014 ${locator}`,
    supersedes: candidate.supersedes ?? "",
    next_action: candidate.next_action ?? "",
    open_questions: candidate.open_questions ?? ""
  };
  if (row.status === "retired" || /\p{Cc}/u.test(row.scope) || row.supersedes && !recordIdPattern.test(row.supersedes))
    throw new Error(`Invalid status, scope or replacement ID for ${key}.`);
  inspect([forValidation({ ...row, supersedes: "" })]);
  return row;
}
function claim(row) {
  return JSON.stringify([row.kind, normalize(row.scope), row.text]);
}
function equivalent(a, b) {
  return a.status === b.status && a.next_action === b.next_action && a.open_questions === b.open_questions;
}
function planMigration(tabs3, candidates) {
  if (!Array.isArray(candidates)) throw new Error("Expected an array of migration candidates.");
  const existing = tabs3 === null ? [] : readTables(tabs3);
  const history = inspect(existing);
  const conflicts = history.conflicts.map(
    (group) => `Resolve conflicting destination records: ${group.map((r) => r.id).join(", ")}.`
  );
  const skipped = [];
  const append = [];
  const keys = /* @__PURE__ */ new Map();
  const claims = /* @__PURE__ */ new Map();
  const rememberClaim = (row) => {
    const id = claim(row);
    if (!claims.has(id)) claims.set(id, []);
    claims.get(id).push(row);
  };
  let handoff = false;
  for (const row of history.ordered) {
    rememberClaim(row);
    if (row.kind === "session") handoff = true;
    const key = /^doc\.([a-z0-9_-]+)\.[1-9][0-9]*$/.exec(row.id)?.[1];
    if (!key) continue;
    if (!keys.has(key)) keys.set(key, /* @__PURE__ */ new Set());
    keys.get(key).add(row.id);
  }
  const batch = /* @__PURE__ */ new Map();
  const replaced = /* @__PURE__ */ new Set();
  for (const candidate of candidates) {
    const row = parse(candidate);
    const { key } = candidate;
    const prior = batch.get(key);
    if (prior && (claim(prior) !== claim(row) || !equivalent(prior, row) || prior.supersedes !== row.supersedes)) {
      conflicts.push(`${key}: conflicting candidates for one topic.`);
      continue;
    }
    batch.set(key, row);
    const matches = claims.get(claim(row)) ?? [];
    const duplicate = matches.find(
      (r) => equivalent(r, row) && (!row.supersedes || r.supersedes === row.supersedes || r.id === row.supersedes)
    );
    if (duplicate) {
      const historical = history.records.has(duplicate.id) && !history.visible.has(duplicate.id);
      skipped.push({ key, id: duplicate.id, reason: historical ? "historical" : "duplicate" });
      continue;
    }
    if (matches.some(
      (r) => r.id !== row.supersedes && (history.visible.has(r.id) || !history.records.has(r.id))
    )) {
      conflicts.push(`${key}: review the existing claim and its status before importing.`);
      continue;
    }
    if (row.kind === "session" && (handoff || row.supersedes)) {
      conflicts.push(
        `${key}: preserve the existing handoff. Save a separate, current checkpoint if needed.`
      );
      continue;
    }
    const previous = keys.get(key);
    const target = history.records.get(row.supersedes);
    if (row.supersedes && (!target || !history.visible.has(target.id) || history.disputed.has(target.id) || replaced.has(target.id) || target.kind !== row.kind || target.scope !== row.scope)) {
      conflicts.push(
        `${key}: ${row.supersedes} must be a unique current target in the same kind and scope.`
      );
      continue;
    }
    if (previous) {
      let ancestor = target;
      while (ancestor && !previous.has(ancestor.id))
        ancestor = history.records.get(ancestor.supersedes);
      if (!ancestor) {
        conflicts.push(
          `${key}: changed or reused key. Review its current successor before replacing.`
        );
        continue;
      }
      let version = 1;
      while (previous.has(`doc.${key}.${version}`)) version++;
      row.id = `doc.${key}.${version}`;
    }
    if (target) replaced.add(target.id);
    if (row.kind === "session") handoff = true;
    rememberClaim(row);
    append.push(row);
  }
  inspect([...existing, ...append.map(forValidation)]);
  append.sort((a, b) => Number(a.kind === "session") - Number(b.kind === "session"));
  return { append: conflicts.length ? [] : append, skipped, conflicts };
}

// src/checkpoint.ts
var boundaries = ["decision", "milestone", "blocked", "handoff", "interruption"];
function planCheckpoint(previous, next, options) {
  if (options.mode !== "auto" || options.canWrite !== true || options.writer !== true)
    return { action: "skip", reason: "not-enabled" };
  if (!boundaries.some((event) => event === options.event))
    return { action: "skip", reason: "no-boundary" };
  const fields2 = { scope: 100, text: 2e3, next_action: 600, open_questions: 800 };
  for (const [key, max] of Object.entries(fields2)) {
    const value = next[key];
    if (typeof value !== "string" || value.length > max || value !== value.trim() || !value && key !== "open_questions" || /[\x00-\x08\x0b-\x1f\x7f]/.test(value))
      throw new Error("Invalid checkpoint field: " + key);
  }
  if (previous && normalize(previous.scope) === normalize(next.scope) && previous.text === next.text && previous.next_action === next.next_action && previous.open_questions === next.open_questions)
    return { action: "skip", reason: "unchanged" };
  return { action: "append", reason: options.event };
}

// src/layout.ts
var tabs2 = Object.entries(TABS);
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
  for (const [i, [, title]] of tabs2.entries()) {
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
function resolveMemory(tabs3, options = {}) {
  return briefing(inspect(readTables(tabs3)), { project: "", ...options });
}
function recallMemory(tabs3, options = {}) {
  return search(inspect(readTables(tabs3)), { project: "", ...options });
}
export {
  initializeTabs,
  planCheckpoint,
  planMigration,
  planResume,
  recallMemory,
  resolveMemory,
  resumeIndexRanges,
  trimGridPadding
};
