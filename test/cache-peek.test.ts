import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";

const url = new URL("../skills/checkpoint-drive/scripts/cache.mjs", import.meta.url);
const { openCache, peekCache } = await import(url.href);
const queued = {
  version: "12",
  tables: { Decisions: [["D1", "Use fictional visitors."]] },
  pending: [{ tab: "Decisions", cells: ["D2", "Use placeholders."] }],
};

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "drive-peek-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, account: "fictional-account", fileId: "fictional-file" };
}

function contents(directory: string) {
  return readdirSync(directory)
    .sort()
    .map((file) => {
      const path = join(directory, file);
      return [file, statSync(path).mtimeMs, readFileSync(path)];
    });
}

test("inspection never creates an unknown directory, database or lease", (t) => {
  const config = fixture(t);
  assert.equal(peekCache({ ...config, directory: join(config.directory, "absent") }), undefined);
  assert.equal(peekCache(config), undefined);
  assert.deepEqual(readdirSync(config.directory), []);
});

test("inspection reads committed pending work without changing the cache or taking a lease", (t) => {
  const config = fixture(t);
  const writer = openCache(config);
  try {
    writer.write(queued);
    const before = contents(config.directory);
    assert.deepEqual(peekCache(config), queued);
    assert.equal(peekCache({ ...config, account: "other" }), undefined);
    assert.equal(peekCache({ ...config, fileId: "other" }), undefined);
    assert.deepEqual(contents(config.directory), before);
    assert.deepEqual(writer.status(), { version: "12", pending: 1 });
  } finally {
    writer.close();
  }
});

test("a verified uncached receipt is distinct from an unknown project", (t) => {
  const config = fixture(t);
  const writer = openCache({ ...config, maxBytes: 1 });
  try {
    writer.write(queued);
    assert.deepEqual(writer.recordVerified({ ...queued, pending: [] }), { cached: false });
  } finally {
    writer.close();
  }
  assert.deepEqual(peekCache(config), { cacheUnavailable: true });
});

test("inspection enforces private storage and snapshot metadata checks", (t) => {
  const config = fixture(t);
  const writer = openCache(config);
  try {
    writer.write(queued);
  } finally {
    writer.close();
  }
  const file = readdirSync(config.directory).find((name) => name.endsWith(".sqlite"))!;
  const path = join(config.directory, file);
  if (process.getuid) {
    chmodSync(config.directory, 0o750);
    assert.throws(() => peekCache(config), /private cache directory/);
    chmodSync(config.directory, 0o700);
    chmodSync(path, 0o640);
    assert.throws(() => peekCache(config), /private local cache file/);
    chmodSync(path, 0o600);
  }
  const db = new DatabaseSync(path);
  try {
    db.exec("UPDATE entries SET pending = 0");
  } finally {
    db.close();
  }
  assert.throws(() => peekCache(config), /Mismatched project cache/);
});
