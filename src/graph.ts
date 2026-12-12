import { normalize } from "./history.js";
import { recordIdPattern, type Row } from "./store.js";

export const ENTITY_HEADER = ["id", "name", "aliases", "scope"];
export const RELATION_HEADER = ["from", "relationship", "to"];
export const RELATIONSHIPS = [
  "uses",
  "depends_on",
  "conflicts_with",
  "governed_by",
  "derived_from",
  "affects",
  "related_to",
] as const;

function graphRows(tables: Record<string, string[][]>, title: string, header: string[]) {
  if (!Object.hasOwn(tables, title)) return [];
  const data = tables[title];
  if (!Array.isArray(data) || !data.length) throw new Error(`Missing ${title} header.`);
  let end = data.length;
  while (end > 1 && data[end - 1].every((v) => v === "")) end--;
  for (let i = 0; i < end; i++) {
    const cells = data[i];
    if (
      !Array.isArray(cells) ||
      cells.some((v, j) => typeof v !== "string" || (j >= header.length && v !== ""))
    )
      throw new Error(`Invalid cells in ${title} at row ${i + 1}.`);
  }
  if (!header.every((col, i) => col === data[0][i])) throw new Error(`Invalid ${title} header.`);
  return data.slice(1, end);
}

// Match whole phrases, treating punctuation in names like C++ as literal data.
function mentions(text: string, name: string) {
  const phrase = normalize(name);
  const word = /[\p{L}\p{N}_]/u;
  for (let i = text.indexOf(phrase); i >= 0; i = text.indexOf(phrase, i + 1)) {
    if (!word.test(text[i - 1] ?? "") && !word.test(text[i + phrase.length] ?? "")) return true;
  }
  return false;
}

/** Graph links provide retrieval evidence only. History determines which records can participate. */
export function graphContext(
  tables: Record<string, string[][]>,
  allRows: readonly Row[],
  currentIds: ReadonlySet<string>,
  query: string,
  scope?: string,
  seeds: readonly string[] = [],
) {
  const scores = new Map<string, number>();
  const paths = new Map<string, string[]>();
  const known = new Set<string>();
  const allowed = new Set<string>();
  const roots = new Set<string>();
  const requested = scope && normalize(scope);
  const inScope = (area: string) =>
    !requested || normalize(area) === "project" || normalize(area) === requested;
  for (const r of allRows) {
    known.add(r.id);
    if (
      currentIds.has(r.id) &&
      inScope(r.scope) &&
      !["retired", "done", "cancelled"].includes(r.status)
    )
      allowed.add(r.id);
  }

  const text = normalize(query);
  for (const [i, [id, name, aliases, area]] of graphRows(
    tables,
    "Entities",
    ENTITY_HEADER,
  ).entries()) {
    const names = [name, ...(aliases ? aliases.split("|") : [])];
    if (
      !id ||
      !recordIdPattern.test(id) ||
      known.has(id) ||
      !area?.trim() ||
      area.length > 100 ||
      (aliases?.length ?? 0) > 2000 ||
      names.some((label) => !label?.trim() || label.length > 200)
    )
      throw new Error(`Invalid or duplicate entity at Entities row ${i + 2}.`);
    known.add(id);
    if (!inScope(area)) continue;
    allowed.add(id);
    if (names.some((label) => mentions(text, label))) roots.add(id);
  }
  for (const token of query.normalize("NFKC").match(/[\p{L}\p{N}_.-]+/gu) ?? []) {
    const id = known.has(token) ? token : token.replace(/\.+$/, "");
    if (allowed.has(id)) roots.add(id);
  }

  const links = new Map<string, { id: string; step: string }[]>();
  function link(from: string, id: string, step: string) {
    const list = links.get(from) ?? [];
    list.push({ id, step });
    links.set(from, list);
  }
  const rows = graphRows(tables, "Relationships", RELATION_HEADER);
  let graphLinks = 0;
  for (const [i, [from, type, to]] of rows.entries()) {
    if (!known.has(from) || !known.has(to) || from === to || !RELATIONSHIPS.some((t) => t === type))
      throw new Error(`Invalid endpoint or relationship at Relationships row ${i + 2}.`);
    // A known but stale or out-of-scope node must never form a bridge between live records.
    if (!allowed.has(from) || !allowed.has(to)) continue;
    // Count only usable edges touching a current record. An isolated network
    // of entities provides no evidence for the briefing.
    if (currentIds.has(from) || currentIds.has(to)) graphLinks++;
    link(from, to, ` -[${type}]-> ${to}`);
    link(to, from, ` <-[${type}]- ${from}`);
  }

  // Multi-source breadth-first search. Each node is queued once per pass, including in cycles.
  function walk(start: Iterable<string>, weights: number[]) {
    const seen = new Set<string>();
    const queue: { id: string; depth: number; path: string }[] = [];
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
  // A semantic match has its own score. Only contribute new evidence about its neighbors.
  if (seeds.length) walk(seeds, [0, 0.45, 0.3]);
  return { scores, paths, graphLinks };
}
