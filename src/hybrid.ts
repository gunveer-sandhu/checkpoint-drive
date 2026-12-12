import { briefing } from "./brief.js";
import { ENTITY_HEADER, RELATION_HEADER, graphContext } from "./graph.js";
import { inspect, normalize, type History } from "./history.js";
import type { Row } from "./store.js";
import { readTables } from "./tables.js";

export const HYBRID_HEADERS: Record<string, readonly string[]> = {
  Entities: ENTITY_HEADER,
  Relationships: RELATION_HEADER,
  "Search Index": ["id", "fingerprint", "keywords"],
  Embeddings: ["id", "fingerprint", "model", "vector"],
};
// The same model, pooling, truncation and signed-byte format on every host.
export const MODEL_ID = "all-MiniLM-L6-v2@1110a243:arm64-q8:mean256:i8-v1";
type Tables = Record<string, string[][]>;
type Query = {
  task: string;
  scope?: string;
  offset?: number;
  limit?: number;
  queryVector?: number[];
};

function normalized(vector: number[]) {
  if (!Array.isArray(vector) || vector.length !== 384 || !vector.every(Number.isFinite))
    throw new Error("Expected 384 finite values from MiniLM.");
  const length = Math.hypot(...vector);
  if (!length || !Number.isFinite(length)) throw new Error("Invalid MiniLM vector norm.");
  return vector.map((x) => x / length);
}

// One literal cell per vector. Decode and normalize after quantization for true cosine scores.
function pack(vector: number[]) {
  const unit = normalized(vector);
  const step = Math.max(...unit.map(Math.abs)) / 127;
  return btoa(String.fromCharCode(...unit.map((x) => Math.round(x / step) + 128)));
}
function unpack(data: string) {
  if (data.length !== 512 || /[^A-Za-z0-9+/]/.test(data)) throw new Error("Bad vector cell.");
  return normalized(Array.from(atob(data), (c) => c.charCodeAt(0) - 128));
}

function words(value: string) {
  return [...new Set(normalize(value).match(/[\p{L}\p{N}]+/gu) ?? [])];
}

// A cheap edit detector for derived data. Never use a cache value as the source of a decision.
function fingerprint(value: string) {
  let a = 0x811c9dc5,
    b = 5381;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return [a, b].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

function current(h: History, scope?: string) {
  return h.ordered.filter(
    (r) =>
      h.visible.has(r.id) &&
      !h.disputed.has(r.id) &&
      r.kind !== "session" &&
      !["done", "cancelled"].includes(r.status) &&
      (!scope || normalize(r.scope) === "project" || normalize(r.scope) === normalize(scope)),
  );
}

function document(r: Row) {
  const text = [r.text, r.next_action].filter(Boolean).join("\n");
  return { id: r.id, text, key: fingerprint(text) };
}

function cache(tables: Tables, tab: string) {
  const rows = new Map<string, string[]>();
  const grid = tables[tab];
  const header = HYBRID_HEADERS[tab];
  if (grid === undefined) return rows;
  if (!grid?.length || !header.every((name, i) => grid[0][i] === name))
    throw new Error("Check the " + tab + " header.");
  for (const cells of grid.slice(1)) {
    if (cells.every((v) => v === "")) continue;
    const [id] = cells;
    if (
      !id ||
      rows.has(id) ||
      cells.some((v, i) => typeof v !== "string" || (i >= header.length && v))
    )
      throw new Error("Invalid or duplicate row in " + tab + ".");
    rows.set(id, cells);
  }
  return rows;
}

function usable(cells: string[] | undefined, key: string) {
  if (cells?.[1] !== key || cells[2] !== MODEL_ID || !cells[3]) return;
  try {
    return unpack(cells[3]);
  } catch {
    return;
  }
}

// Use exactly the same visibility, link and embedding checks as a real search.
// Only summarize a complete active snapshot. Never return records or identifiers.
export function inspectRetrieval(tables: Tables) {
  const history = inspect(readTables(tables));
  const tabs = Object.keys(HYBRID_HEADERS);
  const count = tabs.filter((name) => Object.hasOwn(tables, name)).length;
  if (!count) return { layout: "standard", graphLinks: 0, vectors: null };
  if (count !== tabs.length) return { layout: "incomplete", graphLinks: null, vectors: null };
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
      vectors: { eligible: rows.length, current: valid },
    };
  } catch {
    // Core validation above is intentionally outside this fallback.
    return { layout: "invalid", graphLinks: null, vectors: null };
  }
}

function graphRecords(rows: Row[]) {
  return new Set(rows.filter((r) => !["unverified", "proposed"].includes(r.status)).map((r) => r.id));
}

