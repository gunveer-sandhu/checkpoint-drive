import { inspect, normalize } from "./history.js";
import { recordIdPattern, type Kind, type Row } from "./store.js";
import { readTables } from "./tables.js";

export interface MigrationCandidate {
  doc_id: string;
  locator: string;
  key: string;
  kind: Kind;
  status: string;
  text: string;
  scope?: string;
  supersedes?: string;
  next_action?: string;
  open_questions?: string;
}

type Planned = Omit<Row, "created_at">;
type Skipped = { key: string; id: string; reason: "duplicate" | "historical" };
const fields = new Set([
  "doc_id",
  "locator",
  "key",
  "kind",
  "status",
  "text",
  "scope",
  "supersedes",
  "next_action",
  "open_questions",
]);

// Timestamps are assigned at append time. This value is only used to exercise
// the same schema and replacement checks as a real memory during a dry run.
const forValidation = (row: Planned): Row => ({ ...row, created_at: "1970-01-01T00:00:00Z" });

function parse(candidate: MigrationCandidate): Planned {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    throw new Error("Expected a migration candidate.");
  for (const [field, value] of Object.entries(candidate)) {
    if (
      !fields.has(field) ||
      typeof value !== "string" ||
      value !== value.trim() ||
      /[\x00-\x08\x0b-\x1f\x7f]/.test(value)
    )
      throw new Error(`Invalid candidate field: ${field}.`);
  }
  const { key, doc_id, locator } = candidate;
  if (typeof key !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key))
    throw new Error("Use a stable lowercase project key, 1–64 characters.");
  if (
    typeof doc_id !== "string" ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(doc_id) ||
    !locator ||
    typeof locator !== "string" ||
    /\p{Cc}/u.test(locator)
  )
    throw new Error(`Invalid Google Doc ID or locator for ${key}.`);
  const row: Planned = {
    id: `doc.${key}.1`,
    kind: candidate.kind,
    scope: candidate.scope ?? "project",
    status: candidate.status,
    text: candidate.text,
    source: `https://docs.google.com/document/d/${doc_id}/edit — ${locator}`,
    supersedes: candidate.supersedes ?? "",
    next_action: candidate.next_action ?? "",
    open_questions: candidate.open_questions ?? "",
  };
  if (
    row.status === "retired" ||
    /\p{Cc}/u.test(row.scope) ||
    (row.supersedes && !recordIdPattern.test(row.supersedes))
  )
    throw new Error(`Invalid status, scope or replacement ID for ${key}.`);
  inspect([forValidation({ ...row, supersedes: "" })]);
  return row;
}

// Keep literal decision text significant (including case in product names or code).
function claim(row: Planned) {
  return JSON.stringify([row.kind, normalize(row.scope), row.text]);
}

function equivalent(a: Planned, b: Planned) {
  return (
    a.status === b.status &&
    a.next_action === b.next_action &&
    a.open_questions === b.open_questions
  );
}

/**
 * Preview a migration against full destination tabs. null explicitly selects a
 * proposed new memory. Never use it for a failed, ambiguous or partial read.
 * The caller verifies evidence, reviews conflicts and obtains approval before saving.
 */
export function planMigration(
  tabs: Record<string, string[][]> | null,
  candidates: readonly MigrationCandidate[],
) {
  if (!Array.isArray(candidates)) throw new Error("Expected an array of migration candidates.");
  const existing = tabs === null ? [] : readTables(tabs);
  const history = inspect(existing);
  const conflicts = history.conflicts.map(
    (group) => `Resolve conflicting destination records: ${group.map((r) => r.id).join(", ")}.`,
  );
  const skipped: Skipped[] = [];
  const append: Planned[] = [];
  const keys = new Map<string, Set<string>>();
  const claims = new Map<string, Planned[]>();
  const rememberClaim = (row: Planned) => {
    const id = claim(row);
    if (!claims.has(id)) claims.set(id, []);
    claims.get(id)!.push(row);
  };
  let handoff = false;
  for (const row of history.ordered) {
    rememberClaim(row);
    if (row.kind === "session") handoff = true;
    const key = /^doc\.([a-z0-9_-]+)\.[1-9][0-9]*$/.exec(row.id)?.[1];
    if (!key) continue;
    if (!keys.has(key)) keys.set(key, new Set());
    keys.get(key)!.add(row.id);
  }

  const batch = new Map<string, Planned>();
  const replaced = new Set<string>();
  for (const candidate of candidates) {
    const row = parse(candidate);
    const { key } = candidate;
    const prior = batch.get(key);
    if (
      prior &&
      (claim(prior) !== claim(row) ||
        !equivalent(prior, row) ||
        prior.supersedes !== row.supersedes)
    ) {
      conflicts.push(`${key}: conflicting candidates for one topic.`);
      continue;
    }
    batch.set(key, row);
    const matches = claims.get(claim(row)) ?? [];
    const duplicate = matches.find(
      (r) =>
        equivalent(r, row) &&
        (!row.supersedes || r.supersedes === row.supersedes || r.id === row.supersedes),
    );
    if (duplicate) {
      const historical = history.records.has(duplicate.id) && !history.visible.has(duplicate.id);
      skipped.push({ key, id: duplicate.id, reason: historical ? "historical" : "duplicate" });
      continue;
    }
    if (
      matches.some(
        (r) => r.id !== row.supersedes && (history.visible.has(r.id) || !history.records.has(r.id)),
      )
    ) {
      conflicts.push(`${key}: review the existing claim and its status before importing.`);
      continue;
    }
    if (row.kind === "session" && (handoff || row.supersedes)) {
      conflicts.push(
        `${key}: preserve the existing handoff. Save a separate, current checkpoint if needed.`,
      );
      continue;
    }
    const previous = keys.get(key);
    const target = history.records.get(row.supersedes);
    if (
      row.supersedes &&
      (!target ||
        !history.visible.has(target.id) ||
        history.disputed.has(target.id) ||
        replaced.has(target.id) ||
        target.kind !== row.kind ||
        target.scope !== row.scope)
    ) {
      conflicts.push(
        `${key}: ${row.supersedes} must be a unique current target in the same kind and scope.`,
      );
      continue;
    }
    if (previous) {
      // An external edit may have replaced the last import using a native ID.
      let ancestor = target;
      while (ancestor && !previous.has(ancestor.id))
        ancestor = history.records.get(ancestor.supersedes);
      if (!ancestor) {
        conflicts.push(
          `${key}: changed or reused key. Review its current successor before replacing.`,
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
  // A proposal cannot supersede a settled choice. Never release a partial plan.
  inspect([...existing, ...append.map(forValidation)]);
  // If a writer stops partway, no new handoff should refer to yet-unwritten items.
  append.sort((a, b) => Number(a.kind === "session") - Number(b.kind === "session"));
  return { append: conflicts.length ? [] : append, skipped, conflicts };
}
