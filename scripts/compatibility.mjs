// The PR gate also runs from the base revision in a temporary directory.
// Keep validation dependency-free. Never import a contributor's report as code.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

const root = "compatibility/reports";
const repo = "https://github.com/gunveer-sandhu/checkpoint-drive";
const start = "<!-- compatibility:start -->";
const end = "<!-- compatibility:end -->";
const version = /^[0-9]{1,6}(?:\.[0-9]{1,6}){1,3}(?:-(?:alpha|beta|rc|preview)(?:\.[0-9]{1,6})?)?$/;
const slug = /^[a-z][a-z0-9-]{1,39}$/;
const today = new Date().toISOString().slice(0, 10);
const fields = [
  "schema",
  "agent",
  "version",
  "platform",
  "tested",
  "checkpointDrive",
  "scenario",
  "checks",
  "observations",
];
const tests = ["decision", "proposal", "replacement", "handoff", "progress"];
const observed = { draft: "thursday", proposal: "open", review: "ready" };
const check = (ok, message) => {
  if (!ok) throw new Error(message);
};
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const read = (file) => readFileSync(file, "utf8");
const encode = (data) => JSON.stringify(data, null, 2) + "\n";
function exact(value, keys) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}
function directory(path) {
  check(lstatSync(path).isDirectory(), "Expected a real directory, without symbolic links.");
}
function file(path, limit) {
  const stat = lstatSync(path);
  check(stat.isFile() && stat.size <= limit, "Expected a small ordinary file.");
  return read(path);
}
function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON. Generate the report again.");
  }
}
function inputs() {
  directory("compatibility");
  const agents = parse(file("compatibility/agents.json", 100000));
  const release = parse(file("package.json", 100000)).version;
  check(typeof release === "string" && version.test(release), "Invalid package version.");
  check(Array.isArray(agents) && agents.length, "Expected at least one registered agent.");
  const ids = new Set();
  const issues = new Set();
  for (const a of agents) {
    check(
      (exact(a, ["id", "name", "docs", "note"]) ||
        (exact(a, ["id", "name", "docs", "note", "issue"]) &&
          Number.isSafeInteger(a.issue) &&
          a.issue > 0 &&
          !issues.has(a.issue))) &&
        typeof a.id === "string" &&
        slug.test(a.id) &&
        !ids.has(a.id) &&
        typeof a.name === "string" &&
        /^[A-Za-z0-9 .()+/-]{2,75}$/.test(a.name) &&
        typeof a.note === "string" &&
        a.note.length > 0 &&
        a.note.length <= 400 &&
        !/[|\r\n]/.test(a.note) &&
        typeof a.docs === "string" &&
        /^https:\/\/[^\s<>()[\]|]+$/.test(a.docs),
      "Invalid or duplicate agent entry.",
    );
    ids.add(a.id);
    if (a.issue) issues.add(a.issue);
  }
  return { agents, ids, release };
}
function validate(r, ids) {
  check(
    exact(r, fields) && r.schema === 1 && r.scenario === "cedar-v1" && ids.has(r.agent),
    "Use the registered client ID, current scenario and only the allowed report fields.",
  );
  check(
    typeof r.version === "string" &&
      version.test(r.version) &&
      typeof r.checkpointDrive === "string" &&
      version.test(r.checkpointDrive) &&
      ["linux", "macos", "windows"].includes(r.platform),
    "Invalid client version, package version or OS.",
  );
  const d =
    typeof r.tested === "string" && /^\d{4}-\d\d-\d\d$/.test(r.tested) && Date.parse(r.tested);
  check(
    Number.isFinite(d) && new Date(d).toISOString().slice(0, 10) === r.tested && r.tested <= today,
    "Expected a real test date in UTC, no later than today.",
  );
  check(
    exact(r.checks, tests) && tests.every((t) => typeof r.checks[t] === "boolean"),
    "Missing or invalid fixture checks.",
  );
  check(
    (!r.checks.replacement || r.checks.decision) && (!r.checks.progress || r.checks.replacement),
    "Inconsistent replacement or progress evidence.",
  );
  check(
    exact(r.observations, Object.keys(observed)) &&
      Object.entries(observed).every(([key, pass]) =>
        [pass, "wrong", "blocked"].includes(r.observations[key]),
      ),
    "Record the three observations using the documented choices.",
  );
}
function filename(r) {
  return root + "/" + r.agent + "/" + r.tested + "-" + r.platform + "-" + r.version + ".json";
}
function reports(ids) {
  const list = [];
  if (!existsSync(root)) return list;
  directory(root);
  for (const agent of readdirSync(root).sort()) {
    check(ids.has(agent), "Results must be under a registered agent ID.");
    const folder = root + "/" + agent;
    directory(folder);
    for (const name of readdirSync(folder).sort()) {
      const path = folder + "/" + name;
      const raw = file(path, 2048);
      const r = parse(raw);
      validate(r, ids);
      check(
        filename(r) === path && raw === encode(r),
        "Filename or formatting mismatch. Use the generator.",
      );
      list.push(r);
    }
  }
  return list;
}
function result(r) {
  if (Object.values(r.observations).includes("blocked")) return "Blocked";
  if (
    tests.some((t) => !r.checks[t]) ||
    Object.entries(observed).some(([k, v]) => r.observations[k] !== v)
  )
    return "Needs follow-up";
  return "Pass reported";
}
function title(a) {
  return "Test " + a.name + " with Checkpoint Drive (" + a.id + ")";
}
function matrix({ agents, release }, all) {
  const lines = [
    start,
    "| Agent | Latest reports for " + release + " | Community test |",
    "| --- | --- | --- |",
  ];
  for (const a of agents) {
    const entries = all.filter((r) => r.agent === a.id);
    const current = entries.filter((r) => r.checkpointDrive === release);
    const latest = new Map();
    for (const r of current) {
      const prev = latest.get(r.platform);
      if (!prev || prev[0].tested < r.tested) latest.set(r.platform, [r]);
      else if (prev[0].tested === r.tested) prev.push(r);
    }
    const links = [...latest.values()]
      .flat()
      .map(
        (r) => "[" + result(r) + " · " + r.platform + " " + r.version + "](" + filename(r) + ")",
      );
    const status = links.length
      ? links.join("<br>")
      : entries.length
        ? "Retest needed"
        : "Awaiting report";
    const query = encodeURIComponent('is:issue in:title "' + title(a) + '"')
      .replaceAll("(", "%28")
      .replaceAll(")", "%29");
    const link = a.issue
      ? "[#" + a.issue + "](" + repo + "/issues/" + a.issue + ")"
      : "[Find issue](" + repo + "/issues?q=" + query + ")";
    lines.push("| [" + a.name + "](" + a.docs + ") | " + status + " | " + link + " |");
  }
  return [...lines, end].join("\n");
}
function render(text, table) {
  const i = text.indexOf(start),
    j = text.indexOf(end);
  check(
    i >= 0 && j > i && i === text.lastIndexOf(start) && j === text.lastIndexOf(end),
    "Expected exactly one README compatibility section.",
  );
  return text.slice(0, i) + table + text.slice(j + end.length);
}
function verifyPR(base, event, ctx, all, table, readme) {
  check(/^[a-f0-9]{40}$/.test(base), "Expected the base commit SHA.");
  const changed = git("diff", "--no-renames", "--name-only", "-z", base, "HEAD", "--")
    .split("\0")
    .filter(Boolean);
  const paths = changed.filter((path) => path === root || path.startsWith(root + "/"));
  if (!paths.length) return;
  check(
    paths.length === 1 && changed.every((p) => p === paths[0] || p === "README.md"),
    "A test report PR may only add one result and regenerate the README table. Submit code separately.",
  );
  const path = paths[0];
  const r = all.find((item) => filename(item) === path);
  check(
    r && r.checkpointDrive === ctx.release,
    "Add a report for this release. Do not delete or rename old results.",
  );
  check(!git("ls-tree", "-z", base, "--", path), "Never edit an existing report.");
  check(
    git("ls-tree", "HEAD", "--", path).startsWith("100644 blob "),
    "Expected a non-executable JSON file.",
  );
  check(
    Date.parse(today) - Date.parse(r.tested) <= 30 * 86400000,
    "Repeat the test. New reports must be at most 30 days old.",
  );
  check(
    render(git("show", base + ":README.md"), table) === readme &&
      git("ls-tree", "HEAD", "--", "README.md").slice(0, 6) ===
        git("ls-tree", base, "--", "README.md").slice(0, 6),
    "Keep README changes inside the generated table.",
  );
  if (event) {
    const body = parse(read(event)).pull_request?.body;
    const issue = ctx.agents.find((a) => a.id === r.agent).issue;
    const refs =
      typeof body === "string" ? [...body.matchAll(/^Refs #([1-9][0-9]*)[ \t]*\r?$/gim)] : [];
    check(
      refs.length === 1 && (!issue || refs[0][1] === String(issue)),
      "Link the testing issue on its own line using " +
        (issue ? "Refs #" + issue : "Refs #NUMBER") +
        ".",
    );
    check(
      /^\s*- \[[xX]\] I ran the fictional test and reviewed the result for private data\.\s*$/m.test(
        body,
      ),
      "Complete the test declaration in the pull request template.",
    );
  }
}
function drafts({ agents, release }) {
  const lines = [
    "# Community testing issue drafts",
    "",
    "These drafts are local. Open only an issue that has no existing equivalent. Suggested labels are `help wanted`, `testing` and `compatibility`.",
    "",
  ];
  for (const a of agents) {
    lines.push(
      "## " + title(a),
      "",
      "Can you run the fictional Cedar Almanac test with **" +
        a.name +
        "** and Checkpoint Drive " +
        release +
        "? A failed or blocked run is useful too.",
      "",
      "1. Follow the [four-session test](" +
        repo +
        "/blob/main/docs/community-testing.md) in a fresh workspace with only the disposable MCP server. [Client setup](" +
        a.docs +
        "). " +
        a.note,
      "2. Run all sessions in this client, each in a fresh chat. Record what happened, including any wrong or blocked step.",
      "3. Generate the report with agent ID `" +
        a.id +
        "`. Submit one pull request with the generated JSON and README table. Link this issue using `Refs #NUMBER` and complete the declaration.",
      "4. Keep real accounts, Drive links, logs, credentials, screenshots and raw transcripts out of the report. Submit a code fix or reusable automated test in a separate PR if needed.",
      "",
      "Please mention the client version, OS and first failing step in the PR. A maintainer reviews the evidence before merging. This test covers local MCP only.",
      "",
      "---",
      "",
    );
  }
  return lines.join("\n");
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const ctx = inputs();
  if (command === "drafts") {
    process.stdout.write(drafts(ctx));
    return;
  }
  const original = file("README.md", 1024 * 1024);
  const all = reports(ctx.ids);
  let item;
  if (command === "submit") {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        draft: { type: "string" },
        proposal: { type: "string" },
        review: { type: "string" },
      },
    });
    check(
      positionals.length === 3 && ctx.ids.has(positionals[0]),
      "Expected a registered agent ID, client version and fixture directory.",
    );
    const { recordCompatibility } = await import("./record-compatibility.mjs");
    const [agent, version, directoryPath] = positionals;
    item = await recordCompatibility({
      agent,
      version,
      directory: directoryPath,
      observations: { ...values },
    });
    validate(item, ctx.ids);
    check(item.checkpointDrive === ctx.release, "Rebuild before reporting.");
    check(
      !existsSync(filename(item)),
      "A report already exists for this client, OS, version and date.",
    );
    all.push(item);
    all.sort((a, b) => (filename(a) < filename(b) ? -1 : 1));
  }
  const table = matrix(ctx, all);
  const rendered = render(original, table);
  if (command === "refresh" || command === "submit") {
    if (item) {
      mkdirSync(dirname(filename(item)), { recursive: true });
      writeFileSync(filename(item), encode(item), { flag: "wx" });
      console.log("Created " + filename(item) + " (" + result(item) + ").");
    }
    if (rendered !== original) writeFileSync("README.md", rendered);
    return;
  }
  check(command === "check", "Use check, refresh, submit or drafts.");
  check(original === rendered, "The table is stale. Run npm run compat:refresh.");
  if (args.length) {
    const { values } = parseArgs({
      args,
      options: { base: { type: "string" }, event: { type: "string" } },
    });
    check(values.base, "Missing --base.");
    verifyPR(values.base, values.event, ctx, all, table, original);
  }
  console.log("Checked " + ctx.agents.length + " clients and " + all.length + " reports.");
}
main().catch((error) => {
  console.error(
    error.code
      ? "Unable to process the fixture or repository. Check the paths and run npm run build."
      : error.message,
  );
  process.exitCode = 1;
});
