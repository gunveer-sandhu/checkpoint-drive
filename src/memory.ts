import { planCheckpoint } from "./checkpoint.js";
import { randomUUID } from "node:crypto";
import { inspect, normalize, sameContent } from "./history.js";
import { briefing, search } from "./brief.js";
import { encodeQuery } from "../skills/checkpoint-drive/scripts/encoder.mjs";
import { HYBRID_HEADERS, hybridBriefing } from "./hybrid.js";
import { FullReadRequired, planResume, resumeIndexRanges, selectiveResume } from "./selection.js";
import { TABS, type Project, type Row, type Store } from "./store.js";
import { readTables } from "./tables.js";
import { schemas, readTools, type Tool, type Args } from "./tools.js";

const projectKey = (s: string) => normalize(s).replace(/^project /u, "");

const hybridTabs = Object.keys(HYBRID_HEADERS);
const hybridRanges = hybridTabs.map((title) => {
  const end = String.fromCharCode(64 + HYBRID_HEADERS[title].length);
  return `'${title}'!A1:${end}`;
});

async function hybridSnapshot(
  read: (ranges: readonly string[]) => Promise<string[][][]>,
  args: Args<"resume_project">,
) {
  const tablesFor = (titles: string[], values: string[][][]) => {
    if (values.length !== titles.length) throw new Error("Incomplete hybrid snapshot.");
    return Object.fromEntries(titles.map((title, i) => [title, values[i]]));
  };
  try {
    const plan = planResume(await read(resumeIndexRanges), args);
    const values = await read([...plan.ranges, ...hybridRanges, ...resumeIndexRanges]);
    const end = plan.ranges.length;
    const recheck = end + hybridRanges.length;
    return {
      history: plan.resolveHistory(values.slice(0, end), values.slice(recheck)),
      tables: tablesFor(hybridTabs, values.slice(end, recheck)),
    };
  } catch (error) {
    // As with standard resume, an index race or duplicate ID needs a full snapshot.
    // Never downgrade on missing tabs, schema errors or a failed connector read.
    if (!(error instanceof FullReadRequired)) throw error;
    const base = Object.values(TABS);
    const tables = tablesFor(
      [...base, ...hybridTabs],
      await read([...base.map((title) => `'${title}'!A1:J`), ...hybridRanges]),
    );
    return { history: inspect(readTables(tables)), tables };
  }
}

function resolve(projects: Project[], input: string) {
  const name = normalize(input);
  const matches = name.startsWith("id:")
    ? projects.filter((p) => p.id === input.slice(3).trim())
    : projects.filter((p) => projectKey(p.name) === projectKey(input));
  if (matches.length === 0)
    throw new Error(
      "Project not found. Use list_projects to check available names and IDs. Do not auto-create a project.",
    );
  if (matches.length > 1)
    throw new Error(
      "Ambiguous project. Select the intended spreadsheet with id:<ID>. Matches: " +
        JSON.stringify(matches.map((p) => ({ name: p.name, project: "id:" + p.id }))),
    );
  return matches[0];
}

// Keep each command tied to the input type the schema actually validated.
type Command = { [T in Tool]: { tool: T; args: Args<T> } }[Tool];

function parseCommand(tool: Tool, input: unknown): Command {
  if (!Object.hasOwn(schemas, tool)) throw new Error("Unknown tool.");
  const result = schemas[tool].safeParse(input);
  if (!result.success)
    throw new Error(result.error.issues.map((i) => i.path.join(".") + " " + i.message).join(", "));
  return { tool, args: result.data } as Command;
}

function makeRecord(
  args: Args<"remember" | "supersede" | "checkpoint">,
  existing: Map<string, Row>,
): Row {
  const common = {
    id: args.request_id ?? randomUUID(),
    created_at: new Date().toISOString(),
    next_action: args.next_action ?? "",
  };
  if ("summary" in args) {
    return {
      ...common,
      kind: "session",
      scope: args.scope ?? "project",
      status: "checkpoint",
      text: args.summary,
      source: args.source ?? "Agent handoff",
      supersedes: "",
      open_questions: args.open_questions ?? "",
    };
  }
  const content = {
    ...common,
    status: args.status,
    text: args.text,
    source: args.source,
    open_questions: "",
  };
  if ("kind" in args)
    return { ...content, kind: args.kind, scope: args.scope ?? "project", supersedes: "" };
  const prior = existing.get(args.id);
  if (!prior) throw new Error("Replacement target missing in this project.");
  return { ...content, kind: prior.kind, scope: prior.scope, supersedes: prior.id };
}

