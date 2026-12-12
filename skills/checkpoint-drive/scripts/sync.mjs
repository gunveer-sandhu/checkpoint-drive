// The host owns authentication, the account binding and the writer role.
// The cache only stores Sheet data and unsent literal appends.
import { createHash } from "node:crypto";
import { openCache, peekCache } from "./cache.mjs";
import { projectReadiness } from "./readiness.mjs";
import { encodeQuery } from "./encoder.mjs";
import {
  COLUMNS,
  TABS,
  HYBRID_HEADERS,
  graphContext,
  inspect,
  normalize,
  readTables,
  trimGridPadding,
  resolveMemory,
  retrieveMemory,
  recallMemory,
} from "./resolve.mjs";

const baseTabs = Object.values(TABS);
const graphTabs = ["Entities", "Relationships"];
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const cellsOf = (row) => (row ? COLUMNS.map((key) => row[key]) : []);
const signature = (change) => createHash("sha256").update(JSON.stringify(change)).digest("hex");

function validate(tables) {
  const history = inspect(readTables(tables));
  if (tables.Entities || tables.Relationships)
    graphContext(tables, [...history.records.values()], new Set(), "");
  return history;
}

// Only complete snapshots of a single project are eligible for durable storage.
function snapshot(input) {
  const tables = trimGridPadding(input);
  const extra = Object.keys(HYBRID_HEADERS);
  if (extra.some((title) => Object.hasOwn(input, title))) {
    for (const title of extra) {
      const grid = input[title],
        header = HYBRID_HEADERS[title];
      if (
        !Array.isArray(grid) ||
        !header.every((column, i) => grid[0]?.[i] === column) ||
        grid.some(
          (row) =>
            !Array.isArray(row) ||
            row.some((v, i) => typeof v !== "string" || (i >= header.length && v)),
        )
      )
        throw new Error("Incomplete or invalid extension tab: " + title);
      tables[title] = grid.slice();
      while (tables[title].at(-1)?.every((value) => value === "")) tables[title].pop();
    }
  }
  validate(tables);
  return tables;
}

function literal(tab, cells) {
  if (![...baseTabs, ...graphTabs].includes(tab))
    throw new Error("Only memory and graph rows can be queued.");
  const width = HYBRID_HEADERS[tab]?.length ?? COLUMNS.length;
  if (
    !Array.isArray(cells) ||
    cells.length > width ||
    !cells[0] ||
    cells.some((v) => typeof v !== "string" || v.length > 50000)
  )
    throw new Error("Expected a literal row with a stable ID.");
  return Array.from({ length: width }, (_, i) => cells[i] ?? "");
}

function prior(history, tab, cells) {
  if (tab === TABS.session) {
    const old = history.ordered.find(
      (r) => r.kind === "session" && normalize(r.scope) === normalize(cells[2]),
    );
    return cellsOf(old);
  }
  if (baseTabs.includes(tab) && cells[6]) {
    const id = cells[6];
    if (!history.visible.has(id) || history.disputed.has(id))
      throw new Error("Replacement target is no longer current.");
    return cellsOf(history.records.get(id));
  }
}

// A retry is a receipt only if the entire literal row matches. A collision never overwrites a row.
function found(tables, { tab, cells }) {
  const grid = tables[tab];
  if (!grid) return false;
  if (tab === "Relationships") return grid.slice(1).some((row) => equal(row, cells));
  const existing = grid.slice(1).find((row) => row[0] === cells[0]);
  return !!existing && equal(literal(tab, existing), cells);
}

function apply(tables, entry) {
  const { tab, cells } = entry;
  if (!equal(literal(tab, cells), cells) || !tables[tab])
    throw new Error("Missing destination or invalid row.");
  if (found(tables, entry)) return tables;
  if (tab !== "Relationships" && tables[tab].slice(1).some((row) => row[0] === cells[0]))
    throw new Error("ID already used with different content.");
  if (!equal(prior(validate(tables), tab, cells), entry.base))
    throw new Error("The underlying record changed on Drive.");
  const next = { ...tables, [tab]: [...tables[tab], cells] };
  validate(next);
  return next;
}

