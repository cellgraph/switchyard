# Operating autonomous PR workflows

Switchyard enrolls an open, non-draft, same-repository PR in a repository with PR coordination enabled. PR authors can be people or automation. The controller observes GitHub through a read-only App. Named native agents own reviews, adjudication, issues, source changes, validation, commits and pushes. The GitHub PR remains open for human acceptance.

## Configure a repository

Use one controller on the provisioned controller VM under the `switchyard` account. Prepare the agent VM under `exedev` as described in the [native execution guide](agent-sessions.md#rex-placement-on-linux). Native login, tool permissions, network access, checkout access and any optional signing setup belong to the execution account. Use a dedicated Rex session with an agent-owned private state directory. Start from a checkout of the trusted base branch and let each agent manage its assignment worktree. Keep the role entries distinct in the named agent file. They can use the same Rex endpoint and runtime account. Switchyard uses separate native review and adjudication sessions and can continue a known Implementer session on the same placement.

Add `prWorkflows` to the normal controller config to enable dispatch. `agentsFile` is relative to the controller config file. The following example assumes a prepared `agents.json` with named Rex placements for the three entries.

```json
{
  "reconcileIntervalMs": 30000,
  "repositories": [{ "repository": "owner/repo", "installationId": 1234 }],
  "requiredChecks": {
    "owner/repo": ["Quality checks"]
  },
  "agentsFile": "agents.json",
  "prWorkflows": {
    "owner/repo": {
      "reviewer": { "agent": "remote-reviewer", "githubUserId": 101 },
      "adjudicator": { "agent": "remote-adjudicator", "githubUserId": 102 },
      "implementer": { "agent": "remote-implementer", "githubUserId": 103 },
      "checkApps": { "Quality checks": 15368 }
    }
  }
}
```

Use numeric GitHub account IDs from `gh api users/LOGIN --jq .id`. Each identity needs the GitHub access its role uses. For a legacy placement, the configured Implementer must be the linked committer on a verified signed commit. For an App placement, GitHub must identify the configured Implementer as the actor who pushed the exact publication SHA to the PR branch. Get check App IDs from `gh api repos/OWNER/REPO/commits/SHA/check-runs`. Provide a required check name and App ID for every required Check Run. A missing or ambiguous run holds readiness. Commit statuses alone cannot satisfy an App-pinned check. Repositories without a `prWorkflows` entry retain GitHub observation.

Repository-scoped installation tokens for PR coordination request read access to Pull requests, Checks, Commit statuses, Issues and Contents. Install the App on each enabled repository and approve those permissions on the installation. Issues support deferred findings. Contents supports corroboration of published commits, including authenticated branch activity and ancestry. See the [GitHub App operating guide](github-app.md). The controller uses REST for these reads.

Keep the configuration and SQLite state private. Configure each placement's native permissions and GitHub credentials for its task. Coordinated Rex roles can opt into [App publication](github-app.md#agent-publication-through-rex). Use the existing subscription logins. A model's result supplies references for verification. It confers no authority to change workflow state or grant execution. Autonomous dispatch is sequential. Reconciliation continues while a native turn runs and checks outstanding Rex attempts before assigning another PR. Run continuous polling to pick up changes and progress through assignments. Webhooks can reduce latency.

## Inspect and direct a workflow

Run these commands against the controller's SQLite path. Quote ids containing `#`. The commands print JSON for use by humans or agents.

| Command after `npm start --silent --`                                                                        | Effect                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow list`                                                                                              | Lists observed workflows, lifecycle, readiness, remaining capacity and queued explicit requests.                                                                     |
| `workflow attention`                                                                                         | Lists operator holds with the reason, evidence references and requested action.                                                                                      |
| `workflow inspect 'owner/repo#12'`                                                                           | Shows the exact current head, checks, review references, assignments, executions and history.                                                                        |
| `workflow initiate 'owner/repo#12' /path/to/controller.json`                                                 | Queues an idempotent explicit request under the same eligibility policy as discovery.                                                                                |
| `workflow direction 'owner/repo#12' "Confirm the contract for the disputed finding"`                         | Records direction for a future assignment. A new direction permits re-adjudicating an escalated finding after resume.                                                |
| `workflow grant 'owner/repo#12' 1 0 "Review a further revision"`                                             | Adds the specified review and revision capacity, in that order.                                                                                                      |
| `workflow resume 'owner/repo#12' "Evidence inspected"`                                                       | Removes the operator hold. The next eligible reconciliation rechecks GitHub and the original execution.                                                              |
| `workflow stop 'owner/repo#12' "Operator hold"`                                                              | Prevents subsequent dispatch and preserves the hold across restart and head changes.                                                                                 |
| `workflow direction 'owner/repo#12' --abandon EXECUTION_ID "Accept the risk of late side effects"`           | Ends coordination of an unknown, failed or completed assignment without corroborated publication on a held workflow. Resume separately to permit a fresh assignment. |
| `workflow direction 'owner/repo#12' --recover-outcome EXECUTION_ID 'PUBLICATION_JSON' "Inspection evidence"` | Queues publication evidence for an unknown Rex execution on a held workflow. Resume separately to verify it.                                                         |
| `workflow direction 'owner/repo#12' --replace-evidence EXECUTION_ID "Replacement finding context"`           | Retains the old proof in history and requests fresh review or adjudication. Supply context for any deleted findings. Resume separately.                              |

CLI initiation and operator changes take effect by the next sweep. After staging, Switchyard rechecks GitHub eligibility and the operator hold before authorizing Rex. A running assignment can continue across controller shutdown and is reconciled on restart. Use `agent inspect EXECUTION_ID` to inspect an already-authorized execution and `agent cancel EXECUTION_ID` to request its interruption. An interrupted attempt can retain side effects. Restore the original Rex evidence and resume to reevaluate an uncertain attempt. A remote execution confirmed to have never started can retry under its original assignment after a delay.

Use `--abandon` with a reason when you accept the risk of late side effects and want Switchyard to stop coordinating an unknown assignment. Abandonment requires an operator hold and preserves the original execution status, session, evidence and consumed slot. An execution recorded as running remains ineligible. The abandoned assignment releases its dispatch blocker for other PRs and plans. Resume the held workflow separately to allow a fresh assignment and native session under the normal gates. GitHub reconciliation still observes late changes, and handoff still requires review and CI for the exact current head.

If a turn published its result and the native result was lost, inspect the original execution and collect the publication references for that assignment. Pass a JSON object to `--recover-outcome` with the original `headSha` and the same fields the agent would return.

- Reviewer includes `reviewId`, `outcome` (`clean` or `findings`), `findingIds` and `resolvedFindingIds`.
- Adjudicator includes a `dispositions` array with `findingId`, `decision`, `replyId` and `issueNumber` (null except for a deferral) for each assigned finding.
- Implementer includes `publishedHeadSha`, the corroborated commit published to the PR.

Resume to verify the references and confirm quiescence from the correlated Rex block. If Rex cannot establish process state, use a supported native inspection to positively confirm the turn has stopped. Append `--attest-quiescent` after the reason and record how you confirmed it. A running process or conflicting Rex evidence blocks recovery. If reconciliation refuses the recovery, inspect again and submit updated evidence before resuming. For a merged PR, record a workflow stop first if it has no active operator hold. Resume verifies the queued publication while the workflow remains stopped and ineligible for dispatch. Resume any associated plan hold separately. Workflow inspection shows the recovery provenance and verified objective. The original native execution stays `unknown` and retains its consumed slot. A later Implementer assignment starts a fresh session if the earlier native execution remains unresolved.

The default limits are three Reviewer rounds and three Implementer revisions. Review corrections and required CI failures share the revision limit. A revision requires an available subsequent review round. Pending CI can settle before a combined fix is assigned. Grant and resume explicitly when further execution is needed. GitHub closure stops coordination and reopening can reactivate the existing workflow. Operator holds remain effective. GitHub merge is recorded as an observed terminal state.

Use an allowance pause to reassess the value of another round. Inspect the unresolved findings, the scope of the latest revision and any outstanding required checks. Before granting additional execution, identify what consequential risk or required evidence the next assignment would address. The handoff requirements still apply at the limit. [Risk-based review guidance](reviews.md#risk-based-review)

## Verify handoff evidence

Independent automated review comes from the configured Reviewer, in an assignment and native session separate from the Implementer's. Any supported native provider can fill the role. Switchyard verifies the structured review result against GitHub publication from the Reviewer's configured numeric producer ID and requires passing results from the configured CI check sources on the same exact head.

The Reviewer submits a review on the exact head and returns its numeric REST ID and all root inline finding IDs. The review states its outcome and identifies any previously accepted finding independently verified as fixed. The Adjudicator publishes each decision and its reasoning as a direct inline reply. For a deferral the reply references a same-repository issue that links to the finding. The Implementer publishes a commit descending from the assigned head to the existing PR branch without force-pushing. Merge commits and multi-commit revisions are allowed. Switchyard verifies the producer on the reported published SHA, its descent from the assigned head, and its retention in the current PR head. For App revisions, verify the exact ref, SHA and authenticated push actor in GitHub activity. If that evidence is unavailable or ambiguous, inspect the original execution and GitHub activity and resume once GitHub corroborates the recorded publication. Use the existing outcome recovery direction for an unknown Rex execution. A changed head requires exact-head review and checks. Older accepted findings remain blocking until a current-head review verifies their resolution.

Inspect `state: "ready"` with `githubStatus: "eligible"` and the matching `headSha` before accepting a PR. Each successful reconciliation rechecks applicable review and disposition publications. Changed or missing evidence revokes readiness. Replacing a review carries its unresolved findings forward. The Adjudicator can renew an invalid deferral while the original finding is still verifiable. If that finding is gone, a fresh review must account for it. A missing native result triggers recovery from the correlated Rex record. Only normalized claims, GitHub references and evidence hashes are saved in controller SQLite. Use native sessions to inspect transcripts.

## Cutover and rollback

Use a disposable repository, an isolated controller config and a fresh SQLite path to verify a candidate on the two VMs. Test the exact candidate checkout and dependencies on both machines, with a dedicated Rex session and private state directory. Keep the production service and database outside this run. Observe a ready fixture PR with passing checks and leave it open.

The [Phase D verification report](phase-d-verification.md) records the candidate, fixture and observed evidence.

Production cutover requires separate operator authorization. Record the deployed Git commit, service configuration, environment and database paths before starting.

1. Prepare the reviewed Switchyard checkout, pinned Node and locked npm dependencies on both machines. Test controller-to-Rex connectivity and scoped App reads. Confirm the expected repository, role IDs and required Check Runs.
2. Stop the existing service and verify its worker has exited. Archive the closed SQLite database together with any WAL and SHM files. Preserve the existing service definition, config and runnable checkout for rollback.
3. Preserve native profiles and sessions, repository clones and worktrees, and Rex attempt evidence separately. Select a fresh, empty SQLite path. Schema 22 requires a fresh database.
4. Point the service at the reviewed checkout, fresh database and new config. Start one controller. Check startup, repository discovery, worker status and one representative exact-head observation. Confirm the new process runs under the `switchyard` account and is the only authoritative controller. Check documentation and scope before enabling additional repositories.
5. For rollback, stop the replacement and archive its database. Inspect outstanding Rex executions and any GitHub writes before enabling the old controller again. Preserve unresolved execution references for operator investigation. Restore the original checkout, config and archived database together, then verify service health and repository observation.

Proactive notifications are optional. The workflow attention queue and CLI provide the operating interface.
