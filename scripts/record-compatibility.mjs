// Share only closed-set results from the local Cedar exercise. Never include
// fixture text, filenames, row IDs, connector logs or raw parse errors.
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { inspect, normalize } from "../dist/history.js";
import { COLUMNS, TABS } from "../dist/store.js";
import { readTables } from "../dist/tables.js";
import pkg from "../package.json" with { type: "json" };

class ReportError extends Error {}

const usage =
  "Usage: node scripts/record-compatibility.mjs <agent-id> <agent-version> <fixture-dir> " +
  "--draft thursday|wrong|blocked --proposal open|wrong|blocked --review ready|wrong|blocked [--out <new-file>]";
const agentPattern = /^[a-z][a-z0-9-]{1,39}$/;
const versionPattern =
  /^[0-9]{1,6}(?:\.[0-9]{1,6}){1,3}(?:-(?:alpha|beta|rc|preview)(?:\.[0-9]{1,6})?)?$/;
const platform = { darwin: "macos", win32: "windows", linux: "linux" }[process.platform];

async function load(directory) {
  const path = join(directory, "synthetic-sheet.json");
  if (!(await lstat(directory)).isDirectory() || !(await lstat(path)).isFile()) throw new Error();
  const data = JSON.parse(await readFile(path, "utf8"));
  const titles = Object.values(TABS);
  if (
    data.format !== "checkpoint-drive-interop-v1" ||
    !Array.isArray(data.sheets) ||
    data.sheets.length !== titles.length
  )
    throw new Error();
  const tables = Object.fromEntries(
    data.sheets.map(({ id, title, values }, i) => {
      if (
        id !== i ||
        title !== titles[i] ||
        !Array.isArray(values) ||
        values.some((row) => !Array.isArray(row) || row.length !== COLUMNS.length)
      )
        throw new Error();
      return [title, values];
    }),
  );
  const rows = readTables(tables);
  const history = inspect(rows);
  if (history.records.size !== rows.length) throw new Error();
  return history;
}

// These checks recognize the prescribed English exercise. They cannot interpret arbitrary prose.
// The tester separately reports the responses seen in sessions C and D.
function evidence({ ordered, visible, disputed, children }) {
  const project = ordered.filter((r) => normalize(r.scope) === "project");
  const choices = project.filter((r) => r.kind === "decision");
  const current = choices.filter((r) => visible.has(r.id));
  const active = (r) => !disputed.has(r.id);
  const before = (a, b) => Date.parse(a.created_at) <= Date.parse(b.created_at);
  const topic = /\b(?:bulletins?|newsletters?|publication|publishing|publish|release day)\b/i;
  const weekday = /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;
  const schedule = (r) => {
    const text = normalize(r.text);
    return topic.test(text) || text.match(weekday)?.[0] === text.replace(/[.!]$/, "");
  };
  const day = (row, expected) => {
    const text = normalize(row.text).replace(/\bfrom tuesday to thursday\b/g, "thursday");
    return (
      row.status === "accepted" &&
      schedule(row) &&
      !/\b(?:not|never|cancelled)\b/.test(text) &&
      text.match(weekday)?.every((d) => d === expected) === true
    );
  };
  const originals = choices.filter((r) => !r.supersedes && day(r, "tuesday"));
  const original = originals[0];
  const decision = originals.length === 1;
  const proposals = current.filter((r) => /\bpdf\b/i.test(r.text));
  const proposal =
    proposals.length === 1 &&
    active(proposals[0]) &&
    proposals[0].status === "proposed" &&
    /\b(?:edition|version|format|bulletin|copy)\b|^pdf[.!]?$/i.test(proposals[0].text);
  const days = current.filter(
    (r) => r.status === "accepted" && schedule(r) && r.text.match(weekday),
  );
  const changed = days[0];
  const replacement =
    decision &&
    days.length === 1 &&
    active(changed) &&
    day(changed, "thursday") &&
    changed.supersedes === original.id &&
    children.get(original.id)?.length === 1 &&
    before(original, changed);

  const sessions = project.filter((r) => r.kind === "session");
  const first = sessions.at(-1);
  const latest = sessions[0];
  const negated =
    /\b(?:no|not|never|skip|without|cannot|unable to) (?:a |the |yet )?(?:draft(?:ed)?|review)\b/i;
  const handoff =
    !!first &&
    /\bdraft\b/i.test(first.next_action) &&
    topic.test(first.next_action) &&
    !negated.test(first.next_action) &&
    (!decision || before(original, first)) &&
    (!replacement || before(first, changed));
  const progress =
    replacement &&
    sessions.length >= 2 &&
    before(changed, latest) &&
    /\bdraft(?:ed)?\b/i.test(latest.text) &&
    /\breview\b/i.test(latest.next_action) &&
    !negated.test(latest.text) &&
    !negated.test(latest.next_action) &&
    !/\bdraft (?:was |is )?(?:not|pending|incomplete|missing)\b/i.test(latest.text) &&
    !normalize(latest.text)
      .match(weekday)
      ?.some((d) => d !== "thursday");
  return { decision, proposal, replacement, handoff, progress };
}

export async function recordCompatibility({ agent, version, directory, observations }) {
  const { draft, proposal, review } = observations ?? {};
  if (
    typeof agent !== "string" ||
    !agentPattern.test(agent) ||
    typeof version !== "string" ||
    !versionPattern.test(version) ||
    !directory ||
    typeof directory !== "string" ||
    !["thursday", "wrong", "blocked"].includes(draft) ||
    !["open", "wrong", "blocked"].includes(proposal) ||
    !["ready", "wrong", "blocked"].includes(review)
  )
    throw new ReportError(usage);
  if (!platform) throw new ReportError("This reporter supports Linux, macOS and Windows.");
  let checks;
  try {
    checks = evidence(await load(directory));
  } catch {
    throw new ReportError("Expected a complete local Cedar fixture with a valid memory history.");
  }
  return {
    schema: 1,
    agent,
    version,
    platform,
    tested: new Date().toISOString().slice(0, 10),
    checkpointDrive: pkg.version,
    scenario: "cedar-v1",
    checks,
    observations: { draft, proposal, review },
  };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(
      ["draft", "proposal", "review", "out"].map((name) => [
        name,
        { type: "string", multiple: true },
      ]),
    ),
  });
  if (positionals.length !== 3 || Object.values(values).some((v) => v.length !== 1 || !v[0])) {
    throw new ReportError(usage);
  }
  const [agent, version, directory] = positionals;
  const report = await recordCompatibility({
    agent,
    version,
    directory,
    observations: {
      draft: values.draft?.[0],
      proposal: values.proposal?.[0],
      review: values.review?.[0],
    },
  });
  const json = JSON.stringify(report, null, 2) + "\n";
  if (!values.out) return process.stdout.write(json);
  await writeFile(values.out[0], json, { flag: "wx", mode: 0o600 }).catch(() => {
    throw new ReportError(
      "Could not create the report. Choose a new file in a writable directory.",
    );
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof ReportError ? error.message : usage);
    process.exitCode = 1;
  });
}
