# Contributing to Checkpoint Drive

A useful first contribution is a read-only adapter for a host that already connects to Google Drive. For example, if you use Claude, first check whether your particular host can run a subprocess and expose Drive search and raw Sheets grid data to it. A document preview alone cannot verify a decision record. Document any missing capabilities before claiming support.

## Contribute a client test

Pick one client from the [testing table](README.md#community-agent-tests). Run the [four-chat exercise](docs/community-testing.md). A test contribution is one new result file and its generated table update. Include the linked issue, what you observed and the privacy declaration in your pull request. A comment alone cannot change the table.

Keep fixes and reusable regression tests in a separate pull request. Show how to reproduce the failure with fictional inputs, add a test and check that the fix passes. Maintainers [review every report](docs/maintainer-review.md), including failures. Never post credentials, private links, full transcripts or the fixture itself.

## Work on the Codex skill

Install only the folder `skills/checkpoint-drive` to exercise the native Google Drive path. The instructions and local references must be sufficient without a checkout, package installation or secondary sign-in. Check that a fresh session resumes a fictional project by name and distinguishes a current decision from its predecessor and a proposal. Never use production records in a test.

For changes to the decision logic, edit the shared TypeScript sources and run `npm run build:skill`. Commit the regenerated `skills/checkpoint-drive/scripts/resolve.mjs` with the source change. The test suite checks that it is current and works when isolated from the package.

## Build a host adapter

1. Keep authentication in the host. In `integrations/`, map its existing tools to the bindings in [drive-relay.mjs](integrations/drive-relay.mjs). Start with `search`, `metadata` and `cells`. Preserve pagination, folder scope, numeric tab IDs and literal cell values. Fail on incomplete responses.
2. Run one bridge command per tool call. For a fictional fixture, use `node dist/cli.js --read-only --folder fixture_folder bridge resume_project '{"project":"Atlas"}'`. Create one dispatcher per command with `createDriveRelay(api, { folderId: "fixture_folder", readOnly: true })`. Reuse it for every request in that command.
3. Read newline-delimited JSON from the child's stdout. For each `request`, call the dispatcher and send one line to stdin with the same `id` and either `result` or a generic `error`. Return the final `result` only after a successful exit. See [the bridge implementation](src/bridge.ts) and [protocol tests](test/bridge.test.ts).
4. Add `create` and `batch` only if the host supports confirmed writes. Preserve the engine's readback check. An uncertain write needs reconciliation before any retry.

## Test and submit

Use Node.js 22.14 or newer. From the repository root, run the following.

```sh
npm ci
npm run check
npm test
```

Add a mocked host test in `test/*.test.ts`. Show that a fresh Atlas session finds an accepted decision, an incomplete search fails, and read-only mode blocks writes. For write support, also test an unsuccessful readback. Tests must run without a Google account.

Use invented projects, file IDs and records throughout. Keep credentials, real IDs, screenshots of private data, connector transcripts and raw errors out of commits, issues and pull requests.

In the pull request, name the host and version, list supported operations and limits, and include setup steps plus test results. Distinguish mocked coverage from any checks you ran in an isolated test account.
