import assert from "node:assert/strict";
import test from "node:test";
import { briefing } from "../src/brief.js";
import { ConnectorStore } from "../src/connector-store.js";
import { GoogleStore } from "../src/google-store.js";
import { inspect } from "../src/history.js";
import { Memory } from "../src/memory.js";
import { planResume, resumeIndexRanges } from "../src/selection.js";
import { COLUMNS, TABS, type Row, type Store } from "../src/store.js";

const project = {
  id: "fictional",
  name: "Atlas",
  url: "https://docs.google.com/spreadsheets/d/fictional/edit",
};
const file = {
  ...project,
  name: "PCK Memory — Atlas",
  mimeType: "application/vnd.google-apps.spreadsheet",
};
function decision(id: string, supersedes = "", more: Partial<Row> = {}): Row {
  return {
    id,
    kind: "decision",
    created_at: "2026-12-01T12:00:00Z",
    status: "accepted",
    text: "Use " + id,
    source: "Review",
    scope: "project",
    supersedes,
    next_action: "",
    open_questions: "",
    ...more,
  };
}
function session(id: string, scope: string): Row {
  return decision(id, "", {
    kind: "session",
    status: "checkpoint",
    next_action: "Review " + id,
    scope,
  });
}
const history = [
  decision("D2", "D1"),
  decision("D1"),
  decision("D3", "", { scope: "billing" }),
  decision("D4", "", { scope: "report", status: "proposed" }),
  decision("T1", "", { kind: "task", status: "done" }),
  decision("T2", "", { kind: "task", status: "blocked" }),
  decision("C1", "", { kind: "constraint", status: "active" }),
  session("S1", "report"),
  session("S2", "report"),
  session("S3", "project"),
];
type Tables = Record<string, string[][]>;
function fixture(rows: Row[]) {
  const data: Tables = Object.fromEntries(Object.values(TABS).map((t) => [t, [[...COLUMNS]]]));
  for (const r of rows) data[TABS[r.kind]].push(COLUMNS.map((k) => r[k]));
  return data;
}
function portion(tables: Tables, range: string) {
  const [, title, from, first, to, last] = /^'(\w+)'!([A-Z])(\d+):([A-Z])(\d*)$/.exec(range)!;
  const startRow = Number(first) - 1;
  const startColumn = from.charCodeAt(0) - 65;
  const values = tables[title].slice(startRow, Number(last || 2000)).map((row) => {
    const cells = row.slice(startColumn, to.charCodeAt(0) - 64);
    while (cells.length && !cells.at(-1)) cells.pop();
    return cells;
  });
  while (values.length && !values.at(-1)!.length) values.pop();
  return { title, startRow, startColumn, values };
}
const matrix = (tabs: Tables, ranges: readonly string[]) =>
  ranges.map((range) => portion(tabs, range).values);

test("scoped read retains global policy, pending items and correct handoff across pages", () => {
  const data = fixture(history);
  const index = matrix(data, resumeIndexRanges);
  for (const scope of ["REPORT", "billing", "other", undefined]) {
    for (const offset of [0, 1, 3, 10]) {
      const args = { scope, task: "billing", limit: 2, offset };
      const plan = planResume(index, args);
      const bodies = matrix(data, plan.ranges);
      assert.deepEqual(
        plan.resolve(bodies, index),
        briefing(inspect(history), { project: "", ...args }),
      );
      if (scope === "REPORT" && offset >= 3) {
        assert.deepEqual(
          bodies.flat().map((c) => c[0]),
          ["D2", "D4", "C1", "T2", "S2"],
        );
      }
    }
  }
});

