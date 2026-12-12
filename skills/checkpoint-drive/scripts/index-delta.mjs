// Only the generated payload is reusable. Editable memory and graph rows are always
// read by the transport. A full audit also reads the two generated payload columns.
import { HYBRID_HEADERS, MODEL_ID } from "./resolve.mjs";

const names = ["Search Index", "Embeddings"];
const letter = (offset) => String.fromCharCode(65 + offset);
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const changed = "Generated index changed during sync. Retry from a fresh snapshot.";
const validId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// MiniLM's packed signed zero is byte 128. A zero-length direction is unusable.
const zeroVector = btoa(String.fromCharCode(128).repeat(384));

function check(ok, message = "Incomplete or misaligned generated index grid.") {
  if (!ok) throw new Error(message);
}

function block(tab, start, end, left = 0, right = tab.width) {
  return { tab, start, end, left, right };
}

// Match by actual sheet identity and start coordinates. Sheets may group several
// GridData objects under the same sheet and omit trailing empty rows and cells.
async function read(cells, blocks) {
  const ranges = blocks.map(
    ({ tab, start, end, left, right }) =>
      `'${tab.title}'!${letter(left)}${start + 1}:${letter(right - 1)}${end}`,
  );
  const result = await cells(ranges);
  check(!result?.truncated && Array.isArray(result?.sheets));
  const pending = new Set(blocks);
  const rows = new Map();
  for (const { properties: p, data } of result.sheets) {
    check(Array.isArray(data) && data.length);
    for (const grid of data) {
      const b = blocks.find(
        ({ tab, start, left }) =>
          tab.id === p?.sheetId &&
          tab.title === p.title &&
          start === (grid?.startRow ?? 0) &&
          left === (grid?.startColumn ?? 0),
      );
      check(grid && b && pending.delete(b));
      const height = p.gridProperties?.rowCount;
      check(height === undefined || height === b.tab.height, changed);
      const records = grid.rowData ?? [];
      check(Array.isArray(records) && records.length <= b.end - b.start);
      rows.set(
        b,
        records.map((row) => {
          const values = row.values ?? [];
          check(Array.isArray(values) && values.length <= b.right - b.left);
          const strings = values.map((cell) => {
            const v = cell.userEnteredValue;
            check(
              !cell.dataValidation &&
                !cell.chipRuns?.length &&
                (!v ||
                  (typeof v.stringValue === "string" &&
                    v.stringValue.length <= 50000 &&
                    Object.keys(v).length === 1)),
              "Expected literal generated index cells.",
            );
            return v?.stringValue ?? "";
          });
          while (strings.at(-1) === "") strings.pop();
          check(
            !strings.length || b.left + strings.length <= b.tab.header.length,
            "Unexpected extra generated index column.",
          );
          return strings;
        }),
      );
    }
  }
  check(!pending.size);
  return blocks.map((b) => rows.get(b));
}

const pageSize = 2000;
async function markers(tabs, cells) {
  const byTab = Object.fromEntries(tabs.map(({ title }) => [title, []]));
  const seen = new Map(tabs.map((tab) => [tab, new Set()]));
  for (let start = 1; start === 1 || tabs.some((t) => start < t.height); start += pageSize) {
    const blocks = [];
    for (const tab of tabs) {
      if (start === 1) blocks.push(block(tab, 0, 1));
      if (start >= tab.height) continue;
      const end = Math.min(start + pageSize, tab.height);
      blocks.push(block(tab, start, end, 0, tab.header.length - 1));
      if (tab.width > tab.header.length) blocks.push(block(tab, start, end, tab.header.length));
    }
    const data = await read(cells, blocks);
    blocks.forEach(({ tab, start, left }, i) => {
      const rows = data[i];
      if (left) return; // Extra column checked during decoding.
      if (start === 0) {
        check(same(rows[0] ?? [], tab.header), "Missing or altered header in " + tab.title);
        return;
      }
      const out = byTab[tab.title];
      rows.forEach((row, j) => {
        if (!row.length) return;
        check(out.length === start + j - 1, "Gap in " + tab.title);
        check(validId.test(row[0]) && !seen.get(tab).has(row[0]), "Invalid or duplicate index ID.");
        seen.get(tab).add(row[0]);
        out.push(row);
      });
    });
  }
  return byTab;
}

function reusable(tab, grid) {
  const byId = new Map();
  if (!Array.isArray(grid?.[0]) || !same(grid[0], tab.header)) return byId;
  for (const row of grid.slice(1)) {
    if (!Array.isArray(row) || !row[0]) continue;
    const payload = row.at(-1);
    const valid =
      !byId.has(row[0]) &&
      row.length === tab.header.length &&
      row.every((v) => typeof v === "string" && v.length > 0 && v.length <= 50000) &&
      (tab.title !== "Embeddings" ||
        (row[2] === MODEL_ID && /^[A-Za-z0-9+/]{512}$/.test(payload) && payload !== zeroVector));
    byId.set(row[0], valid ? row : undefined);
  }
  return byId;
}

/** Read markers first, then just the changed generated rows, preserving live order. */
export async function readIndexDelta({ tabs, previous, cells }) {
  check(
    Array.isArray(tabs) &&
      tabs.length === names.length &&
      new Set(tabs.map((t) => t.id)).size === 2,
  );
  const layout = names.map((title) => {
    const tab = tabs.find((t) => t.title === title);
    const header = HYBRID_HEADERS[title];
    check(
      Number.isInteger(tab?.id) &&
        tab.id >= 0 &&
        Number.isSafeInteger(tab.height) &&
        tab.height >= 1 &&
        [letter(header.length - 1), letter(header.length)].includes(tab.end),
    );
    return { ...tab, header, width: tab.end.charCodeAt(0) - 64 };
  });
  const keys = await markers(layout, cells);
  const out = {};
  const missing = [];
  for (const tab of layout) {
    const { title, header } = tab;
    const old = reusable(tab, previous?.[title]);
    const rows = [[...header]];
    out[title] = rows;
    for (const key of keys[title]) {
      const cached = old.get(key[0]);
      if (cached && same(cached.slice(0, -1), key)) {
        rows.push(cached.slice());
      } else {
        const last = missing.at(-1);
        if (last?.tab === tab && last.end === rows.length && last.end - last.start < 500)
          last.end++;
        else missing.push(block(tab, rows.length, rows.length + 1));
        rows.push(null);
      }
    }
  }
  for (let i = 0; i < missing.length;) {
    const batch = [];
    let count = 0;
    while (i < missing.length && batch.length < 24) {
      const b = missing[i];
      if (count + b.end - b.start > 500) break;
      count += b.end - b.start;
      batch.push(b);
      i++;
    }
    const data = await read(cells, batch);
    batch.forEach(({ tab, start, end }, j) => {
      check(data[j].length === end - start, changed);
      data[j].forEach((row, k) => {
        const key = row.slice(0, tab.header.length - 1);
        while (key.at(-1) === "") key.pop();
        check(same(key, keys[tab.title][start + k - 1]), changed);
        out[tab.title][start + k] = row;
      });
    });
  }
  // A single marker response is already a snapshot. With multiple requests even
  // an unchanged cached row may have moved or disappeared while we were reading.
  if (missing.length || layout.some((t) => t.height > pageSize + 1)) {
    const fresh = await markers(layout, cells);
    check(
      names.every(
        (t) => keys[t].length === fresh[t].length && keys[t].every((k, i) => same(k, fresh[t][i])),
      ),
      changed,
    );
  }
  return out;
}
