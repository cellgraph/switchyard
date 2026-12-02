# GitHub App and local reconciliation

Switchyard uses a read-only GitHub App to discover PRs in enabled repositories and observe their current lifecycle and exact-head CI. The same reconciler runs at startup, after authenticated notifications, on the configured interval, and on operator request.

## Register and install the App

1. Register a private GitHub App with the repository permissions below. Leave account and organization permissions unset.
2. Generate an App private key, store the PEM outside the repository with file mode `0600`, and record the App's **Client ID**. Install the App on the repositories you intend to enable. The numeric installation ID appears at the end of the installation settings URL.
3. For webhooks, set a reachable HTTPS URL ending in `/webhooks/github`. Forward it to the loopback receiver with the original JSON bytes and GitHub headers. Keep TLS verification enabled. Use the same high-entropy webhook secret in the App and the worker.
4. Subscribe to Pull request, Check run, Check suite and Status for lifecycle and CI notifications. Review and comment subscriptions are optional observation signals.

| Repository permission | Access             | REST reads                                                                    | Webhook subscriptions                                          |
| --------------------- | ------------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Metadata              | Read (automatic)   | Repository identity                                                           |                                                                |
| Pull requests         | Read               | List PRs, read PR details, reviews, review comments and conversation comments | Pull request, Pull request review, Pull request review comment |
| Issues                | Read if subscribed |                                                                               | Issue comment                                                  |
| Checks                | Read               | Check runs for the current head SHA                                           | Check run, Check suite                                         |
| Commit statuses       | Read               | Combined status for the current head SHA                                      | Status                                                         |

