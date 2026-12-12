import { z } from "zod";
import { initializeTabs } from "./google-store.js";
import { COLUMNS, TABS, type Kind, type Project, type Row, type Store } from "./store.js";

const PREFIX = "PCK Memory — ";
const driveId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const file = z.object({ id: driveId, name: z.string().min(1), url: z.string().min(1) });
const tab = z.object({ id: z.number().int().min(0).max(2147483647), title: z.string().min(1) });
const titles = Object.values(TABS);
const listing = z.strictObject({ files: z.array(file), complete: z.literal(true) });
const blank = z.object({ sheets: z.array(tab).length(1), blank: z.literal(true) });
const snapshot = z.strictObject({
  sheets: z.array(tab.extend({ values: z.array(z.array(z.string())) })).length(titles.length),
  complete: z.literal(true),
});
const receipt = z.object({ ok: z.literal(true) });

function projectFor({ id, name }: z.infer<typeof file>): Project {
  return {
    id,
    name: name.slice(PREFIX.length),
    url: `https://docs.google.com/spreadsheets/d/${id}/edit`,
  };
}

/**
 * The host owns the Drive connection, folder membership checks and pagination.
 * Its search returns only native, untrashed Sheets. No local Google credentials.
 */
export class ConnectorStore implements Store {
  private projects = new Map<string, string>();
  private tabIds = new Map<string, Map<string, number>>();

  constructor(
    private readonly call: (method: string, args: Record<string, unknown>) => Promise<unknown>,
    private readonly folderId?: string,
  ) {
    if (folderId !== undefined) driveId.parse(folderId);
  }

  private async invoke<R>(
    method: "search" | "create" | "metadata" | "read" | "batch",
    args: Record<string, unknown>,
    schema: z.ZodType<R>,
  ): Promise<R> {
    const result = schema.safeParse(await this.call(method, args));
    if (!result.success)
      throw new Error(`Incomplete or invalid Drive connector response for ${method}.`);
    return result.data;
  }

  private checkProject(project: Project) {
    if (!this.projects.has(project.id) || this.projects.get(project.id) !== project.name)
      throw new Error("Select a project from this connector's current discovery results.");
  }

  async listProjects(): Promise<Project[]> {
    this.projects.clear();
    this.tabIds.clear();
    const { files } = await this.invoke(
      "search",
      {
        prefix: PREFIX,
        ...(this.folderId ? { folderId: this.folderId } : {}),
      },
      listing,
    );
    const ids = new Set<string>();
    const projects: Project[] = [];
    for (const item of files) {
      if (ids.has(item.id)) throw new Error("Duplicate file ID in Drive connector results.");
      ids.add(item.id);
      // Drive's text search can match the prefix in the middle of a file name.
      if (!item.name.startsWith(PREFIX) || !item.name.slice(PREFIX.length).trim()) continue;
      projects.push(projectFor(item));
    }
    this.projects = new Map(projects.map((p) => [p.id, p.name]));
    return projects;
  }

  async createProject(name: string, folderId = this.folderId): Promise<Project> {
    if (this.folderId && folderId !== this.folderId)
      throw new Error("Project folder differs from the configured Drive folder.");
    if (folderId !== undefined) driveId.parse(folderId);
    if (!name.trim()) throw new Error("A project name is required.");
    const fullName = PREFIX + name;
    const item = await this.invoke(
      "create",
      {
        name: fullName,
        ...(folderId ? { folderId } : {}),
      },
      file,
    );
    if (item.name !== fullName || this.projects.has(item.id))
      throw new Error("Creation unconfirmed. Check Drive before retrying.");
    const project = projectFor(item);
    const { id } = project;
    try {
      const { sheets } = await this.invoke("metadata", { id }, blank);
      await this.invoke("batch", { id, ...initializeTabs(sheets[0].id) }, receipt);
      this.projects.set(id, name);
      if ((await this.read(project)).length) throw new Error("Unexpected rows in the new spreadsheet.");
      return project;
    } catch (error) {
      this.projects.delete(id);
      this.tabIds.delete(id);
      throw new Error(`Initialization unconfirmed. Inspect ${project.url} before retrying.`, {
        cause: error,
      });
    }
  }

  async read(project: Project): Promise<Row[]> {
    this.checkProject(project);
    const { id } = project;
    this.tabIds.delete(id);
    const { sheets } = await this.invoke("read", { id, tabs: [...titles] }, snapshot);
    if (new Set(sheets.map((s) => s.id)).size !== titles.length)
      throw new Error("Duplicate sheet ID in connector response.");
    const byTitle = new Map(sheets.map((sheet) => [sheet.title, sheet]));
    const rows: Row[] = [];
    for (const [kind, title] of Object.entries(TABS)) {
      const [header, ...values] = byTitle.get(title)?.values ?? [];
      if (header?.length !== COLUMNS.length || COLUMNS.some((key, i) => key !== header[i]))
        throw new Error(`Missing or altered ${title} tab or header. Restore the original schema.`);
      for (const [index, cells] of values.entries()) {
        if (!cells[0]?.trim() || cells.length > COLUMNS.length)
          throw new Error(`Invalid memory row in ${title} at row ${index + 2}.`);
        const row = { kind: kind as Kind } as Row;
        COLUMNS.forEach((key, i) => {
          row[key] = cells[i] ?? "";
        });
        rows.push(row);
      }
    }
    this.tabIds.set(id, new Map(sheets.map((sheet) => [sheet.title, sheet.id])));
    return rows;
  }

  async append(project: Project, row: Row): Promise<void> {
    this.checkProject(project);
    const { id } = project;
    const sheetId = this.tabIds.get(id)?.get(TABS[row.kind]);
    if (sheetId === undefined) throw new Error("Read this project's memory before appending.");
    this.tabIds.delete(id);
    const values = COLUMNS.map((key) => ({
      userEnteredValue: { stringValue: z.string().parse(row[key]) },
      userEnteredFormat: {
        numberFormat: { type: "TEXT" },
        verticalAlignment: "TOP",
        wrapStrategy: "WRAP",
      },
    }));
    const appendCells = { sheetId, rows: [{ values }], fields: "userEnteredValue,userEnteredFormat" };
    await this.invoke("batch", { id, requests: [{ appendCells }] }, receipt);
  }
}
