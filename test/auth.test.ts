import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, chmod, mkdtemp, readFile, stat, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { OAuth2Client, type GetTokenOptions } from "google-auth-library";
import { login, tokenProvider } from "../src/auth.js";

const scope = "https://www.googleapis.com/auth/drive.file";
const desktop = { client_id: "fixture-client", client_secret: "fixture-secret" };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "checkpoint-auth-"));
  const dir = join(root, "local");
  const old = process.env.CHECKPOINT_DRIVE_HOME;
  process.env.CHECKPOINT_DRIVE_HOME = dir;
  t.after(async () => {
    if (old === undefined) delete process.env.CHECKPOINT_DRIVE_HOME;
    else process.env.CHECKPOINT_DRIVE_HOME = old;
    await rm(root, { recursive: true, force: true });
  });
  const file = join(root, "client.json");
  await writeFile(
    file,
    JSON.stringify({ installed: { ...desktop, auth_uri: "https://unused.invalid" } }),
  );
  const log: string[] = [];
  let open!: (url: URL) => void;
  const link = new Promise<URL>((resolve) => {
    open = resolve;
  });
  t.mock.method(console, "error", (s: string) => {
    log.push(s);
    if (s.includes("https://")) open(new URL(s.slice(s.indexOf("https://"))));
  });
  return { file, dir, path: join(dir, "credentials.json"), log, link };
}

function callback(url: URL, fields: Record<string, string>) {
  const redirect = new URL(url.searchParams.get("redirect_uri")!);
  assert.equal(redirect.hostname, "127.0.0.1");
  redirect.search = new URLSearchParams({ state: url.searchParams.get("state")!, ...fields }).toString();
  return fetch(redirect);
}

test("desktop consent, loopback state, PKCE, restricted persistence and offline refresh", async (t) => {
  const f = await fixture(t);
  let exchanged: GetTokenOptions | undefined;
  t.mock.method(OAuth2Client.prototype, "getToken", async (options: GetTokenOptions) => {
    exchanged = options;
    return { tokens: { access_token: "fixture-access", refresh_token: "fixture-refresh", scope } };
  });
  const signIn = login(f.file);
  const url = await f.link;
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("scope"), scope);
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(url.searchParams.get("state")!.length > 30);
  assert.equal((await callback(url, { state: "wrong", code: "ignored" })).status, 400);
  assert.equal((await callback(url, { code: "fixture-code" })).status, 200);
  await signIn;
  assert.equal(exchanged?.code, "fixture-code");
  assert.equal(exchanged?.redirect_uri, url.searchParams.get("redirect_uri"));
  assert.equal(
    createHash("sha256").update(exchanged!.codeVerifier!).digest("base64url"),
    url.searchParams.get("code_challenge"),
  );
  assert.doesNotMatch(f.log.join(""), /fixture-(access|code|refresh|secret)/);
  const persisted = JSON.parse(await readFile(f.path, "utf8"));
  assert.deepEqual(persisted, { ...desktop, refresh_token: "fixture-refresh" });
  if (process.platform !== "win32") {
    assert.equal((await stat(f.dir)).mode & 0o777, 0o700);
    assert.equal((await stat(f.path)).mode & 0o777, 0o600);
  }
  t.mock.method(OAuth2Client.prototype, "getAccessToken", async function (this: OAuth2Client) {
    return { token: this.credentials.refresh_token === "fixture-refresh" ? "fixture-new" : "" };
  });
  assert.equal(await tokenProvider()(), "fixture-new");
  if (process.platform !== "win32") {
    await chmod(f.path, 0o644);
    await assert.rejects(tokenProvider()(), /not private/);
  }
});

test("a cancelled sign-in never exchanges a code or stores credentials", async (t) => {
  const f = await fixture(t);
  const exchange = t.mock.method(OAuth2Client.prototype, "getToken", async () => {});
  const outcome = assert.rejects(login(f.file), /declined/);
  const response = await callback(await f.link, { error: "access_denied" });
  assert.equal(response.status, 400);
  await outcome;
  assert.equal(exchange.mock.callCount(), 0);
  await assert.rejects(access(f.path));
});

test("Google request errors are redacted and cannot replace a good session", async (t) => {
  const f = await fixture(t);
  const exchange = t.mock.method(OAuth2Client.prototype, "getToken", async () => {
    return { tokens: { refresh_token: "fixture-refresh", scope } };
  });
  const first = login(f.file);
  await callback(await f.link, { code: "fixture-code" });
  await first;
  const before = await readFile(f.path, "utf8");
  let resolveUrl!: (url: URL) => void;
  const next = new Promise<URL>((resolve) => {
    resolveUrl = resolve;
  });
  t.mock.method(console, "error", (s: string) => resolveUrl(new URL(s.split("\n")[1])));
  exchange.mock.mockImplementation(async () => {
    throw new Error("fixture-secret");
  });
  const outcome = assert.rejects(login(f.file), (err) => {
    assert.match(String(err), /Google could not complete/);
    assert.doesNotMatch(String(err), /fixture-secret/);
    return true;
  });
  await callback(await next, { code: "fixture-code" });
  await outcome;
  assert.equal(await readFile(f.path, "utf8"), before);
  t.mock.method(OAuth2Client.prototype, "getAccessToken", async () => {
    throw new Error("fixture-refresh");
  });
  await assert.rejects(tokenProvider()(), (err) => {
    assert.match(String(err), /Google authorization failed/);
    assert.doesNotMatch(String(err), /fixture-refresh/);
    return true;
  });
});

test("unconfigured clients fail without an interactive MCP prompt", async (t) => {
  const f = await fixture(t);
  await assert.rejects(tokenProvider()(), /checkpoint-drive auth/);
  await writeFile(f.file, JSON.stringify({ web: desktop }));
  await assert.rejects(login(f.file), /Desktop app/);
  assert.deepEqual(f.log, []);
});

for (const scenario of [
  {
    name: "permissions differ",
    tokens: { scope: "unexpected", refresh_token: "fixture-refresh" },
    error: /permissions/,
  },
  { name: "offline access missing", tokens: { scope }, error: /offline access/ },
]) {
  test(`sign-in refuses to persist when ${scenario.name}`, async (t) => {
    const f = await fixture(t);
    t.mock.method(OAuth2Client.prototype, "getToken", async () => ({ tokens: scenario.tokens }));
    const outcome = assert.rejects(login(f.file), scenario.error);
    await callback(await f.link, { code: "fixture-code" });
    await outcome;
    await assert.rejects(access(f.path));
  });
}
