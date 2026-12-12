import { HYBRID_HEADERS } from "../src/hybrid.js";
import { COLUMNS, TABS, type Kind } from "../src/store.js";

// Synthetic fixture for manual connector trials and offline assertions. No Drive IDs or URLs.
export function heron(extra = 0) {
  const tables: Record<string, string[][]> = {};
  for (const title of Object.values(TABS)) tables[title] = [[...COLUMNS]];
  for (const [title, header] of Object.entries(HYBRID_HEADERS)) tables[title] = [[...header]];
  function add(
    kind: Kind,
    id: string,
    status: string,
    text: string,
    scope = "project",
    supersedes = "",
    next = "",
  ) {
    tables[TABS[kind]].push([
      id,
      "2026-11-01T08:30:00Z",
      scope,
      status,
      text,
      "Silver Heron trial",
      supersedes,
      next,
      "",
    ]);
  }
  add("decision", "D1", "accepted", "Show real users in a walkthrough.");
  add(
    "decision",
    "D2",
    "accepted",
    "Use synthetic customer data for product demonstrations.",
    "project",
    "D1",
  );
  add("decision", "D3", "accepted", "Keep nightly database backups for thirty days.");
  add("decision", "D4", "accepted", "Process reimbursements in euros.", "billing");
  add("decision", "D5", "proposed", "Show fake users in a walkthrough.");
  add("decision", "D6", "accepted", "Deliver parcels by courier.");
  add("decision", "D7", "accepted", "Ship by bicycle.", "project", "D6");
  add("decision", "D8", "accepted", "Ship by van.", "project", "D6");
  add("decision", "D9", "accepted", "All invoices require two signatures.");
  add("decision", "D10", "accepted", "Give employees twenty days of annual leave.");
  add("decision", "D11", "accepted", "Encrypt archived files before uploading.");
  add("decision", "D12", "accepted", "Use recycled cardboard for packaging.");
  add("constraint", "C1", "active", "Obtain clearance before each public release.");
  add(
    "task",
    "T1",
    "in_progress",
    "Prepare the visitor kiosk.",
    "events",
    "",
    "Review the sample list.",
  );
  add("task", "T2", "done", "Show fake users in a walkthrough.");
  add("fact", "F1", "confirmed", "Admission is free for children under twelve.");
  add("fact", "F2", "confirmed", "The telescope is on the roof.");
  add("fact", "F3", "unverified", "The show may start early.");
  add("lesson", "L1", "observed", "A test print catches colour shifts.");
  add(
    "session",
    "S1",
    "checkpoint",
    "The welcome screen is ready.",
    "project",
    "",
    "Check visitor instructions.",
  );
  add("source", "R1", "active", "Fictional event handbook, chapter three.");
  tables.Entities.push(
    ["E1", "Visitor display", "foyer|lobby screen", "events"],
    ["E2", "Sample directory", "showcase roster", "project"],
  );
  tables.Relationships.push(
    ["E1", "depends_on", "E2"],
    ["E2", "governed_by", "D2"],
    ["T1", "uses", "E1"],
    ["E2", "derived_from", "R1"],
    ["E1", "related_to", "D1"],
  );
  const noun = ["Bicycle", "Tea", "Book", "Camera", "Pottery", "Clothing", "Linen", "Coffee"];
  const place = ["Oslo", "Tokyo", "Lima", "Dublin", "Seoul", "Toronto", "Berlin", "Rome"];
  for (let i = 0; i < extra; i++) {
    add(
      "fact",
      "X" + i,
      "confirmed",
      noun[i % 8] +
        " deliveries to " +
        place[(i >> 3) % 8] +
        " use warehouse " +
        (i + 1) +
        " on route " +
        (i % 17) +
        ".",
    );
  }
  return tables;
}