export class Memory {
  private queue = Promise.resolve();

  constructor(private readonly store: Store) {}

  async run(tool: Tool, input: unknown) {
    const command = parseCommand(tool, input);
    if (readTools.has(tool)) return this.execute(command);
    // Serialize mutations for this server. Other devices/processes still need a designated writer.
    const job = this.queue.then(() => this.execute(command));
    this.queue = job.then(
      () => {},
      () => {},
    );
    return job;
  }

  private async execute({ tool, args }: Command) {
    const projects = await this.store.listProjects();
    if (tool === "list_projects")
      return { projects: projects.sort((a, b) => a.name.localeCompare(b.name)) };
    if (tool === "create_project") {
      if (projects.some((p) => projectKey(p.name) === projectKey(args.name)))
        throw new Error("That project already exists. Use list_projects before resuming.");
      return { project: await this.store.createProject(args.name, args.folder_id) };
    }

    const project = resolve(projects, args.project);
    if (tool === "resume_project" && args.hybrid) {
      if (!args.task) throw new Error("A task is required for hybrid retrieval.");
      if (!this.store.readRanges) {
        const base = briefing(inspect(await this.store.read(project)), args);
        const reason = "Hybrid retrieval unavailable on this host. Used standard project memory.";
        return { project, ...base, warning: [base.warning, reason].filter(Boolean).join(" ") };
      }
      const { history, tables } = await hybridSnapshot(
        this.store.readRanges.bind(this.store, project),
        args,
      );
      const queryVector =
        tables.Embeddings.length > 1 ? await encodeQuery(args.task) : undefined;
      return {
        project,
        ...hybridBriefing(history, tables, { ...args, task: args.task, queryVector }),
      };
    }
    if (tool === "resume_project" && this.store.readRanges) {
      const read = this.store.readRanges.bind(this.store, project);
      try {
        return { project, ...(await selectiveResume(read, args)) };
      } catch (error) {
        // A stale index or duplicate ID needs one fresh, complete snapshot.
        // Authentication, transport and schema errors must remain visible.
        if (!(error instanceof FullReadRequired)) throw error;
      }
    }
    const before = inspect(await this.store.read(project));
    if (tool === "resume_project") return { project, ...briefing(before, args) };
    if (tool === "recall") return { project, ...search(before, args) };

    const record = makeRecord(args, before.records);
    const existing = before.records.get(record.id);
    if (existing) {
      if (!sameContent(record, existing))
        throw new Error("Request ID already used with different content.");
      return {
        project,
        record: existing,
        replayed: true,
        conflict: before.disputed.has(existing.id),
      };
    }
    if (tool === "checkpoint" && args.automatic) {
      const prior = before.ordered.find(
        (r) => r.kind === "session" && normalize(r.scope) === normalize(record.scope),
      );
      // This is an explicit checkpoint call on a writable host. The host
      // checks permission and writer ownership before invoking a mutation.
      const plan = planCheckpoint(prior ?? null, record, {
        event: args.automatic,
        mode: "auto",
        writer: true,
        canWrite: true,
      });
      if (prior && plan.action === "skip")
        return { project, record: prior, replayed: true, conflict: false, skipped: plan.reason };
    }
    if (record.supersedes && !before.visible.has(record.supersedes))
      throw new Error("Target already replaced or retired. Recall current records first.");
    inspect([...before.ordered, record]);
    // A timeout after an append is ambiguous. Return the ID for reconciliation,
    // including when Google committed but did not return a receipt.
    try {
      await this.store.append(project, record);
      const after = inspect(await this.store.read(project));
      const saved = after.records.get(record.id);
      if (!saved || !sameContent(record, saved)) throw new Error("Readback mismatch.");
      return { project, record: saved, replayed: false, conflict: after.disputed.has(saved.id) };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Unexpected error.";
      throw new Error(
        `${reason} Write outcome unknown. Before retrying use recall with project "id:${project.id}", id "${record.id}", include_history true.`,
      );
    }
  }
}
