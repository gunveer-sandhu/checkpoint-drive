// The host supplies already-authorized connector actions. File names never select a sync target.
import { COLUMNS, HYBRID_HEADERS, TABS } from "./resolve.mjs";
import { ARCHIVE_TAB, mergeArchive, planArchive } from "./archive.mjs";
import { readIndexDelta } from "./index-delta.mjs";
import { isDeepStrictEqual } from "node:util";

const mime = "application/vnd.google-apps.spreadsheet";
const prefix = "PCK Memory — ";
const base = Object.values(TABS);
const hybrid = Object.keys(HYBRID_HEADERS);
const writable = new Set([...base, "Entities", "Relationships"]);
const validId = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(v);
const header = (title) => HYBRID_HEADERS[title] ?? COLUMNS;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function literalRow(row, width) {
  const cells = (row.values ?? []).map((cell) => {
    const value = cell.userEnteredValue;
    check(
      !cell.note &&
        !cell.dataValidation &&
        !cell.chipRuns?.length &&
        (!value || typeof value.stringValue === "string"),
      "Expected literal text cells.",
    );
    return value?.stringValue ?? "";
  });
  while (cells.at(-1) === "") cells.pop();
  check(cells.length <= width, "Unexpected extra memory column.");
  return cells;
}

export function driveTransport(actions, { account, fileId, readOnly = true, folderId }) {
  check(
    typeof account === "string" &&
      account.trim() &&
      validId(fileId) &&
      (folderId === undefined || validId(folderId)),
    "Invalid sync identity.",
  );

  async function call(name, args) {
    let result;
    try {
      result = await actions[name](args);
      // A transient failure while reading a committed batch is recoverable.
      // Never replay a write or reinterpret an access denial as connectivity loss.
      if (
        name === "get_spreadsheet_cells" &&
        result?.isError &&
        result.content?.some(
          (c) =>
            c.type === "text" &&
            /\b(?:502|503|504|internal error|internal server error|temporarily unavailable)\b/i.test(
              c.text,
            ),
        )
      ) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        result = await actions[name](args);
      }
    } catch {
      throw new Error("Drive connector failed at " + name + ".");
    }
    const data = result?.structuredContent;
    check(
      !result?.isError &&
        data &&
        !data.truncated &&
        !data.incompleteSearch &&
        !data.incomplete_search,
      "Unconfirmed Drive result for " + name + ".",
    );
    return data;
  }

  // Normalized file metadata on some hosts omits trashed. Verify membership by ID in an
  // exact, untrashed metadata search. A newly created file with the same name cannot qualify.
  async function verifyActive(title) {
    const escaped = title.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
    const query =
      "trashed = false and mimeType = '" +
      mime +
      "' and name = '" +
      escaped +
      "'" +
      (folderId ? " and '" + folderId + "' in parents" : "");
    const seen = new Set();
    let token;
    do {
      const page = await call("search", {
        item_type: "document",
        best_effort_fetch: false,
        special_filter_query_str: query,
        ...(token ? { page_token: token } : {}),
      });
      if (page.results.some((file) => file.id === fileId && !file.trashed)) return;
      token = page.next_page_token;
      check(!token || !seen.has(token), "Repeated Drive metadata page.");
      seen.add(token);
    } while (token);
    throw new Error("The linked memory is unavailable or trashed.");
  }

  async function version(writing = false) {
    const user = await call("get_profile", {});
    check(user.id === account || user.email === account, "Drive account changed.");
    const file = await call("get_file_metadata", {
      fileId,
      fields: "id,name,mimeType,parents,trashed,version,capabilities(canEdit)",
    });
    const title = file.title ?? file.name;
    const parents = file.parent_ids ?? file.parents;
    check(
      file.id === fileId &&
        (file.mime_type ?? file.mimeType) === mime &&
        typeof title === "string" &&
        title.startsWith(prefix) &&
        title.slice(prefix.length).trim() &&
        (!folderId || (Array.isArray(parents) && parents.includes(folderId))) &&
        !file.trashed &&
        file.current_user_can_read !== false,
      "Drive memory unavailable or outside scope.",
    );
    if (writing)
      check(
        file.capabilities?.canEdit !== false && file.current_user_can_edit !== false,
        "Drive edit permission unavailable.",
      );
    if (file.trashed !== false) await verifyActive(title);
    // Timestamps and rounded JS numbers cannot prove freshness for a 64-bit Drive version.
    return typeof file.version === "string" && /^\d+$/.test(file.version) ? file.version : null;
  }

  // Every entry point verifies account and file before requesting the layout.
  async function layout({ history = false } = {}) {
    const meta = await call("get_spreadsheet_metadata", { spreadsheet_id: fileId });
    check(meta.spreadsheetId === fileId && Array.isArray(meta.sheets), "Unexpected spreadsheet.");
    const titles = new Map(),
      ids = new Set();
    for (const { properties: p } of meta.sheets) {
      check(
        typeof p?.title === "string" &&
          Number.isInteger(p.sheetId) &&
          p.sheetId >= 0 &&
          !ids.has(p.sheetId) &&
          !titles.has(p.title),
        "Duplicate or invalid tab identity.",
      );
      ids.add(p.sheetId);
      titles.set(p.title, p);
    }
    const names = hybrid.some((t) => titles.has(t)) ? [...base, ...hybrid] : [...base];
    if (titles.has(ARCHIVE_TAB)) names.push(ARCHIVE_TAB);
    const tabs = names.map((title) => {
      const p = titles.get(title);
      const { rowCount, columnCount } = p?.gridProperties ?? {};
      const width = header(title).length;
      check(
        Number.isInteger(rowCount) &&
          rowCount > 0 &&
          Number.isInteger(columnCount) &&
          columnCount >= width,
        "Missing or incomplete tab " + title + ".",
      );
      const strict = history && [TABS.session, ARCHIVE_TAB].includes(title);
      if (strict) check(columnCount <= 26, "Review extra columns before archiving sessions.");
      return {
        title,
        id: p.sheetId,
        height: rowCount,
        end: String.fromCharCode(64 + (strict ? columnCount : Math.min(columnCount, width + 1))),
        strict,
      };
    });
    const sheets = meta.sheets.map(({ properties: p }) => ({
      title: p.title,
      sheetId: p.sheetId,
      rowCount: p.gridProperties?.rowCount,
      columnCount: p.gridProperties?.columnCount,
    }));
    return {
      tabs: tabs.filter((t) => t.title !== ARCHIVE_TAB),
      sheets,
      archiveTab: tabs.find((t) => t.title === ARCHIVE_TAB),
    };
  }

  async function cells(ranges, strict = false) {
    const data = await call("get_spreadsheet_cells", {
      spreadsheet_id: fileId,
      ranges,
      cell_fields: "userEnteredValue,dataValidation,chipRuns" + (strict ? ",note" : ""),
    });
    check(data.spreadsheetId === fileId, "Unexpected spreadsheet.");
    return data;
  }

  async function chunk(tabs, start, size) {
    const ranges = tabs.map(
      (t) => `'${t.title}'!A${start + 1}:${t.end}${Math.min(start + size, t.height)}`,
    );
    const data = await cells(
      ranges,
      tabs.some((t) => t.strict),
    );
    check(
      data.spreadsheetId === fileId && data.sheets?.length === tabs.length,
      "Incomplete grid response.",
    );
    return tabs.map((tab) => {
      const sheet = data.sheets.find(
        ({ properties: p }) => p?.title === tab.title && p.sheetId === tab.id,
      );
      const grid = sheet?.data?.[0];
      check(
        sheet?.data?.length === 1 &&
          grid &&
          (grid.startRow ?? 0) === start &&
          (grid.startColumn ?? 0) === 0 &&
          (grid.rowData?.length ?? 0) <= Math.min(size, tab.height - start),
        "Misaligned memory grid.",
      );
      const expected = header(tab.title);
      const rows = (grid.rowData ?? []).map((r) => literalRow(r, expected.length));
      if (!start)
        check(
          expected.every((key, i) => rows[0]?.[i] === key),
          "Missing or altered header in " + tab.title + ".",
        );
      while (rows.length && !rows.at(-1).length) rows.pop();
      return rows;
    });
  }

  async function readTabs(active) {
    const tables = Object.fromEntries(active.map(({ title }) => [title, []]));
    const size = 500;
    // A short grid can be blank padding. Always visit later ranges to check for hidden gaps.
    for (let start = 0; active.length; start += size) {
      const chunks = await chunk(active, start, size);
      active = active.filter(({ title, height }, i) => {
        const rows = chunks[i];
        check(
          !rows.length || (tables[title].length === start && rows.every((r) => r.length)),
          "Gap in " + title + ".",
        );
        tables[title].push(...rows);
        return start + size < height;
      });
    }
    return tables;
  }

  async function read() {
    await version();
    return readTabs((await layout()).tabs);
  }

  async function pull({ previous, lastVersion, force, audit }) {
    const before = await version();
    if (!force && !audit && previous && before !== null && lastVersion === before)
      return { hit: true };
    const { tabs } = await layout();
    const derived = tabs.filter((t) => !writable.has(t.title));
    const incremental = !audit && derived.length && derived.every((t) => previous?.[t.title]);
    const tables = await readTabs(incremental ? tabs.filter((t) => writable.has(t.title)) : tabs);
    if (incremental)
      Object.assign(tables, await readIndexDelta({ tabs: derived, previous, cells }));
    check((await version()) === before, "Drive changed during sync. Retry from a fresh snapshot.");
    return { tables, version: before };
  }

  // A pending write may have been archived by another agent after a lost response.
  // Check IDs without transferring any historical text or derived data.
  async function excludeArchivedId(archive, id) {
    if (!archive) return;
    for (let offset = 0; offset < archive.height; offset += 10000) {
      const block = Math.min(10000, archive.height - offset);
      const data = await cells([
        "'" + ARCHIVE_TAB + "'!A" + (offset + 1) + ":A" + (offset + block),
      ]);
      const sheet = data.sheets?.[0],
        grid = sheet?.data?.[0];
      check(
        data.sheets?.length === 1 &&
          sheet.properties?.sheetId === archive.id &&
          sheet.properties.title === ARCHIVE_TAB &&
          sheet.data?.length === 1 &&
          grid &&
          (grid.startRow ?? 0) === offset &&
          !grid.startColumn &&
          (grid.rowData?.length ?? 0) <= block,
        "Incomplete archived ID range.",
      );
      const ids = (grid.rowData ?? []).map((row) => literalRow(row, 1)[0]);
      check(offset || ids[0] === COLUMNS[0], "Missing archive header.");
      check(
        !ids.slice(offset ? 0 : 1).includes(id),
        "ID already archived. Review history before retrying.",
      );
    }
  }

  async function append(tab, cells, expected) {
    check(
      readOnly === false && writable.has(tab),
      "Append blocked for this tab or read-only host.",
    );
    const width = header(tab).length;
    check(
      Array.isArray(cells) &&
        cells.length <= width &&
        cells.every((v) => typeof v === "string") &&
        cells[0]?.trim() &&
        cells.length >= (base.includes(tab) ? 6 : width),
      "Invalid append row.",
    );
    const values = Array.from({ length: width }, (_, i) => ({
      userEnteredValue: { stringValue: cells[i] ?? "" },
      userEnteredFormat: {
        numberFormat: { type: "TEXT" },
        verticalAlignment: "TOP",
        wrapStrategy: "WRAP",
      },
    }));
    const before = await version(true);
    if (expected) check(expected.version === before, "Drive changed before append.");
    const { tabs, archiveTab } = await layout();
    const target = tabs.find((s) => s.title === tab);
    check(target, "Cannot append to a missing tab.");
    if (tab !== "Relationships") await excludeArchivedId(archiveTab, cells[0]);
    if (expected && before === null) {
      const live = (await readTabs([target]))[tab];
      check(isDeepStrictEqual(live, expected.tables[tab]), "Target changed before append.");
    } else await chunk([target], 0, 1);
    const result = await call("batch_update_spreadsheet", {
      spreadsheet_id: fileId,
      requests: [
        {
          appendCells: {
            sheetId: target.id,
            rows: [{ values }],
            fields: "userEnteredValue,userEnteredFormat",
          },
        },
      ],
    });
    check(result.spreadsheetId === fileId, "Unconfirmed Drive append.");
  }

  // A row receipt is scoped to that tab. Never stamp unrelated cached rows
  // with a newer file version after a partial refresh.
  async function verifyAppend(tab) {
    await version();
    const target = (await layout()).tabs.find((t) => t.title === tab);
    check(target, "Missing receipt tab.");
    return (await readTabs([target]))[tab];
  }

  async function withHistory(writing = false) {
    const before = await version(writing);
    const { tabs, archiveTab, sheets } = await layout({ history: true });
    const tables = await readTabs(tabs);
    const archive = archiveTab && (await readTabs([archiveTab]))[ARCHIVE_TAB];
    check((await version(writing)) === before, "Drive changed during history read.");
    return { tables, sheets, archive, version: before };
  }

  async function history() {
    const { tables, archive } = await withHistory();
    return mergeArchive(tables, archive);
  }

  async function archiveSessions({ keepPerScope = 1, apply = false } = {}, beforeMove) {
    check(
      !apply || (apply === true && readOnly === false),
      "Archiving requires a designated writer.",
    );
    const first = await withHistory(apply);
    const plan = planArchive({ ...first, keepPerScope });
    const report = { moved: plan.moved, remaining: plan.remaining, applied: false };
    if (!apply || !plan.moved) return report;
    check(isDeepStrictEqual(first, await withHistory(true)), "Archive changed before move.");
    beforeMove?.();
    let after;
    try {
      const response = await call("batch_update_spreadsheet", {
        spreadsheet_id: fileId,
        requests: plan.requests,
      });
      check(response.spreadsheetId === fileId, "Unconfirmed archive move.");
      after = await withHistory(true);
    } catch (error) {
      throw new Error(
        error.message + " Archive outcome unknown. Inspect both tabs before retrying.",
      );
    }
    check(
      isDeepStrictEqual(after.tables.Sessions, plan.active) &&
        isDeepStrictEqual(after.archive, plan.archived),
      "Archive verification failed. Reconcile both tabs.",
    );
    return { ...report, applied: true, tables: after.tables, version: after.version };
  }
  return { version: () => version(), read, pull, append, verifyAppend, history, archiveSessions };
}
