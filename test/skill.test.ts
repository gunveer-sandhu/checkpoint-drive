import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { briefing } from "../src/brief.js";
import { inspect } from "../src/history.js";
import { COLUMNS, TABS, type Row } from "../src/store.js";

type Tabs = Record<string, string[][]>;
const sections = ["apply", "open_tasks", "pending", "context"] as const;
type Brief = Pick<
  ReturnType<typeof briefing>,
  (typeof sections)[number] | "checkpoint" | "conflicts"
>;
type Resolve = (tabs: Tabs, options?: { scope?: string }) => Brief;
let resolveMemory: Resolve;
let root: string;

// Load only what users copy into their skills directory. Relative imports back
// into the repository, its build output, or its node_modules must not be needed.
before(async () => {
  root = await mkdtemp(join(tmpdir(), "checkpoint-skill-"));
  const install = join(root, "checkpoint-drive");
  await cp(new URL("../skills/checkpoint-drive/", import.meta.url), install, { recursive: true });
  const moduleURL = pathToFileURL(join(install, "scripts", "resolve.mjs")).href;
  ({ resolveMemory } = (await import(moduleURL)) as { resolveMemory: Resolve });
});

after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

function tabs(rows: Row[]): Tabs {
  const result: Tabs = {};
  for (const title of Object.values(TABS)) result[title] = [[...COLUMNS]];
  for (const row of rows) result[TABS[row.kind]].push(COLUMNS.map((column) => row[column]));
  return result;
}

function row(
  id: string,
  kind: Row["kind"],
  status: string,
  text: string,
  extra: Partial<Row> = {},
): Row {
  return {
    id,
    kind,
    status,
    text,
    created_at: "2026-06-01T00:00:00Z",
    scope: "project",
    source: "Fictional observatory review",
    supersedes: "",
    next_action: "",
    open_questions: "",
    ...extra,
  };
}

// Compare membership and content independently of the CLI's keyword ranking.
function parity(rows: Row[], scope?: string) {
  const expected = briefing(inspect(rows), { project: "Observatory", scope });
  assert.equal(expected.next_offset, null);
  const actual = resolveMemory(tabs(rows), { scope });
  const items = (records: Brief["apply"]) => records.map(({ id, text }) => [id, text]).sort();
  for (const section of sections) {
    assert.deepEqual(items(actual[section]), items(expected[section]), section);
  }
  const handoff = (b: Brief) => b.checkpoint && [b.checkpoint.id, b.checkpoint.text];
  assert.deepEqual(handoff(actual), handoff(expected));
  const conflicts = (b: Brief) => b.conflicts.map((ids) => [...ids].sort()).sort();
  assert.deepEqual(conflicts(actual), conflicts(expected));
  return actual;
}

const old = row("D1", "decision", "accepted", "Publish on Tuesday.");
const current = row("D2", "decision", "accepted", "Publish on Thursday.", { supersedes: old.id });
const scoped = row("S2", "session", "checkpoint", "Report drafted.", {
  scope: "reports",
  created_at: "2026-06-02T00:00:00Z",
  next_action: "Review the report.",
});
const fixture = [
  current,
  old, // Sheet sorting must not reactivate the older decision.
  row("D3", "decision", "proposed", "Add a PDF edition.", { scope: "reports" }),
  row("C1", "constraint", "active", "Remove personal details."),
  row("C2", "constraint", "active", "Keep receipts.", { scope: "billing" }),
  row("T1", "task", "in_progress", "Review charts.", { scope: "reports" }),
  row("T2", "task", "done", "Upload complete."),
  row("F1", "fact", "unverified", "Estimated readership is 400."),
  row("L1", "lesson", "observed", "Caption charts for mobile."),
  row("R1", "source", "active", "Observatory handbook."),
  scoped,
  row("S1", "session", "checkpoint", "Collecting data.", {
    scope: "reports",
    next_action: "Draft a report.",
  }),
  row("S3", "session", "checkpoint", "Site refreshed.", {
    created_at: "2026-06-03T00:00:00Z",
    next_action: "Check links.",
  }),
];

test("isolated skill selects the current decision and latest applicable handoff", () => {
  const all = parity(fixture);
  assert.equal(all.checkpoint?.id, "S3");
  const reports = parity(fixture, "REPORTS");
  assert.deepEqual(reports.apply.map((r) => r.id).sort(), ["C1", "D2"]);
  assert.deepEqual(reports.pending.map((r) => r.id).sort(), ["D3", "F1"]);
  assert.deepEqual(
    reports.open_tasks.map((r) => r.id),
    ["T1"],
  );
  assert.equal(reports.checkpoint?.id, "S2");
  assert.equal(parity(fixture, "billing").checkpoint?.id, "S3");
  assert.equal(parity([]).checkpoint, null);
});

