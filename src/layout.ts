import { TABS, COLUMNS } from "./store.js";
const tabs = Object.entries(TABS);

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
