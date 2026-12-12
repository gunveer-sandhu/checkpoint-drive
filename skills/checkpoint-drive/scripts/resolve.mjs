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
function briefing(h, args, rank) {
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
    const haystack = rank ? "" : searchable(r);
    const score = rank?.get(r.id) ?? [...terms].reduce((sum, t) => sum + Number(haystack.includes(t)), 0);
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
  while (lastSection < counts.length - 1 && (options.hybrid || available < pageEnd))
    available += counts[++lastSection];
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
  function resolveHistory(rowValues, freshIndexValues) {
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
    return { ...checked, ordered: checked.ordered.filter((r) => loaded.has(r.id)) };
  }
  function resolve(rowValues, freshIndexValues) {
    const page = briefing(resolveHistory(rowValues, freshIndexValues), args);
    if (page.total < candidates.length) {
      page.next_offset ??= page.total;
      page.total = candidates.length;
    }
    return page;
  }
  return { ranges, resolve, resolveHistory };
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

// src/graph.ts
var ENTITY_HEADER = ["id", "name", "aliases", "scope"];
var RELATION_HEADER = ["from", "relationship", "to"];
var RELATIONSHIPS = [
  "uses",
  "depends_on",
  "conflicts_with",
  "governed_by",
  "derived_from",
  "affects",
  "related_to"
];
function graphRows(tables, title, header) {
  if (!Object.hasOwn(tables, title)) return [];
  const data = tables[title];
  if (!Array.isArray(data) || !data.length) throw new Error(`Missing ${title} header.`);
  let end = data.length;
  while (end > 1 && data[end - 1].every((v) => v === "")) end--;
  for (let i = 0; i < end; i++) {
    const cells = data[i];
    if (!Array.isArray(cells) || cells.some((v, j) => typeof v !== "string" || j >= header.length && v !== ""))
      throw new Error(`Invalid cells in ${title} at row ${i + 1}.`);
  }
  if (!header.every((col, i) => col === data[0][i])) throw new Error(`Invalid ${title} header.`);
  return data.slice(1, end);
}
function mentions(text, name) {
  const phrase = normalize(name);
  const word = /[\p{L}\p{N}_]/u;
  for (let i = text.indexOf(phrase); i >= 0; i = text.indexOf(phrase, i + 1)) {
    if (!word.test(text[i - 1] ?? "") && !word.test(text[i + phrase.length] ?? "")) return true;
  }
  return false;
}
function graphContext(tables, allRows, currentIds, query, scope, seeds = []) {
  const scores = /* @__PURE__ */ new Map();
  const paths = /* @__PURE__ */ new Map();
  const known = /* @__PURE__ */ new Set();
  const allowed = /* @__PURE__ */ new Set();
  const roots = /* @__PURE__ */ new Set();
  const requested = scope && normalize(scope);
  const inScope2 = (area) => !requested || normalize(area) === "project" || normalize(area) === requested;
  for (const r of allRows) {
    known.add(r.id);
    if (currentIds.has(r.id) && inScope2(r.scope) && !["retired", "done", "cancelled"].includes(r.status))
      allowed.add(r.id);
  }
  const text = normalize(query);
  for (const [i, [id, name, aliases, area]] of graphRows(
    tables,
    "Entities",
    ENTITY_HEADER
  ).entries()) {
    const names = [name, ...aliases ? aliases.split("|") : []];
    if (!id || !recordIdPattern.test(id) || known.has(id) || !area?.trim() || area.length > 100 || (aliases?.length ?? 0) > 2e3 || names.some((label) => !label?.trim() || label.length > 200))
      throw new Error(`Invalid or duplicate entity at Entities row ${i + 2}.`);
    known.add(id);
    if (!inScope2(area)) continue;
    allowed.add(id);
    if (names.some((label) => mentions(text, label))) roots.add(id);
  }
  for (const token of query.normalize("NFKC").match(/[\p{L}\p{N}_.-]+/gu) ?? []) {
    const id = known.has(token) ? token : token.replace(/\.+$/, "");
    if (allowed.has(id)) roots.add(id);
  }
  const links = /* @__PURE__ */ new Map();
  function link(from, id, step) {
    const list = links.get(from) ?? [];
    list.push({ id, step });
    links.set(from, list);
  }
  const rows = graphRows(tables, "Relationships", RELATION_HEADER);
  let graphLinks = 0;
  for (const [i, [from, type, to]] of rows.entries()) {
    if (!known.has(from) || !known.has(to) || from === to || !RELATIONSHIPS.some((t) => t === type))
      throw new Error(`Invalid endpoint or relationship at Relationships row ${i + 2}.`);
    if (!allowed.has(from) || !allowed.has(to)) continue;
    if (currentIds.has(from) || currentIds.has(to)) graphLinks++;
    link(from, to, ` -[${type}]-> ${to}`);
    link(to, from, ` <-[${type}]- ${from}`);
  }
  function walk(start, weights) {
    const seen = /* @__PURE__ */ new Set();
    const queue = [];
    for (const id of start) {
      if (!allowed.has(id) || seen.has(id)) continue;
      seen.add(id);
      queue.push({ id, depth: 0, path: id });
    }
    for (const { id, depth, path } of queue) {
      const score = weights[depth];
      if (currentIds.has(id) && score > (scores.get(id) ?? 0)) {
        scores.set(id, score);
        paths.set(id, [path]);
      }
      if (depth === 2) continue;
      for (const next of links.get(id) ?? []) {
        if (seen.has(next.id)) continue;
        seen.add(next.id);
        queue.push({ id: next.id, depth: depth + 1, path: path + next.step });
      }
    }
  }
  walk(roots, [1, 0.8, 0.6]);
  if (seeds.length) walk(seeds, [0, 0.45, 0.3]);
  return { scores, paths, graphLinks };
}

// src/hybrid.ts
var HYBRID_HEADERS = {
  Entities: ENTITY_HEADER,
  Relationships: RELATION_HEADER,
  "Search Index": ["id", "fingerprint", "keywords"],
  Embeddings: ["id", "fingerprint", "model", "vector"]
};
var MODEL_ID = "all-MiniLM-L6-v2@1110a243:arm64-q8:mean256:i8-v1";
function normalized(vector) {
  if (!Array.isArray(vector) || vector.length !== 384 || !vector.every(Number.isFinite))
    throw new Error("Expected 384 finite values from MiniLM.");
  const length = Math.hypot(...vector);
  if (!length || !Number.isFinite(length)) throw new Error("Invalid MiniLM vector norm.");
  return vector.map((x) => x / length);
}
function pack(vector) {
  const unit = normalized(vector);
  const step = Math.max(...unit.map(Math.abs)) / 127;
  return btoa(String.fromCharCode(...unit.map((x) => Math.round(x / step) + 128)));
}
function unpack(data) {
  if (data.length !== 512 || /[^A-Za-z0-9+/]/.test(data)) throw new Error("Bad vector cell.");
  return normalized(Array.from(atob(data), (c) => c.charCodeAt(0) - 128));
}
function words(value) {
  return [...new Set(normalize(value).match(/[\p{L}\p{N}]+/gu) ?? [])];
}
function fingerprint(value) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return [a, b].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}
function current(h, scope) {
  return h.ordered.filter(
    (r) => h.visible.has(r.id) && !h.disputed.has(r.id) && r.kind !== "session" && !["done", "cancelled"].includes(r.status) && (!scope || normalize(r.scope) === "project" || normalize(r.scope) === normalize(scope))
  );
}
function document(r) {
  const text = [r.text, r.next_action].filter(Boolean).join("\n");
  return { id: r.id, text, key: fingerprint(text) };
}
function cache(tables, tab) {
  const rows = /* @__PURE__ */ new Map();
  const grid = tables[tab];
  const header = HYBRID_HEADERS[tab];
  if (grid === void 0) return rows;
  if (!grid?.length || !header.every((name, i) => grid[0][i] === name))
    throw new Error("Check the " + tab + " header.");
  for (const cells of grid.slice(1)) {
    if (cells.every((v) => v === "")) continue;
    const [id] = cells;
    if (!id || rows.has(id) || cells.some((v, i) => typeof v !== "string" || i >= header.length && v))
      throw new Error("Invalid or duplicate row in " + tab + ".");
    rows.set(id, cells);
  }
  return rows;
}
function usable(cells, key) {
  if (cells?.[1] !== key || cells[2] !== MODEL_ID || !cells[3]) return;
  try {
    return unpack(cells[3]);
  } catch {
    return;
  }
}
function inspectRetrieval(tables) {
  const history = inspect(readTables(tables));
  const tabs3 = Object.keys(HYBRID_HEADERS);
  const count = tabs3.filter((name) => Object.hasOwn(tables, name)).length;
  if (!count) return { layout: "standard", graphLinks: 0, vectors: null };
  if (count !== tabs3.length) return { layout: "incomplete", graphLinks: null, vectors: null };
  try {
    const rows = current(history);
    const graph = graphContext(tables, [...history.records.values()], graphRecords(rows), "");
    cache(tables, "Search Index");
    const vectors = cache(tables, "Embeddings");
    let valid = 0;
    for (const row of rows) if (usable(vectors.get(row.id), document(row).key)) valid++;
    return {
      layout: "hybrid",
      graphLinks: graph.graphLinks,
      vectors: { eligible: rows.length, current: valid }
    };
  } catch {
    return { layout: "invalid", graphLinks: null, vectors: null };
  }
}
function graphRecords(rows) {
  return new Set(rows.filter((r) => !["unverified", "proposed"].includes(r.status)).map((r) => r.id));
}
function planHybridIndex(tables) {
  const h = inspect(readTables(tables));
  const existing = cache(tables, "Embeddings");
  cache(tables, "Search Index");
  const ids = new Set(current(h).map((r) => r.id));
  const order = [...existing.keys()];
  const additions = [...h.records.keys()].filter((id) => ids.has(id) && !existing.has(id));
  let used = 0;
  const active = order.map((id) => ids.has(id) ? id : additions[used++]);
  for (let i = 0; i < active.length; i++) {
    if (active[i]) continue;
    while (active.length > i && !active.at(-1)) active.pop();
    if (i < active.length) active[i] = active.pop();
  }
  const docs = active.concat(additions.slice(used)).map((id) => document(h.records.get(id)));
  const pending = docs.filter((d) => !usable(existing.get(d.id), d.key));
  function finish(vectors) {
    if (vectors.length !== pending.length) throw new Error("Incomplete embedding batch.");
    const fresh = new Map(pending.map((d, i) => [d.id, pack(vectors[i])]));
    return {
      "Search Index": [
        [...HYBRID_HEADERS["Search Index"]],
        ...docs.map((d) => [d.id, d.key, words(d.text).join(" ")])
      ],
      Embeddings: [
        [...HYBRID_HEADERS.Embeddings],
        ...docs.map((d) => [d.id, d.key, MODEL_ID, fresh.get(d.id) ?? existing.get(d.id)[3]])
      ]
    };
  }
  return { pending, finish };
}
function hybridBriefing(h, tables, options) {
  const { task, scope, limit, offset } = options;
  if (!task?.trim()) throw new Error("Hybrid retrieval needs a task.");
  const query = options.queryVector && normalized(options.queryVector);
  const keywords = cache(tables, "Search Index");
  const vectors = cache(tables, "Embeddings");
  const terms = words(task);
  const rows = current(h, scope);
  const lexical = /* @__PURE__ */ new Map();
  const semantic = /* @__PURE__ */ new Map();
  const loneWords = /* @__PURE__ */ new Set();
  const graphIds = graphRecords(rows);
  for (const r of rows) {
    const { id, key, text } = document(r);
    const entry = keywords.get(id);
    const tokens = new Set(entry?.[1] === key && entry[2] ? entry[2].split(" ") : words(text));
    const matched = terms.filter((t) => tokens.has(t));
    lexical.set(id, matched.length / Math.max(1, terms.length));
    if (terms.length > 1 && matched.length === 1 && !/\p{N}/u.test(matched[0])) loneWords.add(id);
    if (!query) continue;
    const vector = usable(vectors.get(id), key);
    if (vector)
      semantic.set(
        id,
        vector.reduce((v, x, i) => v + x * query[i], 0)
      );
  }
  const seeds = [...semantic].filter(([id, cosine]) => graphIds.has(id) && cosine >= 0.35).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => id);
  const graph = graphContext(tables, [...h.records.values()], graphIds, task, scope, seeds);
  const scored = rows.map(({ id }) => {
    const cosine = semantic.get(id) ?? 0;
    const tie = cosine >= 0.2 && loneWords.has(id);
    const keyword = tie ? 0 : lexical.get(id) * 0.4;
    const score = keyword + (cosine >= 0.2 ? cosine : 0) + (graph.scores.get(id) ?? 0);
    return { id, score, tie };
  });
  scored.sort((a, b) => b.score - a.score || Number(b.tie) - Number(a.tie));
  const ranks = new Map(scored.map(({ id, score }, i) => [id, score ? scored.length - i : 0]));
  const page = briefing(h, { project: "", task, scope, limit, offset }, ranks);
  const evidence = [...page.apply, ...page.open_tasks, ...page.pending, ...page.context].flatMap(
    (r) => {
      const id = r.id;
      if (!ranks.get(id)) return [];
      return [
        { id, lexical: lexical.get(id), cosine: semantic.get(id), paths: graph.paths.get(id) }
      ];
    }
  );
  return {
    ...page,
    retrieval: {
      mode: semantic.size ? "hybrid" : "graph+keywords",
      graphLinks: graph.graphLinks,
      compared: semantic.size,
      unindexed: query ? rows.length - semantic.size : void 0,
      evidence
    }
  };
}
function retrieveMemory(tables, options) {
  return hybridBriefing(inspect(readTables(tables)), tables, options);
}

