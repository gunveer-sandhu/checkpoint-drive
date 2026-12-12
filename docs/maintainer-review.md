# Reviewing community tests

**Keep the merge decision with a maintainer.** A contributor submits evidence through a pull request. The result can be a pass, an observed problem or a blocker. Merging the report records an observation. It does not certify a client or require closing its testing issue.

## Repository setup

The main branch requires a pull request and a passing **Reports and offline tests** check for everyone, including the owner. The maintainer can merge after resolving review threads without a second approval.

1. Review the owner in [CODEOWNERS](../.github/CODEOWNERS) and the [workflow](../.github/workflows/community-checks.yml). Keep the workflow and validator in sync. Let the job run once before selecting the required check.
2. In a [branch ruleset](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) for `main`, require a pull request, the successful **Reports and offline tests** check from GitHub Actions, current branch state and resolution of review conversations. Block deletion and force pushes. Keep auto-merge disabled.
3. For a team with another trusted reviewer, require one approving code owner review and dismiss stale approvals after new commits. A [PR author cannot approve their own work](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/approving-a-pull-request-with-required-reviews). As the sole maintainer, retain manual merge control, restrict repository write access and avoid a blanket approval rule that would block your own maintenance PRs. CODEOWNERS routes requests. Branch rules enforce them.
4. Keep the Actions token read-only. Review first-time contributor workflow requests before running them. Use the standard hosted Linux runner in this public repository. The workflow requests no secrets, uploads no artifacts, uses no paid AI or Drive APIs and never posts issues or merges code. [Standard public runners are free](https://docs.github.com/en/billing/concepts/product-billing/github-actions). A volunteer's own agent subscription or API usage is separate.
5. Generate drafts with `npm run --silent compat:issues`. Search for existing issues first. Reuse the existing testing issue for a client when possible. Suggested labels are `help wanted`, `testing` and `compatibility`. Use `good first issue` if setup is documented well enough for a new contributor. Add each confirmed issue number to its roster entry and regenerate the README. Entries without a number link to a title search.

## Review checklist

- Confirm the linked issue matches the client and remains relevant. Check that one real client, version and platform were used across fresh chats. Ask how the contributor isolated the fixture if unclear.
- Review the new record and table diff. Reject private details in any attachment or comment. Never require screenshots, account access, full logs or credentials.
- Compare chat C with the replacement decision and chat D with the handoff and open proposal. An agent that needed a hint about the day did not pass C. Clarify mismatches between stored checks and human observations. The JSON alone cannot establish that the host actually ran.
- Check that the PR contains one new report and only the generated README change. For an honest failure, merge the evidence if it is useful and keep the issue open for a fix. Request a separate reproducer or code change when appropriate. Close the issue after the desired coverage has been reviewed.
- For automation, scripts or dependencies, inspect those changes separately. Require a reproducible regression test for a behavior change. Never let a report modify its own checker.

## What automation checks

The [validator](../scripts/compatibility.mjs) rejects unexpected fields, invalid dates, unsupported outcomes, unknown clients, duplicate report paths, edits to past reports and manual table changes. A report PR must link an issue and include the attestation. The validator from the base branch checks the merge diff. The normal offline test suite runs as well. The check matches the issue number to the roster. Verify the issue is still relevant and assess the reported observations manually.

The README shows the newest UTC test day for each OS on the current Checkpoint Drive release. Different client versions on that day can appear together. The report links preserve earlier history. A new release shows **Retest needed** until a new result arrives. A new PR can submit a result up to 30 days old for the current release. These are project review policies.

| Status | Interpretation |
| --- | --- |
| Awaiting report | No merged result for this exercise |
| Pass reported | The five fixture checks and all three observations passed |
| Needs follow-up | A check or observed answer differed from the exercise |
| Blocked | The tester could not complete at least one observation |
| Retest needed | Results exist only for a different Checkpoint Drive release |

## Local commands

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run compat:check
npm run check
npm test
```

Run `npm run compat:refresh` when the roster or package version changes. A new agent needs an ID, name, public setup URL and short setup note in the [roster](../compatibility/agents.json), plus its [setup reference](agent-setup.md). Keep records for older agents. To test a proposed report on a committed local merge, run `npm run compat:check -- --base BASE_COMMIT_SHA`. The GitHub event supplies the PR description checks in CI.
