/**
 * Translate one request from "checkpoint-drive bridge" into calls on an
 * authenticated host. API bindings are supplied by the host, never by a sheet.
 * Instantiate once per command. See docs/connectors.md for the five bindings.
 */
export function createDriveRelay(api, { folderId, readOnly = false } = {}) {
  const prefix = "PCK Memory — ";
  const mimeType = "application/vnd.google-apps.spreadsheet";
  const known = new Set();
  const fresh = new Set();
  const ids = new Map();
  const guard = (ok, msg) => {
    if (!ok) throw new Error(msg);
  };
  const validId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
  guard(!folderId || validId(folderId), "Invalid folder ID.");
  async function properties(id) {
    const meta = await api.metadata(id);
    guard(meta.spreadsheetId === id && Array.isArray(meta.sheets), "Missing spreadsheet metadata.");
    const tabs = meta.sheets.map((s) => ({
      id: s.properties.sheetId ?? 0,
      title: s.properties.title,
      height: s.properties.gridProperties?.rowCount,
    }));
    guard(
      tabs.every((t) => Number.isInteger(t.id) && t.title && Number.isInteger(t.height)),
      "Incomplete tab metadata.",
    );
    ids.set(
      id,
      tabs.map((t) => t.id),
    );
    return tabs;
  }
  function literalValues(row) {
    const values = (row.values ?? []).map((c) => {
      const input = c.userEnteredValue;
      guard(
        !c.dataValidation &&
          !c.chipRuns?.length &&
          (!input || typeof input.stringValue === "string"),
        "Expected literal plain text cells.",
      );
      return input?.stringValue ?? "";
    });
    while (values.length && values.at(-1) === "") values.pop();
    return values;
  }
  async function readChunk(id, tabs, start, size = 500) {
    const ranges = tabs.map(
      (t) =>
        "'" +
        t.title.replaceAll("'", "''") +
        "'!A" +
        (start + 1) +
        ":J" +
        Math.min(start + size, t.height),
    );
    const data = await api.cells(id, ranges);
    guard(data.spreadsheetId === id && Array.isArray(data.sheets), "Incomplete cell response.");
    return tabs.map((t) => {
      const item = data.sheets.find(
        (s) => s.properties.title === t.title && (s.properties.sheetId ?? 0) === t.id,
      );
      guard(
        item?.data?.length === 1 && (item.data[0].startRow ?? 0) === start,
        "Missing or misaligned grid data.",
      );
      const rows = item.data[0].rowData ?? [];
      return rows.map(literalValues);
    });
  }
  // Ordered matrices for the optional in-process resume adapter. Unlike a
  // whole tab, a link column commonly has hundreds of intervening blank rows.
  const hybridRanges = new Set([
    "'Entities'!A1:D",
    "'Relationships'!A1:C",
    "'Search Index'!A1:C",
    "'Embeddings'!A1:D",
  ]);
  async function readRanges(id, ranges) {
    const tabs = await properties(id);
    guard(new Set(tabs.map((t) => t.id)).size === tabs.length, "Duplicate tab ID.");
    const result = ranges.map(() => []);
    const batch = new Map();
    async function flush() {
      const data = await api.cells(
        id,
        [...batch.values()].map((b) => b.range),
      );
      guard(data.spreadsheetId === id && Array.isArray(data.sheets), "Incomplete cell response.");
      for (const sheet of data.sheets) {
        for (const grid of sheet.data ?? []) {
          const key = [
            sheet.properties.sheetId ?? 0,
            grid.startRow ?? 0,
            grid.startColumn ?? 0,
          ].join();
          const part = batch.get(key);
          guard(part && part.title === sheet.properties.title, "Misaligned grid data.");
          batch.delete(key);
          const rows = (grid.rowData ?? []).map(literalValues);
          guard(rows.length <= part.height, "Unexpected grid height.");
          while (rows.length && !rows.at(-1).length) rows.pop();
          if (rows.length) {
            const out = result[part.index];
            while (out.length < part.offset) out.push([]);
            for (const [i, cells] of rows.entries()) out[part.offset + i] = cells;
          }
        }
      }
      guard(!batch.size, "Missing grid data.");
    }
    for (const [index, range] of ranges.entries()) {
      const match = hybridRanges.has(range)
        ? /^'(.+)'!(A)(1):(C|D)$/.exec(range)
        : /^'(Decisions|Facts|Constraints|Tasks|Lessons|Sessions|Sources)'!(A|G)(\d+):(D|G|J)(\d*)$/.exec(
            range,
          );
      guard(match, "Unexpected memory range.");
      const [, title, from, row, to, end] = match;
      const tab = tabs.find((t) => t.title === title);
      guard(tab, "Missing memory tab.");
      const first = Number(row);
      const last = end ? Number(end) : tab.height;
      guard(first > 0 && last >= first && last <= tab.height, "Range outside grid.");
      for (let start = first; start <= last; start += 500) {
        const key = [tab.id, start - 1, from === "G" ? 6 : 0].join();
        // Two ranges may overlap, e.g. a selected record at A2 followed
        // by index revalidation at A2. Grid coordinates must be unique.
        if (batch.size >= 12 || batch.has(key)) await flush();
        const stop = Math.min(start + 499, last);
        batch.set(key, {
          range: `'${title}'!${from}${start}:${to}${stop}`,
          index,
          title,
          offset: start - first,
          height: stop - start + 1,
        });
      }
    }
    if (batch.size) await flush();
    return result;
  }
  return async function dispatch({ method, args }) {
    const { id } = args;
    if (method === "search") {
      guard(args.folderId === folderId && args.prefix === prefix, "Scope mismatch.");
      const q = [
        "trashed = false",
        "mimeType = '" + mimeType + "'",
        "name contains '" + prefix + "'",
      ];
      if (folderId) q.push("'" + folderId + "' in parents");
      const files = [],
        seen = new Set();
      let token;
      do {
        const result = await api.search(q.join(" and "), token);
        guard(!result.incompleteSearch && Array.isArray(result.files), "Search incomplete.");
        for (const f of result.files) {
          if (!f.name.startsWith(prefix)) continue;
          guard(
            validId(f.id) &&
              f.mimeType === mimeType &&
              (!folderId || f.parents?.includes(folderId)),
            "Unexpected project outside the configured scope.",
          );
          known.add(f.id);
          files.push({ id: f.id, name: f.name, url: f.url });
        }
        token = result.nextPageToken;
        guard(!token || !seen.has(token), "Drive returned a duplicate page.");
        if (token) seen.add(token);
      } while (token);
      return { files, complete: true };
    }
    if (method === "create") {
      guard(
        !readOnly && args.folderId === folderId && args.name.startsWith(prefix),
        "Project creation not permitted.",
      );
      const file = await api.create(args.name, mimeType, folderId);
      guard(
        validId(file.id) && file.name === args.name && !known.has(file.id),
        "Creation unconfirmed. Inspect Drive before retrying.",
      );
      fresh.add(file.id);
      known.add(file.id);
      return file;
    }
    guard(known.has(id), "Unknown project ID.");
    if (method === "ranges") {
      return { values: await readRanges(id, args.ranges), complete: true };
    }
    if (method === "metadata") {
      guard(fresh.has(id), "Only newly created projects can be initialized.");
      const sheets = await properties(id);
      guard(sheets.length === 1, "Expected a single new tab.");
      const [rows] = await readChunk(id, sheets, 0, 3);
      return {
        sheets: sheets.map(({ id, title }) => ({ id, title })),
        blank: !rows.some((r) => r.length),
      };
    }
    if (method === "read") {
      const meta = await properties(id);
      const sheets = args.tabs.map((title) => {
        const t = meta.find((t) => t.title === title);
        guard(t, "Missing memory tab.");
        return { ...t, values: [] };
      });
      let active = sheets;
      for (let start = 0; active.length; start += 500) {
        const chunks = await readChunk(id, active, start);
        active = active.filter((t, i) => {
          const rows = chunks[i];
          while (rows.length && !rows.at(-1).length) rows.pop();
          guard(!rows.length || t.values.length === start, "Gap in memory rows.");
          t.values.push(...rows);
          return start + 500 < t.height;
        });
      }
      return {
        sheets: sheets.map(({ id, title, values }) => ({ id, title, values })),
        complete: true,
      };
    }
    if (method === "batch") {
      guard(!readOnly && ids.has(id), "Writing is disabled or metadata is missing.");
      const req = args.requests;
      guard(
        Array.isArray(req) && req.length && req.every((r) => Object.keys(r).length === 1),
        "Invalid batch.",
      );
      if (fresh.has(id)) {
        const init = new Set([
          "updateSheetProperties",
          "addSheet",
          "updateCells",
          "repeatCell",
          "updateDimensionProperties",
        ]);
        guard(
          req.every((r) => init.has(Object.keys(r)[0])),
          "Unexpected initialization request.",
        );
        fresh.delete(id);
      } else {
        guard(
          req.length === 1 &&
            req[0].appendCells &&
            ids.get(id).includes(req[0].appendCells.sheetId),
          "Expected one append.",
        );
      }
      await api.batch(id, req);
      return { ok: true };
    }
    throw new Error("Unsupported host request.");
  };
}