// src/hybrid-layout.ts
var widths2 = {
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
  vector: 340
};
function checkMetadata(sheets) {
  const ids = /* @__PURE__ */ new Set();
  const names = /* @__PURE__ */ new Set();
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
function initializeHybridTabs(sheets) {
  const { ids, names } = checkMetadata(sheets);
  for (const title of Object.values(TABS)) {
    if (!sheets.some((s) => s.title === title)) throw new Error("Missing memory tab " + title);
  }
  const requests = [];
  let sheetId = 0;
  for (const [title, columns] of Object.entries(HYBRID_HEADERS)) {
    if (names.has(title.toLowerCase())) throw new Error("Hybrid tab already exists: " + title);
    while (ids.has(sheetId)) sheetId++;
    const gridProperties = { frozenRowCount: 1, rowCount: 1e3, columnCount: columns.length };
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
        range: { sheetId, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: columns.length },
        cell: {
          userEnteredFormat: {
            verticalAlignment: "TOP",
            wrapStrategy: title === "Embeddings" || title === "Search Index" ? "CLIP" : "WRAP",
            numberFormat: { type: "TEXT" }
          }
        },
        fields: "userEnteredFormat"
      }
    });
    columns.forEach(
      (key, startIndex) => requests.push({
        updateDimensionProperties: {
          range: { sheetId, dimension: "COLUMNS", startIndex, endIndex: startIndex + 1 },
          properties: { pixelSize: widths2[key] },
          fields: "pixelSize"
        }
      })
    );
    sheetId++;
  }
  return { requests };
}
function indexRows2(tables, title, live = false) {
  const grid = tables[title];
  const header = HYBRID_HEADERS[title];
  if (!Array.isArray(grid) || !Array.isArray(grid[0]) || grid[0].length !== header.length || header.some((key, i) => grid[0][i] !== key))
    throw new Error("Missing or altered index header in " + title);
  const rows = grid.slice();
  while (live && rows.length > 1 && Array.isArray(rows.at(-1)) && rows.at(-1).every((v) => v === ""))
    rows.pop();
  const seen = /* @__PURE__ */ new Set();
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row) || row.length > header.length || !live && row.length !== header.length || row.some((value) => typeof value !== "string" || value.length > 5e4) || !row[0] || !recordIdPattern.test(row[0]) || seen.has(row[0]))
      throw new Error(`Invalid or duplicate index row in ${title} at row ${i + 1}.`);
    if (row.length < header.length) rows[i] = header.map((_, j) => row[j] ?? "");
    seen.add(row[0]);
  }
  return rows;
}
function indexRequests(sheets, before, after) {
  checkMetadata(sheets);
  const requests = [];
  for (const title of ["Search Index", "Embeddings"]) {
    const sheet = sheets.find((s) => s.title === title);
    const prior = indexRows2(before, title, true);
    const next = indexRows2(after, title);
    if (!sheet || !Number.isInteger(sheet.rowCount) || sheet.rowCount < prior.length)
      throw new Error("Missing or stale metadata for " + title);
    const { sheetId, rowCount } = sheet;
    if (next.length > rowCount)
      requests.push({
        appendDimension: { sheetId, dimension: "ROWS", length: next.length - rowCount }
      });
    const changed = (i) => next[i].some((cell, j) => cell !== prior[i]?.[j]);
    for (let i = 1; i < next.length; ) {
      if (!changed(i)) {
        i++;
        continue;
      }
      const rowIndex = i;
      const rows = [];
      while (i < next.length && changed(i)) {
        rows.push({
          values: next[i++].map((stringValue) => ({ userEnteredValue: { stringValue } }))
        });
      }
      requests.push({
        updateCells: {
          start: { sheetId, rowIndex, columnIndex: 0 },
          rows,
          fields: "userEnteredValue"
        }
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
            endColumnIndex: prior[0].length
          },
          cell: {},
          fields: "userEnteredValue"
        }
      });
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
  COLUMNS,
  HYBRID_HEADERS,
  MODEL_ID,
  TABS,
  graphContext,
  hybridBriefing,
  indexRequests,
  initializeHybridTabs,
  initializeTabs,
  inspect,
  inspectRetrieval,
  normalize,
  planCheckpoint,
  planHybridIndex,
  planMigration,
  planResume,
  readTables,
  recallMemory,
  resolveMemory,
  resumeIndexRanges,
  retrieveMemory,
  trimGridPadding
};
