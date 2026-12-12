import { z } from "zod";
import { COLUMNS, TABS, type Kind, type Project, type Row, type Store } from "./store.js";

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const MIME = "application/vnd.google-apps.spreadsheet";
const PREFIX = "PCK Memory — ";
const ID = z.string().regex(/^[A-Za-z0-9_-]+$/);
const tabs = Object.entries(TABS) as [Kind, string][];
const widths = {
  id: 175,
  created_at: 215,
  scope: 140,
  status: 110,
  text: 430,
  source: 295,
  supersedes: 175,
  next_action: 320,
  open_questions: 280,
};
const pageSchema = z.object({
  files: z.array(z.object({ id: ID, name: z.string().min(1) })),
  incompleteSearch: z.boolean().optional(),
  nextPageToken: z.string().nullish(),
});
const valueRange = z.object({ range: z.string(), values: z.array(z.array(z.string())) });

function projectFor(id: string, name: string): Project {
  return { id, name, url: `https://docs.google.com/spreadsheets/d/${id}/edit` };
}

function sheetUrl(p: Project) {
  return `${SHEETS}/${ID.parse(p.id)}`;
}

// The blank tab's localized name and its numeric ID are not fixed. Use explicit
// IDs for the other tabs so creating all headers is a single atomic Sheets batch.
export function initializeTabs(firstId: number) {
  const requests: unknown[] = [];
  for (const [i, [, title]] of tabs.entries()) {
    const sheetId = i === 0 ? firstId : i === firstId ? 0 : i;
    const properties = {
      sheetId,
      title,
      gridProperties: { frozenRowCount: 1, rowCount: 1000, columnCount: 26 },
    };
    requests.push(
      i === 0
        ? {
            updateSheetProperties: { properties, fields: "title,gridProperties.frozenRowCount" },
          }
        : { addSheet: { properties } },
    );
    requests.push({
      updateCells: {
        start: { sheetId, rowIndex: 0, columnIndex: 0 },
        rows: [
          {
            values: COLUMNS.map((stringValue) => ({
              userEnteredValue: { stringValue },
              userEnteredFormat: {
                backgroundColor: { red: 0.06, green: 0.24, blue: 0.27 },
                textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } },
              },
            })),
          },
        ],
        fields: "userEnteredValue,userEnteredFormat",
      },
    });
    requests.push({
      repeatCell: {
        range: { sheetId, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: COLUMNS.length },
        cell: {
          userEnteredFormat: {
            verticalAlignment: "TOP",
            wrapStrategy: "WRAP",
            numberFormat: { type: "TEXT" },
          },
        },
        fields: "userEnteredFormat",
      },
    });
    COLUMNS.forEach((key, startIndex) =>
      requests.push({
        updateDimensionProperties: {
          range: { sheetId, dimension: "COLUMNS", startIndex, endIndex: startIndex + 1 },
          properties: { pixelSize: widths[key] },
          fields: "pixelSize",
        },
      }),
    );
  }
  return { requests };
}

function matchesTab(range: string, title: string) {
  return range.startsWith(`${title}!`) || range.startsWith(`'${title}'!`);
}

export class GoogleStore implements Store {
  constructor(
    private readonly token: () => Promise<string>,
    private readonly fetchImpl: typeof globalThis.fetch = globalThis.fetch,
  ) {}