test("replacement forks remain withheld, even across a closed branch. A retirement resolves the fork", () => {
  const fork = [decision("D1"), decision("D2", "D1"), decision("D3", "D1")];
  for (const rows of [
    fork,
    [...fork, decision("D4", "D3", { status: "retired" })],
    fork.map((r) => ({ ...r, kind: "task" as const, status: r.id === "D2" ? "done" : "planned" })),
  ]) {
    const data = fixture(rows);
    const index = matrix(data, resumeIndexRanges);
    const plan = planResume(index);
    const actual = plan.resolve(matrix(data, plan.ranges), index);
    assert.deepEqual(actual, briefing(inspect(rows), { project: "" }));
    assert.equal(plan.ranges.length, rows.length === 4 ? 1 : 0);
  }
});

test("invalid, missing or changed metadata and incomplete or shifted payloads never yield guidance", () => {
  const data = fixture(history);
  const index = matrix(data, resumeIndexRanges);
  const plan = planResume(index);
  const bodies = matrix(data, plan.ranges);
  assert.throws(() => planResume(index.slice(1)), /Incomplete/);
  const edited = structuredClone(index);
  edited[0][0].push("extra");
  assert.throws(() => planResume(edited), /header/);
  const broken = structuredClone(index);
  broken[2][0][0] = "missing";
  assert.throws(() => planResume(broken), /replacement link/);
  assert.throws(() => plan.resolve(bodies, broken), /changed/);
  assert.throws(() => plan.resolve(bodies.slice(1), index), /Incomplete/);
  const drifted = structuredClone(bodies);
  drifted[0][0][0] = "D0";
  assert.throws(() => plan.resolve(drifted, index), /changed/);
  bodies[0][0][4] = "";
  assert.throws(() => plan.resolve(bodies, index), /Missing required/);
});

test("resume refreshes a changed index or duplicate ID with one full read. Writes and recalls use full reads", async () => {
  let rows = [decision("D1")],
    calls = 0,
    full = 0;
  const store: Store = {
    async listProjects() {
      return [project];
    },
    async read() {
      full++;
      return rows;
    },
    async readRanges(_, ranges) {
      if (++calls === 2) rows.push(decision("D2", "D1"));
      return matrix(fixture(rows), ranges);
    },
    async append(_, row) {
      rows.push(row);
    },
    async createProject() {
      throw new Error();
    },
  };
  const memory = new Memory(store);
  const result = await memory.run("resume_project", { project: "Atlas" });
  assert.ok("apply" in result && result.apply[0].id === "D2");
  assert.deepEqual([calls, full], [2, 1]);
  await memory.run("recall", { project: "Atlas", include_history: true });
  await memory.run("checkpoint", {
    project: "Atlas",
    summary: "Draft ready.",
    next_action: "Review.",
  });
  assert.deepEqual([calls, full], [2, 4]);
  rows.push({ ...rows[0], text: "contradiction" });
  await assert.rejects(memory.run("resume_project", { project: "Atlas" }), /Conflicting/);
  assert.deepEqual([calls, full], [3, 5]);
});

const many = Array.from({ length: 1000 }, (_, i) =>
  decision("D" + i, i ? "D" + (i - 1) : "", {
    text: `Revision ${i} ${"background ".repeat(100).trim()}`,
  }),
);
test("Google resume transfers just one decision body in 1,000 revisions and rechecks structural data", async () => {
  const tabs = fixture(many);
  const calls: string[][] = [];
  let transferred = 0;
  const google = new GoogleStore(
    async () => "test",
    async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/drive/v3/files") return Response.json({ files: [file] });
      const ranges = url.searchParams.getAll("ranges");
      calls.push(ranges);
      const body = {
        spreadsheetId: project.id,
        valueRanges: ranges.map((range) => {
          const values = portion(tabs, range).values;
          return {
            range: range.replaceAll("'", "").replace(/:(D|G)$/, "$&2000"),
            ...(values.length && { values }),
          };
        }),
      };
      transferred += Buffer.byteLength(JSON.stringify(body));
      return Response.json(body);
    },
  );
  const result = await new Memory(google).run("resume_project", { project: "Atlas" });
  assert.deepEqual(result, { project, ...briefing(inspect(many), { project: "" }) });
  assert.deepEqual(calls, [resumeIndexRanges, ["'Decisions'!A1001:J1001", ...resumeIndexRanges]]);
  assert.ok(transferred < Buffer.byteLength(JSON.stringify(tabs)) / 5);
});

