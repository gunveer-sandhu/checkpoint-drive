import { briefing, briefingSection } from "./brief.js";
import { inspect, normalize } from "./history.js";
import { COLUMNS, TABS, type Kind, type Row } from "./store.js";
import type { Args } from "./tools.js";

type Options = Omit<Args<"resume_project">, "project">;
type Values = string[][][];
const tabs = Object.entries(TABS) as [Kind, string][];

// The order is part of the helper API. Keep internal gaps in each matrix, even
// for a mostly empty G column. The Sheets API may trim trailing empty rows.
export const resumeIndexRanges = Object.freeze(
  tabs.flatMap(([, t]) => [`'${t}'!A1:J1`, `'${t}'!A2:D`, `'${t}'!G2:G`]),
);

export class FullReadRequired extends Error {}

function indexRows(values: Values) {
  if (values.length !== resumeIndexRanges.length)
    throw new Error("Incomplete memory index. Read all seven tabs.");
  const ids = new Set<string>();
  return tabs.flatMap(([kind, title], i) => {
    const [header, rows, links] = values.slice(i * 3, i * 3 + 3);
    if (
      header.length !== 1 ||
      header[0].length !== COLUMNS.length ||
      COLUMNS.some((key, j) => key !== header[0][j])
    )
      throw new Error(`Missing or altered ${title} tab or header.`);
    if (links.length > rows.length) throw new Error(`Orphaned replacement link in ${title}.`);
    return rows.map((cells, j) => {
      const link = links[j] ?? [];
      if (cells.length !== 4 || link.length > 1 || (link.length && typeof link[0] !== "string"))
        throw new Error(`Invalid memory index in ${title} at row ${j + 2}.`);
      const [id, created_at, scope, status] = cells;
      if (ids.has(id))
        throw new FullReadRequired("Duplicate record ID. Compare the complete rows.");
      ids.add(id);
      // Use the same structural and lineage validator as a full read. These
      // required-field sentinels only exist until real values are fetched.
      const row: Row = {
        kind,
        id,
        created_at,
        scope,
        status,
        supersedes: link[0] ?? "",
        text: "?",
        source: "?",
        next_action: kind === "session" ? "?" : "",
        open_questions: "",
      };
      return { row, number: j + 2 };
    });
  });
}

/** Plan a scoped resume. No storage or host dependencies, also bundled with the skill. */
export function planResume(indexValues: Values, options: Options = {}) {
  const snapshot = JSON.stringify(indexValues);
  const args = { project: "", ...options };
  const indexed = indexRows(indexValues);
  const history = inspect(indexed.map(({ row }) => row));
  const scope = args.scope && normalize(args.scope);
  const eligible = (r: Row) =>
    history.visible.has(r.id) &&
    !history.disputed.has(r.id) &&
    (!scope || normalize(r.scope) === "project" || normalize(r.scope) === scope);
  const sessions = history.ordered.filter((r) => r.kind === "session" && eligible(r));
  const handoff = (scope && sessions.find((r) => normalize(r.scope) === scope)) || sessions[0];

  // Every record within a section can affect relevance ranking, but sections
  // never interleave. Defer whole later sections once the page cannot reach them.
  const candidates = indexed.filter(
    ({ row }) =>
      eligible(row) && row.kind !== "session" && !["done", "cancelled"].includes(row.status),
  );
  const counts = [0, 0, 0, 0];
  for (const { row } of candidates) counts[briefingSection(row)]++;
  const pageEnd = (args.offset ?? 0) + (args.limit ?? 20);
  // Graph neighbors may connect across briefing sections even on page one.
  let lastSection = 0;
  let available = counts[0];
  while (lastSection < counts.length - 1 && (options.hybrid || available < pageEnd))
    available += counts[++lastSection];

  // Coalesce adjacent rows without pulling in intermediate historical edits.
  const blocks: { kind: Kind; start: number; rows: Row[] }[] = [];
  for (const { row, number } of indexed) {
    if (!eligible(row) || ["done", "cancelled"].includes(row.status)) continue;
    if (row.kind === "session" ? row !== handoff : briefingSection(row) > lastSection) continue;
    const last = blocks.at(-1);
    if (last?.kind === row.kind && last.start + last.rows.length === number) last.rows.push(row);
    else blocks.push({ kind: row.kind, start: number, rows: [row] });
  }
  const ranges = blocks.map(
    ({ kind, start, rows }) => `'${TABS[kind]}'!A${start}:J${start + rows.length - 1}`,
  );

  function resolveHistory(rowValues: Values, freshIndexValues: Values) {
    // A new successor can invalidate an unchanged selected row. Checking
    // just its own ID or modification time would miss that race.
    if (JSON.stringify(freshIndexValues) !== snapshot)
      throw new FullReadRequired("Memory index changed during resume. Read a fresh snapshot.");
    if (rowValues.length !== blocks.length) throw new Error("Incomplete selected ranges.");
    const loaded = new Map<string, Row>();
    for (const [i, block] of blocks.entries()) {
      const data = rowValues[i];
      if (data.length !== block.rows.length) throw new Error("Incomplete selected rows.");
      for (const [j, expected] of block.rows.entries()) {
        const cells = data[j];
        if (cells.length > COLUMNS.length || cells.some((v) => typeof v !== "string"))
          throw new Error("Invalid selected row. Expected nine literal text fields.");
        const row = { kind: block.kind } as Row;
        COLUMNS.forEach((key, k) => {
          row[key] = cells[k] ?? "";
        });
        for (const key of ["id", "created_at", "scope", "status", "supersedes"] as const)
          if (expected[key] !== row[key])
            throw new FullReadRequired(
              "Selected row changed during resume. Read a fresh snapshot.",
            );
        loaded.set(row.id, row);
      }
    }
    const checked = inspect(indexed.map(({ row }) => loaded.get(row.id) ?? row));
    // Keep all IDs and conflict groups for validation, but never rank index-only rows.
    return { ...checked, ordered: checked.ordered.filter((r) => loaded.has(r.id)) };
  }

  function resolve(rowValues: Values, freshIndexValues: Values) {
    const page = briefing(resolveHistory(rowValues, freshIndexValues), args);
    if (page.total < candidates.length) {
      // A byte cap may end this page early. Preserve its earlier cursor.
      page.next_offset ??= page.total;
      page.total = candidates.length;
    }
    return page;
  }
  return { ranges, resolve, resolveHistory };
}

export async function selectiveResume(
  read: (ranges: readonly string[]) => Promise<Values>,
  options: Options,
) {
  const plan = planResume(await read(resumeIndexRanges), options);
  // One last read of the structural index covers changes between batches.
  const values = await read([...plan.ranges, ...resumeIndexRanges]);
  return plan.resolve(values.slice(0, plan.ranges.length), values.slice(plan.ranges.length));
}
