import assert from "node:assert/strict";
import test from "node:test";

const { connectedDrive } = await import(new URL("../integrations/connected.mjs", import.meta.url).href);

test("Node host uses structured Drive actions without Google sign-in, scoped and read-only by default", async () => {
  const calls: string[] = [];
  const app = connectedDrive(
    {
      async search(args: { special_filter_query_str: string; best_effort_fetch: boolean }) {
        calls.push(args.special_filter_query_str);
        assert.equal(args.best_effort_fetch, false);
        return {
          structuredContent: {
            results: [
              {
                id: "fakeSheet",
                title: "PCK Memory — Atlas",
                parent_ids: ["fixture"],
                mime_type: "application/vnd.google-apps.spreadsheet",
                display_url: "https://docs.google.com/spreadsheets/d/fakeSheet/edit",
              },
            ],
          },
        };
      },
    },
    { folderId: "fixture" },
  );
  const response = await app.run("list_projects");
  assert.equal(response.projects[0].name, "Atlas");
  assert.match(calls[0], /'fixture' in parents/);
  await assert.rejects(app.run("create_project", { name: "Orion" }), /read-only/);
  assert.equal(calls.length, 1);
});

test("a host connector error fails closed without returning private error text", async () => {
  const app = connectedDrive({
    async search() {
      return { isError: true, content: "private-example" };
    },
  });
  await assert.rejects(
    app.run("list_projects"),
    (e: Error) => e.message.includes("confirmed result") && !e.message.includes("private-example"),
  );
});