// Rebase offline work on the latest verified snapshot. Do not expose rejected
// changes as current guidance or replay a dependent change ahead of its parent.
function view(state) {
  let tables = state.tables;
  for (const entry of state.pending) {
    try {
      tables = apply(tables, entry);
    } catch (error) {
      return {
        tables,
        conflict: {
          tab: entry.tab,
          id: entry.cells[0],
          reason: error.message,
          fingerprint: signature(entry),
        },
      };
    }
  }
  return { tables };
}

function summary(state, cached = false) {
  const { conflict } = view(state);
  return {
    ...(state.cacheUnavailable ? { cacheUnavailable: true } : {}),
    version: state.version,
    pending: state.pending.length,
    conflict,
    status: conflict ? "conflict" : state.pending.length ? "pending" : cached ? "cached" : "synced",
  };
}

function observe(db, before, { tables, version }) {
  if (version !== null && (typeof version !== "string" || !/^\d+$/.test(version)))
    throw new Error("Expected the exact Drive version string or null.");
  if (version && before?.version && BigInt(version) < BigInt(before.version))
    throw new Error("Drive returned an older version. Refresh before syncing.");
  const remote = snapshot(tables);
  const pending = (before?.pending ?? []).filter((change) => !found(remote, change));
  const next = { version, tables: remote, pending };
  // A receipt is authoritative only after a complete observation and an exact
  // match for every queued row. A full cache must not resurrect delivered work.
  if (!pending.length && (before?.pending.length || db.status()?.cacheUnavailable)) {
    if (!db.recordVerified(next).cached) return { ...next, cacheUnavailable: true };
  } else db.write(next);
  return next;
}

function stage(db, state, tab, row) {
  if (state.cacheUnavailable)
    throw new Error("Raise the cache limit and refresh before staging a new edit.");
  const cells = literal(tab, row);
  const { tables, conflict } = view(state);
  if (conflict) throw new Error("Inspect the pending conflict before making another change.");
  if (found(tables, { tab, cells })) return state;
  const base = prior(validate(tables), tab, cells);
  const entry = { tab, cells, ...(base === undefined ? {} : { base }) };
  apply(tables, entry);
  const next = { ...state, pending: [...state.pending, entry] };
  db.write(next);
  return next;
}

function required(state) {
  if (!state) throw new Error("Load this project from Drive once before working locally.");
  return state;
}

async function answer(state, args) {
  const { tables } = view(state);
  if (args.hybrid && args.task && tables.Embeddings) {
    const vector = tables.Embeddings.length > 1 ? await encodeQuery(args.task) : undefined;
    return retrieveMemory(tables, { ...args, queryVector: vector });
  }
  return resolveMemory(tables, args);
}

function nextWrite(state) {
  if (!state.pending.length || view(state).conflict) return;
  const { tab, cells } = state.pending[0];
  return { tab, cells };
}

// Diagnostics never start a sync, change the queue or open a writable database.
async function readiness(config, offline) {
  const state = peekCache(config);
  if (!state || state.cacheUnavailable) {
    return projectReadiness(null, {
      cache: state ? "unavailable" : "empty",
      status: state ? "synced" : "empty",
      pending: state ? 0 : null,
      offline,
    });
  }
  const { tables, conflict } = view(state);
  const pending = state.pending.length;
  return projectReadiness(tables, {
    cache: "available",
    status: conflict ? "conflict" : pending ? "pending" : "cached",
    pending,
    offline,
  });
}