  private async request<R>(
    url: string,
    schema: z.ZodType<R>,
    method = "GET",
    body?: unknown,
  ): Promise<R> {
    const token = await this.token();
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error("Google request failed or timed out.");
    }
    if (!response.ok) {
      const hint: Record<number, string> = {
        400: "Check the request and required sheet tabs.",
        401: "Sign in to Google again.",
        403: "Check Drive and Sheets API enablement and file access.",
        404: "Check file or folder access for this account and OAuth app.",
        429: "API quota exceeded.",
      };
      throw new Error(
        `Google API error ${response.status}. ${hint[response.status] ?? "Request failed."}`,
      );
    }
    // Do not expose a raw HTTP error, request headers, or returned sheet data.
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new Error("Unexpected Google response. Check the memory format.");
    return parsed.data;
  }

  async listProjects(): Promise<Project[]> {
    const params = new URLSearchParams({
      q: `trashed = false and mimeType = '${MIME}' and properties has { key='pckMemory' and value='1' }`,
      fields: "nextPageToken,incompleteSearch,files(id,name)",
      spaces: "drive",
      pageSize: "1000",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    const projects = new Map<string, Project>();
    const tokens = new Set<string>();
    for (;;) {
      const page = await this.request(`${DRIVE}?${params}`, pageSchema);
      if (page.incompleteSearch) throw new Error("Google Drive returned an incomplete project list.");
      for (const { id, name } of page.files) {
        projects.set(id, projectFor(id, name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name));
      }
      if (!page.nextPageToken) return [...projects.values()];
      if (tokens.has(page.nextPageToken)) throw new Error("Drive repeated a page token.");
      tokens.add(page.nextPageToken);
      params.set("pageToken", page.nextPageToken);
    }
  }

  async createProject(name: string, folderId?: string): Promise<Project> {
    if (folderId !== undefined && !ID.safeParse(folderId).success)
      throw new Error("Expected a Drive folder ID.");
    let project: Project | undefined;
    try {
      const { id } = await this.request(
        `${DRIVE}?supportsAllDrives=true&fields=id`,
        z.object({ id: ID }),
        "POST",
        {
          name: PREFIX + name,
          mimeType: MIME,
          parents: folderId ? [folderId] : undefined,
        },
      );
      project = projectFor(id, name);
      const base = sheetUrl(project);
      const fields = "sheets(properties(sheetId,title),data(rowData(values(userEnteredValue))))";
      const { sheets } = await this.request(
        `${base}?fields=${fields}`,
        z.object({
          sheets: z
            .array(
              z.object({
                properties: z.object({
                  title: z.string().min(1),
                  sheetId: z.number().int().nonnegative().default(0),
                }),
                data: z.array(z.object({ rowData: z.array(z.unknown()).optional() })).optional(),
              }),
            )
            .length(1),
        }),
      );
      if (sheets[0].data?.some((grid) => grid.rowData?.length)) {
        throw new Error("Expected a blank spreadsheet. No headers were written.");
      }
      await this.request(
        `${base}:batchUpdate`,
        z.object({ spreadsheetId: z.literal(id) }),
        "POST",
        initializeTabs(sheets[0].properties.sheetId),
      );
      // Only register a readable, initialized, empty project for discovery.
      if ((await this.read(project)).length) throw new Error("Unexpected rows in the new spreadsheet.");
      await this.request(
        `${DRIVE}/${id}?supportsAllDrives=true&fields=id,properties`,
        z.object({
          id: z.literal(id),
          properties: z.object({ pckMemory: z.literal("1") }),
        }),
        "PATCH",
        { properties: { pckMemory: "1" } },
      );
      return project;
    } catch (error) {
      const where = project?.url ?? "Drive";
      throw new Error(
        `${(error as Error).message} Creation unconfirmed. Inspect ${where} before retrying.`,
      );
    }
  }

  async read(project: Project): Promise<Row[]> {
    const params = new URLSearchParams({
      majorDimension: "ROWS",
      valueRenderOption: "UNFORMATTED_VALUE",
    });
    // A quoted bare sheet name selects the entire tab, including any unexpected
    // columns beyond the schema, even if a named range has the same name.
    for (const [, title] of tabs) params.append("ranges", `'${title}'`);
    const { valueRanges } = await this.request(
      `${sheetUrl(project)}/values:batchGet?${params}`,
      z.object({
        spreadsheetId: z.literal(project.id),
        valueRanges: z.array(valueRange).length(tabs.length),
      }),
    );
    return valueRanges.flatMap(({ range, values }, i) => {
      const [kind, title] = tabs[i];
      const [header, ...rows] = values;
      if (
        !matchesTab(range, title) ||
        header?.length !== COLUMNS.length ||
        COLUMNS.some((key, j) => key !== header[j])
      ) {
        throw new Error(`Missing or altered ${title} tab or header. Restore the original schema.`);
      }
      return rows.map((cells, index) => {
        if (!cells[0]?.trim() || cells.length > COLUMNS.length) {
          throw new Error(`Invalid memory row in ${title} at row ${index + 2}.`);
        }
        const record = { kind } as Row;
        COLUMNS.forEach((key, j) => {
          record[key] = cells[j] ?? "";
        });
        return record;
      });
    });
  }

  async append(project: Project, row: Row): Promise<void> {
    const title = TABS[row.kind];
    const range = encodeURIComponent(`'${title}'!A:I`);
    const query = new URLSearchParams({
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      includeValuesInResponse: "true",
      responseValueRenderOption: "UNFORMATTED_VALUE",
    });
    const cells = COLUMNS.map((key) => row[key]);
    try {
      const { updates } = await this.request(
        `${sheetUrl(project)}/values/${range}:append?${query}`,
        z.object({
          spreadsheetId: z.literal(project.id),
          updates: z.object({ updatedRows: z.literal(1), updatedData: valueRange }),
        }),
        "POST",
        { majorDimension: "ROWS", values: [cells] },
      );
      const data = updates.updatedData;
      // Google omits trailing empty cells from values even on a successful write.
      if (
        !matchesTab(data.range, title) ||
        data.values.length !== 1 ||
        data.values[0].length > cells.length ||
        cells.some((v, j) => v !== (data.values[0][j] ?? ""))
      ) {
        throw new Error("The returned row did not match the request.");
      }
    } catch (error) {
      throw new Error(
        `${(error as Error).message} Append unconfirmed. Check row ${row.id} before retrying.`,
      );
    }
  }
}