/** A pure, incremental plan. Only a designated writer may persist its result. */
export function planHybridIndex(tables: Tables) {
  const h = inspect(readTables(tables));
  const existing = cache(tables, "Embeddings");
  cache(tables, "Search Index");
  // Keep existing slots even when a user sorts a source tab or adds an early decision.
  // Reuse holes left by retired IDs, then fill any remaining gaps from the tail.
  const ids = new Set(current(h).map((r) => r.id));
  const order = [...existing.keys()];
  const additions = [...h.records.keys()].filter((id) => ids.has(id) && !existing.has(id));
  let used = 0;
  const active = order.map((id) => (ids.has(id) ? id : additions[used++]));
  for (let i = 0; i < active.length; i++) {
    if (active[i]) continue;
    while (active.length > i && !active.at(-1)) active.pop();
    if (i < active.length) active[i] = active.pop()!;
  }
  const docs = active.concat(additions.slice(used)).map((id) => document(h.records.get(id)!));
  const pending = docs.filter((d) => !usable(existing.get(d.id), d.key));
  function finish(vectors: number[][]) {
    if (vectors.length !== pending.length) throw new Error("Incomplete embedding batch.");
    const fresh = new Map(pending.map((d, i) => [d.id, pack(vectors[i])]));
    return {
      "Search Index": [
        [...HYBRID_HEADERS["Search Index"]],
        ...docs.map((d) => [d.id, d.key, words(d.text).join(" ")]),
      ],
      Embeddings: [
        [...HYBRID_HEADERS.Embeddings],
        ...docs.map((d) => [d.id, d.key, MODEL_ID, fresh.get(d.id) ?? existing.get(d.id)![3]]),
      ],
    };
  }
  return { pending, finish };
}

/** Authority, scope, conflicts and pagination remain the responsibility of the base resolver. */
export function hybridBriefing(h: History, tables: Tables, options: Query) {
  const { task, scope, limit, offset } = options;
  if (!task?.trim()) throw new Error("Hybrid retrieval needs a task.");
  const query = options.queryVector && normalized(options.queryVector);
  const keywords = cache(tables, "Search Index");
  const vectors = cache(tables, "Embeddings");
  const terms = words(task);
  const rows = current(h, scope);
  const lexical = new Map<string, number>();
  const semantic = new Map<string, number>();
  const loneWords = new Set<string>();
  const graphIds = graphRecords(rows);
  for (const r of rows) {
    const { id, key, text } = document(r);
    const entry = keywords.get(id);
    const tokens = new Set(entry?.[1] === key && entry[2] ? entry[2].split(" ") : words(text));
    const matched = terms.filter((t) => tokens.has(t));
    lexical.set(id, matched.length / Math.max(1, terms.length));
    // A lone word in a longer question is weak evidence. Keep exact numbers,
    // codes such as Q57, and multi-word matches at their usual strength.
    if (terms.length > 1 && matched.length === 1 && !/\p{N}/u.test(matched[0])) loneWords.add(id);
    if (!query) continue;
    const vector = usable(vectors.get(id), key);
    if (vector)
      semantic.set(
        id,
        vector.reduce((v, x, i) => v + x * query[i], 0),
      );
  }
  const seeds = [...semantic]
    .filter(([id, cosine]) => graphIds.has(id) && cosine >= 0.35)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([id]) => id);
  const graph = graphContext(tables, [...h.records.values()], graphIds, task, scope, seeds);
  const scored = rows.map(({ id }) => {
    const cosine = semantic.get(id) ?? 0;
    const tie = cosine >= 0.2 && loneWords.has(id);
    const keyword = tie ? 0 : lexical.get(id)! * 0.4;
    const score = keyword + (cosine >= 0.2 ? cosine : 0) + (graph.scores.get(id) ?? 0);
    return { id, score, tie };
  });
  // Only use weak overlap to break equal scores when a usable semantic match
  // exists. Stable sorting retains the history order for remaining ties.
  scored.sort((a, b) => b.score - a.score || Number(b.tie) - Number(a.tie));
  const ranks = new Map(scored.map(({ id, score }, i) => [id, score ? scored.length - i : 0]));
  const page = briefing(h, { project: "", task, scope, limit, offset }, ranks);
  const evidence = [...page.apply, ...page.open_tasks, ...page.pending, ...page.context].flatMap(
    (r) => {
      const id = r.id;
      if (!ranks.get(id)) return [];
      return [
        { id, lexical: lexical.get(id), cosine: semantic.get(id), paths: graph.paths.get(id) },
      ];
    },
  );
  return {
    ...page,
    retrieval: {
      mode: semantic.size ? "hybrid" : "graph+keywords",
      graphLinks: graph.graphLinks,
      compared: semantic.size,
      unindexed: query ? rows.length - semantic.size : undefined,
      evidence,
    },
  };
}

export function retrieveMemory(tables: Tables, options: Query) {
  return hybridBriefing(inspect(readTables(tables)), tables, options);
}
