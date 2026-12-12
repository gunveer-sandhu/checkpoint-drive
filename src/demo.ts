import { randomUUID } from "node:crypto";
import { type Store, type Project, type Row } from "./store.js";

/** Examples are ephemeral and run entirely in this process, including demo writes. */
export class DemoStore implements Store {
  private projects: Project[] = [];
  readonly rows = new Map<string, Row[]>();
  async listProjects() {
    return structuredClone(this.projects);
  }
  async createProject(name: string) {
    const id = name === "Atlas" && !this.rows.has("demo-atlas") ? "demo-atlas" : randomUUID();
    const project = { id, name, url: "demo://" + id };
    this.projects.push(project);
    this.rows.set(id, []);
    return { ...project };
  }
  async read(p: Project) {
    return structuredClone(this.rows.get(p.id)!);
  }
  async append(p: Project, row: Row) {
    this.rows.get(p.id)!.push({ ...row });
  }
}

export async function demoStore() {
  const store = new DemoStore();
  const p = await store.createProject("Atlas");
  const seed = async (row: Pick<Row, "id" | "text" | "kind" | "status"> & Partial<Row>) =>
    store.append(p, {
      scope: "project",
      source: "Fictional Atlas review, 2026-01-14",
      supersedes: "",
      created_at: "2026-01-14T09:00:00.000Z",
      next_action: "",
      open_questions: "",
      ...row,
    });
  await seed({ kind: "decision", id: "D-1", status: "accepted", text: "Use SQLite for the prototype." });
  await seed({
    kind: "decision",
    id: "D-2",
    status: "accepted",
    text: "Use PostgreSQL for shared event data.",
    supersedes: "D-1",
  });
  await seed({
    kind: "decision",
    id: "D-3",
    status: "proposed",
    text: "Consider offline exports.",
    scope: "reports",
  });
  await seed({
    kind: "constraint",
    id: "C-1",
    status: "active",
    text: "Use only fictional attendees in previews.",
  });
  await seed({
    kind: "task",
    id: "T-1",
    status: "in_progress",
    text: "Prepare a sample event report.",
    scope: "reports",
  });
  await seed({
    kind: "session",
    id: "S-1",
    status: "checkpoint",
    text: "Sample data is ready.",
    next_action: "Draft the first event report using fictional attendees.",
    open_questions: "Which columns should appear in the export?",
  });
  return store;
}
