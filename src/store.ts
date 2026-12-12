export const TABS = {
  decision: "Decisions",
  fact: "Facts",
  constraint: "Constraints",
  task: "Tasks",
  lesson: "Lessons",
  session: "Sessions",
  source: "Sources",
} as const;
export type Kind = keyof typeof TABS;
export const statuses: Record<Kind, readonly string[]> = {
  decision: ["accepted", "proposed", "retired"],
  constraint: ["active", "proposed", "retired"],
  fact: ["confirmed", "unverified", "retired"],
  lesson: ["observed", "retired"],
  task: ["planned", "in_progress", "blocked", "done", "cancelled", "retired"],
  source: ["active", "retired"],
  session: ["checkpoint"],
};

export const recordIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export const COLUMNS = [
  "id",
  "created_at",
  "scope",
  "status",
  "text",
  "source",
  "supersedes",
  "next_action",
  "open_questions",
] as const;
export type Row = Record<(typeof COLUMNS)[number], string> & { kind: Kind };
export interface Project {
  id: string;
  name: string;
  url: string;
}
export interface Store {
  listProjects(): Promise<Project[]>;
  createProject(name: string, folderId?: string): Promise<Project>;
  read(project: Project): Promise<Row[]>;
  /** Optional, ordered A1 batch reads for resuming only. Other tools load complete records. */
  readRanges?(project: Project, ranges: readonly string[]): Promise<string[][][]>;
  append(project: Project, row: Row): Promise<void>;
}