// For hosts where an agent operates the connector one action at a time.
// 'observe' must be supplied a complete, current snapshot from the pinned Sheet.
export async function localStep(config, operation, data = {}) {
  if (operation === "readiness") return readiness(config);
  const db = openCache(config);
  try {
    if (operation === "status") {
      const info = db.status();
      if (info?.cacheUnavailable) return { ...info, status: "synced" };
      return info ? { ...info, status: info.pending ? "pending" : "cached" } : { status: "empty" };
    }
    let state = db.read();
    if (operation === "observe") {
      if (
        data.fileId !== config.fileId ||
        data.account !== config.account ||
        data.complete !== true ||
        data.versionBefore !== data.version
      )
        throw new Error("Incomplete, changed or misbound Drive snapshot.");
      state = observe(db, state, data);
      return { ...summary(state), next: config.readOnly === false ? nextWrite(state) : undefined };
    }
    if (!state && db.status()?.cacheUnavailable) {
      if (operation === "pending") return { ...db.status(), status: "synced", changes: [] };
      throw new Error("Cache unavailable. Increase the cache limit and sync online.");
    }
    required(state);
    if (operation === "resume")
      return { ...(await answer(state, data)), sync: summary(state, true) };
    if (operation === "recall")
      return { ...recallMemory(view(state).tables, data), sync: summary(state, true) };
    if (operation === "pending") return { ...summary(state, true), changes: state.pending };
    if (config.readOnly !== false) throw new Error("Local changes require a designated writer.");
    if (operation === "stage") return summary(stage(db, state, data.tab, data.cells), true);
    if (operation === "discard") {
      const conflict = view(state).conflict;
      if (!conflict || data.fingerprint !== conflict.fingerprint || data.confirmDiscard !== true)
        throw new Error("Expected explicit resolution of this exact conflict.");
      state.pending = state.pending.filter((change) => signature(change) !== conflict.fingerprint);
      db.write(state);
      return summary(state, true);
    }
    throw new Error("Unknown local operation.");
  } finally {
    db.close();
  }
}

async function refresh(db, state, remote, force = false, audit = false) {
  if (remote.pull) {
    const result = await remote.pull({
      previous: state?.tables,
      lastVersion: state?.version,
      force,
      audit,
    });
    if (result.hit) return { state: required(state), hit: true };
    return { state: observe(db, state, result), hit: false };
  }
  const before = await remote.version();
  if (!force && !audit && before !== null && before !== undefined && state?.version === before)
    return { state, hit: true };
  const tables = await remote.read();
  const version = await remote.version();
  if (before !== version)
    throw new Error("Drive changed during sync. Retry from a fresh snapshot.");
  return { state: observe(db, state, { tables, version }), hit: false };
}

// Only the active writer drains the queue. A failed or uncertain append stays
// durable until a subsequent Drive read proves what happened.
async function reconcile(db, state, remote, write, audit) {
  const initial = await refresh(db, state, remote, !!state?.pending.length && write, audit);
  state = initial.state;
  let partial = false;
  if (write) {
    while (true) {
      const entry = nextWrite(state);
      if (!entry) break;
      if (!remote.verifyAppend && (await remote.version()) !== state.version)
        throw new Error("Drive changed before append. Retry from a fresh snapshot.");
      await remote.append(entry.tab, entry.cells, state);
      if (remote.verifyAppend && state.pending.length === 1 && !audit) {
        const rows = await remote.verifyAppend(entry.tab);
        const prior = state.tables[entry.tab];
        if (
          rows.length === prior.length + 1 &&
          equal(rows.slice(0, -1), prior) &&
          equal(literal(entry.tab, rows.at(-1)), entry.cells)
        ) {
          state = observe(db, state, {
            tables: { ...state.tables, [entry.tab]: rows },
            version: null,
          });
          partial = entry.tab;
        }
      }
      if (!partial) state = (await refresh(db, state, remote, true)).state;
      if (!found(state.tables, entry))
        throw new Error("Unverified append. The local edit remains pending.");
    }
  }
  return { state, hit: initial.hit, partial };
}