test("competing replacement branches remain withheld until one is retired", () => {
  const branch = row("D4", "decision", "accepted", "Publish on Friday.", { supersedes: old.id });
  const edit = row("D5", "decision", "accepted", "Publish each Monday.", {
    supersedes: current.id,
  });
  const rows = [old, current, branch, edit];
  const conflict = parity(rows);
  assert.deepEqual(conflict.apply, []);
  assert.deepEqual([...conflict.conflicts[0]].sort(), ["D4", "D5"]);
  const withdrawn = row("D6", "decision", "retired", "Withdraw Friday.", { supersedes: branch.id });
  const fixed = parity([...rows, withdrawn]);
  assert.deepEqual(
    fixed.apply.map((r) => r.id),
    ["D5"],
  );
  assert.deepEqual(fixed.conflicts, []);
});

test("missing tabs, altered headers and extra cells cannot yield a partial briefing", () => {
  const missing = tabs(fixture);
  delete missing.Constraints;
  const reordered = tabs(fixture);
  reordered.Facts[0].reverse();
  const extra = tabs(fixture);
  extra.Decisions[1].push("unexpected field");
  for (const input of [missing, reordered, extra]) assert.throws(() => resolveMemory(input));
});

test("skill and CLI reject broken history and tentative overrides of accepted decisions", () => {
  for (const rows of [
    [current],
    [old, { ...current, scope: "other" }],
    [old, { ...current, kind: "constraint" as const, status: "active" }],
    [old, { ...current, status: "proposed" }],
    [old, { ...old, text: "Conflicting reuse of an ID." }],
    [{ ...old, supersedes: current.id }, current],
  ]) {
    assert.throws(() => inspect(rows));
    assert.throws(() => resolveMemory(tabs(rows)));
  }
});

test("isolated resolver rejects invalid timestamps, non-literal cells and impossible dates", () => {
  for (const created_at of [
    "invalid",
    "2025-02-29T10:00:00Z",
    "2026-11-10T24:00:00Z",
    "2026-11-10T00:00:00",
  ]) {
    assert.throws(() => resolveMemory(tabs([{ ...old, created_at }])));
  }
  assert.equal(
    resolveMemory(tabs([{ ...old, created_at: "2024-02-29T23:59:59.999Z" }])).apply.length,
    1,
  );
  const invalid = tabs([old]);
  (invalid.Decisions[1] as unknown[])[4] = 42;
  assert.throws(() => resolveMemory(invalid));
});

test("history search and setup are present in a skill-only installation", async () => {
  const { recallMemory, initializeTabs } = await import(
    pathToFileURL(join(root, "checkpoint-drive", "scripts", "resolve.mjs")).href
  );
  const data = tabs([old, current]);
  const prior = recallMemory(data, { include_history: true, id: old.id }).records;
  assert.equal(prior.length, 1);
  assert.equal(prior[0].current, false);
  assert.deepEqual(prior[0].replaced_by, [current.id]);
  assert.equal(recallMemory(data, { id: old.id }).records.length, 0);
  const { requests } = initializeTabs(2);
  const titles = requests
    .map(
      (r: {
        addSheet?: { properties: { title: string } };
        updateSheetProperties?: { properties: { title: string } };
      }) => (r.addSheet ?? r.updateSheetProperties)?.properties.title,
    )
    .filter(Boolean);
  assert.deepEqual(titles, Object.values(TABS));
});

test("the installed migration planner accepts preformatted trailing rows but rejects interior gaps", async () => {
  const { trimGridPadding, planMigration, planCheckpoint, planResume, resumeIndexRanges } =
    await import(pathToFileURL(join(root, "checkpoint-drive", "scripts", "resolve.mjs")).href);
  assert.equal(typeof planCheckpoint, "function");
  assert.equal(typeof planResume, "function");
  assert.equal(resumeIndexRanges.length, 21);
  const data = tabs([old]);
  const before = resolveMemory(data);
  for (const values of Object.values(data)) {
    for (const row of values) row.push("");
    while (values.length < 50) values.push(Array(10).fill(""));
  }
  const original = structuredClone(data);
  assert.deepEqual(resolveMemory(trimGridPadding(data)), before);
  const candidate = {
    kind: "fact",
    key: "trial",
    text: "A simulated trial.",
    status: "confirmed",
    doc_id: "example",
    locator: "Results, paragraph 2",
  };
  assert.equal(planMigration(trimGridPadding(data), [candidate]).append.length, 1);
  assert.deepEqual(data, original);
  data.Decisions.splice(1, 0, []);
  assert.throws(() => planMigration(trimGridPadding(data), [candidate]), /Invalid memory row/);
  data.Decisions.splice(1, 1);
  data.Facts.at(-1)![9] = "stray";
  assert.throws(() => planMigration(trimGridPadding(data), [candidate]), /Invalid memory row/);
});
