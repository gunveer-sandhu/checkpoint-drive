import { type History, normalize } from "./history.js";
import { type Row } from "./store.js";
import { type Args } from "./tools.js";

function inScope(r: Row, scope?: string) {
  return !scope || normalize(r.scope) === "project" || normalize(scope) === normalize(r.scope);
}

function searchable(r: Row) {
  return normalize(
    [r.id, r.kind, r.scope, r.text, r.source, r.status, r.next_action, r.open_questions].join(" "),
  );
}

function paginate<T>(all: T[], { offset = 0, limit = 20 }: { offset?: number; limit?: number }) {
  const page: T[] = [];
  let length = 0;
  for (const item of all.slice(offset, offset + limit)) {
    length += JSON.stringify(item).length;
    if (length > 12000 && page.length) break;
    page.push(item);
  }
  const next = offset + page.length;
  return { page, total: all.length, next_offset: next < all.length ? next : null };
}

export function search(h: History, args: Args<"recall">) {
  const terms = args.query ? normalize(args.query).split(" ") : [];
  const hits = h.ordered
    .filter((row) => {
      if (!args.include_history && !h.visible.has(row.id)) return false;
      if (
        (args.id && row.id !== args.id) ||
        (args.kind && row.kind !== args.kind) ||
        !inScope(row, args.scope)
      )
        return false;
      const text = searchable(row);
      return terms.every((t) => text.includes(t));
    })
    .map((row) => ({
      ...row,
      current: h.visible.has(row.id) && !h.disputed.has(row.id),
      conflict: h.disputed.has(row.id),
      replaced_by: h.children.get(row.id) ?? [],
    }));
  const { page, ...cursor } = paginate(hits, args);
  return { records: page, ...cursor };
}

function compact(row: Row) {
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== ""));
}

// The section depends solely on fields in the compact structural index.
export function briefingSection(r: Row) {
  if (r.status === "proposed" || r.status === "unverified") return 2;
  if (r.kind === "decision" || r.kind === "constraint") return 0;
  if (r.kind === "task") return 1;
  return 3;
}

export function briefing(
  h: History,
  args: Args<"resume_project">,
  rank?: ReadonlyMap<string, number>,
) {
  const scoped = h.ordered.filter((r) => h.visible.has(r.id) && inScope(r, args.scope));
  const checkpoints = scoped.filter((r) => r.kind === "session");
  const checkpoint =
    (args.scope && checkpoints.find((r) => normalize(r.scope) === normalize(args.scope!))) ||
    checkpoints[0];
  const terms = new Set(
    normalize(args.task ?? checkpoint?.next_action ?? "").match(/[\p{L}\p{N}]+/gu) ?? [],
  );
  const sections = ["apply", "open_tasks", "pending", "context"] as const;
  const groups: Record<(typeof sections)[number], ReturnType<typeof compact>[]> = {
    apply: [],
    open_tasks: [],
    pending: [],
    context: [],
  };
  const candidates = scoped.flatMap((r) => {
    if (r.kind === "session" || h.disputed.has(r.id) || ["done", "cancelled"].includes(r.status))
      return [];
    const section = briefingSection(r);
    const haystack = rank ? "" : searchable(r);
    const score =
      rank?.get(r.id) ?? [...terms].reduce((sum, t) => sum + Number(haystack.includes(t)), 0);
    return [{ section, score, row: compact(r) }];
  });
  // Rank only inside a section. Keyword misses cannot demote policy below background notes.
  candidates.sort((a, b) => a.section - b.section || b.score - a.score);
  const { page, ...cursor } = paginate(candidates, args);
  for (const { section, row } of page) groups[sections[section]].push(row);
  const conflicts = h.conflicts
    .filter((group) => inScope(group[0], args.scope))
    .map((group) => group.map((r) => r.id));
  return {
    checkpoint: checkpoint ? compact(checkpoint) : null,
    ...groups,
    conflicts,
    ...cursor,
    ...(conflicts.length
      ? { warning: "Conflicting replacements withheld. Recall these IDs before relying on them." }
      : {}),
  };
}