The client scopes each installation token to a single repository with Pull requests, Checks and Commit statuses read. It refreshes the cached token before expiration or after GitHub rejects a REST credential. GitHub supplies Metadata read automatically. At cutover, reduce any existing PR write grant to read and remove other repository write grants. Agents publish using their own GitHub identities. [GitHub App token scoping](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) · [GitHub webhook events](https://docs.github.com/en/webhooks/webhook-events-and-payloads)

## Configure enabled repositories

List each enabled repository once with its GitHub App installation ID. Multiple repositories may share an installation. Repository names and required-check keys are normalized to lowercase.

```json
{
  "reconcileIntervalMs": 60000,
  "repositories": [
    { "repository": "owner/repo", "installationId": 123456 },
    { "repository": "owner/tools", "installationId": 123456 }
  ],
  "requiredChecks": {
    "owner/repo": ["Quality checks"]
  }
}
```

The optional `requiredChecks` map uses enabled `owner/repo` keys and nonempty lists of unique check names. Missing configuration remains unknown. The worker records CI observations even for repositories without a required-check list. A shared name across producers and skipped, neutral or unrecognized check results remain unknown. Ruleset discovery, check producer identity and handoff policy are Phase D work.

Each sweep lists open PRs with pagination. An individual PR read determines whether the PR is open, non-draft and from its base repository. Authors can be people, bots or agents. Drafts wait until ready, and fork PRs are excluded. Previously tracked PRs are read individually even when absent from the open list, so the worker can observe closure, merge, reopening and eligibility changes. Periodic sweeps omit already confirmed merges unless a candidate or explicit hint names the PR. A failed listing is reported, and the worker continues individual reads for tracked and explicitly hinted PRs when GitHub allows them. [List pull requests](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests) · [Workflow state and lifecycle](state-model.md)

## Run the controller

Supply the App client ID and PEM path through the environment. Use a fresh database path. The default is `switchyard.sqlite` in the working directory.

```sh
export GITHUB_APP_CLIENT_ID=your-app-client-id
export GITHUB_APP_PRIVATE_KEY_PATH=/path/to/private-key.pem
export SWITCHYARD_DB_PATH=/path/to/switchyard.sqlite
npm start -- /path/to/switchyard.json
```

Set `GITHUB_WEBHOOK_SECRET` from your secret store to enable the receiver on `127.0.0.1`. The optional `SWITCHYARD_WEBHOOK_PORT` defaults to `3000`. Continuous operation always runs periodic sweeps, including when the webhook receiver is enabled. Set `reconcileIntervalMs` to an integer from 1 through 2,147,483,647 milliseconds or omit it for the 60-second default.

Use `npm start -- --worker-status` to inspect the worker and its tracked workflows. Stop the continuous worker before running `npm start -- --once /path/to/switchyard.json` against the same database. One-off mode performs one full sweep and exits. See the [operating guide](unattended.md).

### Webhook signals and recovery

The receiver validates headers, payloads and signatures and acknowledges valid requests with HTTP `202`. It uses only the repository, installation and optional PR number to request observation. PR opened, reopened, synchronize, closed, ready for review and converted to draft actions can signal one PR. Review and PR comment events can signal the same refresh. A check run or suite that names one PR can signal that PR. Other check events and commit status events signal a repository sweep. Notifications outside enabled repository and installation scope are ignored.

Acknowledgement means the request passed validation. The worker coalesces hints in memory and keeps signals that arrive during a running pass for the next pass. It reads the current PR lifecycle, head and CI from GitHub to converge after duplicate, delayed or out-of-order notifications. There are no stored webhook bodies, delivery IDs, receipts or processing outcomes. Startup and periodic sweeps recover missed notifications and cover observations deferred by API failures. For a live receiver check, inspect GitHub's delivery result and then check the worker's pass and PR status.

## Rate limits and retries

The client serializes reads per installation. Primary quota exhaustion defers that installation, including when a successful response reports zero remaining quota. Authentication rejection defers it for five minutes. Secondary throttling pauses API requests across the worker. The secondary wait starts at one minute and doubles on consecutive throttles, subject to longer GitHub deadlines. A full successful discovery or PR observation clears its own secondary streak. Disabled repositories, held workflows, confirmed merges and omitted untracked candidates lose below-limit retry ownership. The GitHub cooldown still applies.

SQLite retains rate-limit deadlines and scoped retry metadata across restart. A GitHub `Retry-After` can defer a token exchange for a repository, a discovery listing, one PR's reads or a shared CI endpoint at one commit. Transient failures and changing heads without a GitHub deadline get a 30-second cooldown. Upcoming signals or sweeps can retry after the deadline. Errors include the affected repository or PR and any known deadline.

After five secondary throttles, the pause persists across restarts and requires operator action. Stop the worker and run `npm start -- --resume-github` against the same database. This clears the operator pause and preserves the last cooldown. Start the worker again to reconcile. [GitHub REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit)

## Verification

Run `npm test` without App credentials. Offline fixtures sign notifications, send them to a loopback server and exercise the read-only REST client with a generated RSA key. A live App grant and receiver check remains part of deployment verification. Use a fresh SQLite path and run `--once` against an installed App to check discovery and compare tracked heads and check results with GitHub. The production GraphQL review thread integration is gated pending Phase D corroboration requirements and credential and rate-limit verification. [Plan 003 integration gates](plans/003-architectural-simplification.md#remaining-implementation-choices)

For [autonomous PR coordination](autonomous-pr-workflow.md#configure-a-repository), also grant **Issues: Read-only** and **Contents: Read-only**. The controller uses them to verify deferred issues and published commit ancestry and authenticated branch activity, respectively. Approve the updated App permissions on each installation before enabling coordination.

## Agent publication through Rex

The controller still requests repository-scoped read tokens for reconciliation. A coordinated Rex role may also receive a separate GitHub App installation token for native publication. The controller issues a fresh token for each attempt from the configured installation, the assignment repository, and its trusted role. It checks the returned repository, permissions and token validity before transferring a token. Implementers receive Contents and Pull requests write and Checks and Statuses read. Reviewers receive Contents, Checks and Statuses read and Pull requests write. Adjudicators receive Contents read and Pull requests and Issues write. GitHub supplies Metadata read. These are repository-level grants. Assignment instructions still define allowed operations and branch scope. GitHub's rules govern actual merge authorization, and Switchyard keeps the PR open for operator acceptance.

To stage an opt-in, use updated controller and executor releases and new named Rex placements with `"githubAuth": "installation"` inside their `rex` objects. Add `"githubAppBot": { "id": 360048809, "login": "cellgraph-switchyard[bot]" }` to the controller configuration and use that numeric ID for each opted-in role's `githubUserId`. Verify the configured bot belongs to the App behind the controller's existing client ID. Named role identities and native sessions remain separate even when their GitHub user ID is shared. Reviewers submit an exact-head `COMMENT` review. The bot cannot approve its own PR. Keep legacy mappings and executors reachable for outstanding claims and recovery. The recorded producer continues to govern evidence from an existing assignment. A reservation whose producer no longer matches the configured role pauses for operator direction. An eligible new assignment can use a new placement and producer after an authorized cutover.

Plan Implementer and PR roles obtain scope from their coordinated repository targets. A standalone `agent run` has no trusted repository-and-role scope. Starting or resuming an App placement with that command fails before dispatch. Legacy standalone and coordinated placements continue using operator-provided authentication. Supporting App-authenticated standalone turns would require an explicit operator-selected configured repository and a defined grant for that turn, stored with the assignment so a resume cannot silently widen access.

Use an HTTPS remote for the assigned repository. Rex copies a private per-attempt App request over the existing SSH connection. The executor consumes it and gives the native provider a private temporary GitHub CLI configuration for `gh` and Git's HTTPS credential helper. The environment contains the config path and non-secret settings. The token is in the private file. The App's no-reply identity supplies Git author and committer defaults, and commits are unsigned by default on App placement. Credential-bearing URLs, auth dumps, traces and separate native logins are unnecessary. The scope assumes a staged account with no ambient GitHub or SSH publishing credentials and working native Git and `gh` access to the temporary config. Keep Rex control and evidence paths outside native turn access when validating the provider sandbox.

A native agent with access to the temporary auth file or helper has the scoped bearer capability. Same-UID file permissions alone do not isolate it from other processes under that UID. The controller's App PEM, reconciliation tokens and SSH private key stay outside the executor account. A normal return or handled interruption removes the temporary GitHub CLI configuration. The controller removes a refused prelaunch App request, including during recovery when the dispatch owner is known to have exited. After a hard kill, lost transport or ambiguous launch, the controller or executor can retain a private temporary credential file or the staged attempt request. The token's GitHub expiry bounds its usability. Remove abandoned auth files once the attempt is quiescent and preserve its evidence. A value copied during a turn can be used until expiry.

Each authorized start or continuation receives one fresh token, including after a controller restart. GitHub expires the token in the ordinary course. If a subsequent Git or GitHub CLI command fails authentication or publication, the agent reports that failure through its normal outcome. Inspect possible publication through the existing workflow before authorizing a retry.

For an App Implementer attempt, the controller reads repository activity using its existing repository-scoped Contents read grant. It queries the exact branch ref and inspects one page of at most 100 entries. Initial publication requires a branch creation or push. Revision publication requires a push. In either case, a single activity entry must identify the exact full ref and destination commit SHA and name the assigned producer's numeric GitHub actor ID. The initial PR author and commit ancestry checks still apply. [GitHub repository activity API and permissions](https://docs.github.com/en/rest/repos/repos?apiVersion=2026-03-10#list-repository-activities)

If GitHub denies the read or the evidence is missing, conflicting or exceeds the page limit, the workflow holds for operator inspection. Use the existing plan association direction if the initial publication references need correction. For a PR revision, resume after corroborating the recorded publication. The PR outcome recovery direction accepts corrected references for an outstanding unknown Rex execution. If the installation cannot expose corroborating evidence, the hold remains and the operator resolves the access or workflow decision through existing controls. The reader uses the same scoped credential throughout.

Signatures are optional for App publication where the approved scope allows it. Record GitHub's signature status when available in operator acceptance evidence. Legacy Implementer attempts still require a verified signed commit with the assigned committer. Independent exact-head review and trusted CI still gate handoff. Leave the PR open for operator acceptance.

Live acceptance is operator-run. On the disposable fixture, verify native Git HTTPS and `gh`, each role's grants and actor, continued operation on a fresh attempt after expiry, expected denial outside scope, cleanup, independent exact-head review, and trusted CI. Exercise the actual pinned Rex transport and provider sandboxes. Keep only sanitized grants and evidence references. [Infrastructure isolation plan](https://github.com/cellgraph/switchyard-infra/blob/a9a0e55201435ab07bfd34a79c9003c9d36274d3/agent-execution-isolation-plan.md) · [GitHub App token documentation](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) · [GitHub CLI environment](https://cli.github.com/manual/gh_help_environment)