test("Google rejects same-tab misalignment and missing results", async () => {
  for (const valueRanges of [[], [{ range: "'Decisions'!A3:D20", values: [] }]]) {
    const google = new GoogleStore(
      async () => "test",
      async () => Response.json({ spreadsheetId: project.id, valueRanges }),
    );
    await assert.rejects(google.readRanges(project, ["'Decisions'!A2:D"]));
  }
});

test("opt-in host reads bounded ranges, preserving sparse links after blank chunks without copying unrelated text", async () => {
  const { createDriveRelay } = await import(
    new URL("../integrations/drive-relay.mjs", import.meta.url).href
  );
  const rows = Array.from({ length: 1000 }, (_, i) =>
    decision("D" + i, i === 999 ? "D0" : "", { scope: i === 0 || i === 999 ? "project" : "other" }),
  );
  const data = fixture(rows);
  const titles = Object.keys(data);
  const meta = titles.map((title, sheetId) => ({
    properties: { title, sheetId, gridProperties: { rowCount: 1200 } },
  }));
  const called: string[] = [];
  const relay = createDriveRelay(
    {
      async search() {
        return { files: [file] };
      },
      async metadata() {
        return { spreadsheetId: project.id, sheets: meta };
      },
      async cells(spreadsheetId: string, ranges: string[]) {
        const sheets = new Map<
          string,
          { properties: (typeof meta)[0]["properties"]; data: unknown[] }
        >();
        for (const range of ranges) {
          called.push(range);
          const { title, startRow, startColumn, values } = portion(data, range);
          const sheet = sheets.get(title) ?? {
            properties: meta[titles.indexOf(title)].properties,
            data: [] as unknown[],
          };
          sheet.data.unshift({
            startColumn,
            startRow,
            rowData: values.map((r) => ({
              values: r.map((stringValue) => ({ userEnteredValue: { stringValue } })),
            })),
          });
          sheets.set(title, sheet);
        }
        return { spreadsheetId, sheets: [...sheets.values()].reverse() };
      },
    },
    { readOnly: true },
  );
  const store = new ConnectorStore((method, args) => relay({ method, args }), undefined, true);
  const response = await new Memory(store).run("resume_project", {
    project: "Atlas",
    scope: "project",
  });
  assert.deepEqual(response, {
    project,
    ...briefing(inspect(rows), { project: "", scope: "project" }),
  });
  assert.deepEqual(
    called.filter((r) => /!A(?!1:)\d+:J/.test(r)),
    ["'Decisions'!A1001:J1001"],
  );
  assert.ok(called.includes("'Decisions'!G502:G1001"));
  await assert.rejects(store.append(project, decision("D1001")), /Read this project/);
});

test("a policy page defers large live background sections and preserves byte-limited cursors", () => {
  const rows = [
    ...Array.from({ length: 25 }, (_, i) =>
      decision("R" + i, "", { text: "R" + i + " " + "long ".repeat(300).trim() }),
    ),
    ...Array.from({ length: 250 }, (_, i) =>
      decision("F" + i, "", { kind: "fact", status: "confirmed" }),
    ),
    session("S-1", "project"),
  ];
  const data = fixture(rows);
  const index = matrix(data, resumeIndexRanges);
  for (const offset of [0, 5, 20, 25, 125, 275]) {
    const args = { task: "F45", offset, limit: 20 };
    const plan = planResume(index, args);
    const actual = plan.resolve(matrix(data, plan.ranges), index);
    assert.deepEqual(actual, briefing(inspect(rows), { project: "", ...args }));
    if (offset <= 5) {
      assert.ok(!plan.ranges.some((r) => r.includes("Facts")));
      assert.equal(actual.total, 275);
      assert.ok(actual.next_offset && actual.next_offset < offset + 20);
    }
  }
});