/** Bind one authorized account and Sheet per agent session. No unattended polling. */
export function projectSync(config, remote) {
  config = Object.freeze({ ...config });
  const writer = config.readOnly === false;
  let tail = Promise.resolve(),
    verifiedAt = -Infinity;
  const reuseMs = config.reuseMs ?? 0;
  if (!Number.isSafeInteger(reuseMs) || reuseMs < 0)
    throw new Error("Expected a nonnegative session reuse window.");
  function run(action, params = {}, offline = false, fresh = false) {
    const job = tail.then(async () => {
      const db = openCache(config);
      try {
        let state = db.read(),
          hit = false,
          partial = false;
        const query = action === "resume" || action === "recall";
        const archived =
          action === "recall" &&
          (params.include_archive ||
            (params.include_history &&
              params.include_archive !== false &&
              (!params.kind || params.kind === "session") &&
              remote.history));
        if (action === "archive" || archived) {
          verifiedAt = -Infinity;
          if (offline) throw new Error("Archived handoffs require an online history read.");
          if (state?.pending.length)
            throw new Error("Reconcile pending edits before using the archive.");
          if (archived) {
            if (!remote.history) throw new Error("History unavailable on this connection.");
            const tables = await remote.history();
            return {
              ...recallMemory(tables, params),
              sync: {
                status: "synced",
                pending: 0,
                offline: false,
                cacheHit: false,
                includesArchive: true,
              },
            };
          }
          if (!remote.archiveSessions || (params.apply && !writer))
            throw new Error("Archiving requires an authorized writer and compatible connector.");
          const { tables, version, ...report } = await remote.archiveSessions(
            params,
            db.invalidateClean,
          );
          if (report.applied) {
            try {
              const saved = observe(db, state, { tables, version });
              return { ...report, sync: summary(saved) };
            } catch (error) {
              throw new Error("Archive move verified. Refresh the local cache. " + error.message);
            }
          }
          return report;
        }
        const cached =
          query &&
          !fresh &&
          !offline &&
          state &&
          !state.pending.length &&
          performance.now() - verifiedAt < reuseMs;
        if (!cached) verifiedAt = -Infinity;
        if (action === "save") {
          if (!writer) throw new Error("Write blocked by read-only mode.");
          if (!state && !offline) state = (await refresh(db, state, remote)).state;
          state = stage(db, required(state), params.tab, params.cells);
        }
        if (!offline && !cached) {
          try {
            ({ state, hit, partial } = await reconcile(
              db,
              state,
              remote,
              writer && (action === "save" || action === "sync"),
              action === "audit",
            ));
            if (!state.cacheUnavailable && !state.pending.length && !partial)
              verifiedAt = performance.now();
          } catch (error) {
            if (db.status()?.pending && writer && (action === "save" || action === "sync"))
              throw new Error(
                "Drive sync unverified. Local edits are still queued. " + error.message,
                { cause: error },
              );
            throw error;
          }
        }
        required(state);
        const sync = {
          ...summary(state, offline || cached),
          offline,
          cacheHit: !!cached || hit,
          ...(cached ? { ageMs: Math.round(performance.now() - verifiedAt) } : {}),
          ...(partial ? { verifiedTab: partial } : {}),
        };
        if (action === "resume") return { ...(await answer(state, params)), sync };
        if (action === "recall") return { ...recallMemory(view(state).tables, params), sync };
        return sync;
      } finally {
        db.close();
      }
    });
    tail = job.catch(() => {});
    return job;
  }
  return {
    sync: () => run("sync"),
    onReconnect: () => run("sync"),
    save: (tab, cells, { offline = false } = {}) => run("save", { tab, cells }, offline),
    audit: () => run("audit"),
    archive: (options = {}) => run("archive", options),
    resume: (args = {}, { offline = false, fresh = false } = {}) =>
      run("resume", args, offline, fresh),
    recall: (args = {}, { offline = false, fresh = false } = {}) =>
      run("recall", args, offline, fresh),
    status: () => tail.then(() => localStep(config, "status")),
    readiness: ({ offline } = {}) => tail.then(() => readiness(config, offline)),
  };
}
