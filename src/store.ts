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
  append(project: Project, row: Row): Promise<void>;
}
