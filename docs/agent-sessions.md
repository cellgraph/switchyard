# Native agent execution

Switchyard runs explicit Codex SDK and Claude Code CLI assignments in a local directory or through Rex. It can start a new native session or continue a recorded one. The execution CLI needs a controller SQLite database and does not require PR or GitHub App context.

Prepare the working directory, software and native account on the execution host. The native runtime owns credentials, permissions, billing and conversation history. The Codex SDK package uses its own bundled CLI. Check subscription sign-in through that CLI's `login status` or through `claude auth status` in the invocation environment. For subscription runs, also check inherited environment and native settings for billing or routing overrides.

## Run and continue

Point `SWITCHYARD_DB_PATH` at a fresh [controller database](state-model.md#sqlite-baseline). Write each prompt in a private text file. To request structured output, supply a JSON Schema object in a separate file.

```sh
export SWITCHYARD_DB_PATH=/absolute/path/to/switchyard-dev.sqlite

pnpm --silent start agent run --provider codex --cwd /path/to/clone \
  --execution codex-first --prompt /path/to/first.txt

pnpm --silent start agent run --agent remote-claude --agents /path/to/agents.json \
  --execution claude-first --prompt /path/to/first.txt --schema /path/to/schema.json

pnpm --silent start agent run --session SESSION_ID \
  --execution claude-next --prompt /path/to/next.txt --schema /path/to/schema.json
```

Use the Switchyard `session.id` with `--session`. Continuation uses the stored provider, invocation context, placement and `session.nativeId`. Each execution creates a new assignment by default. Set `--assignment` to use an existing assignment ID. A duplicate execution ID with matching context returns SQLite metadata without dispatch. An explicit retry after `not_started` uses a new execution ID with the same assignment ID.

For inline local execution, omit `--cwd` to use the current directory. Set `--model` to choose a model or `--config-dir` to select a Codex home or [Claude Code configuration directory](claude-code.md). The providers otherwise inherit their ordinary defaults.

The run command prints the execution ID on stderr before dispatch and returns JSON on stdout. A successful new run returns the native response and any structured output. If SQLite records a Rex completion but the final file cannot be retrieved and verified, the command exits with an error. Inspect the same execution to retrieve its result. Treat native output as potentially sensitive.

## Rex placement on Linux

The controller runs as `switchyard` on `switchyard-controller.exe.xyz`. The executor runs as `exedev` on `switchyard-agent.exe.xyz`. Rex preview.25 (API revision 24) is installed on both hosts. On the agent VM, Rex runs under persistent systemd user units. The controller account uses its existing VM-scoped SSH identity and strict host-key verification to reach the execution account's Unix socket.

Prepare the reviewed Switchyard source and locked runtime dependencies on both hosts with the [release install](../README.md#release-and-worktree-installs), a working directory on the agent VM, and an agent-owned state directory with mode `0700`. Prepare a dedicated Rex session on the agent VM and obtain the full `session_id` from `rex new --json` using the endpoint below. Keep the session available for dispatch, file transfer and process inspection.

```sh
sudo -u switchyard -H /usr/local/bin/rex --autostart=false \
  -S ssh://exedev@switchyard-agent.exe.xyz/run/user/1000/rex/server.sock server status
```

The named agent file can contain several entries sharing one VM and Rex session. Each entry needs `provider`, `placement` and an absolute `workingDirectory`. Optional `model`, `reasoningEffort` and absolute `configDirectory` apply on the execution host. A named local agent sets `placement` to `local` and omits `rex`.

```json
{
  "agents": {
    "remote-claude": {
      "provider": "claude-code",
      "placement": "rex",
      "workingDirectory": "/home/exedev/checkout",
      "model": "sonnet",
      "reasoningEffort": "high",
      "rex": {
        "endpoint": "ssh://exedev@switchyard-agent.exe.xyz/run/user/1000/rex/server.sock",
        "session": "session:00000000-0000-0000-0000-000000000000",
        "executable": "/usr/local/bin/rex",
        "node": "/usr/local/bin/node",
        "executor": "/home/exedev/switchyard/src/remote-executor.ts",
        "stateDirectory": "/home/exedev/switchyard-state"
      }
    }
  }
}
```

Map the Reviewer, Adjudicator and Implementer roles to named agents in the [PR workflow configuration](autonomous-pr-workflow.md). Each named agent can request its own model and effort independently.

| Provider    | Native option              | Supported `reasoningEffort` values                                        |
| ----------- | -------------------------- | ------------------------------------------------------------------------- |
| Codex       | SDK `modelReasoningEffort` | `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent` |
| Claude Code | CLI `--effort`             | `low`, `medium`, `high`, `xhigh`, `max`                                   |

Omit either setting to use the native session, profile or runtime defaults. Model availability and effort support for a particular model depend on the native provider and installed runtime. Native rejections are reported through the execution outcome.

Explicit continuation with `agent run --session` uses the recorded model and effort requests, even after edits to the named agent file. For workflow dispatch, a change to either setting makes the prior session incompatible with that named configuration. Older sessions have no explicit effort request. `agent status` shows the recorded requests in `session.context` and omits keys for settings that were absent.

Substitute the real session ID and paths. `executable` is on the controller. The other paths are on the agent VM. The executor validates the working directory directly because Rex can fall back to the user's home for an invalid terminal cwd.

SQLite commits the claim with an attempt key before any Rex contact. Switchyard uses that key as the remote directory name, stages the private request with `rex cp`, and launches the one-shot executor with `rex run --shell=none --keep-open`. The executor claims the directory once and publishes correlated metadata, any observed native session ID and the final result through atomic file replacement. It removes the request after reading it. The controller retrieves the file with `rex cp`. It stores the outcome and final evidence digest in SQLite and leaves native transcripts in the native profiles.

## Recovery

| Status        | Meaning                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| `running`     | SQLite claimed dispatch and an outcome may still arrive.                                                   |
| `completed`   | Switchyard recorded a confirmed native completion.                                                         |
| `not_started` | Switchyard has affirmative evidence of non-execution, such as failure before the Rex launch was attempted. |
| `failed`      | The runtime reported failure or unusable output after a known turn. Side effects can remain.               |
| `unknown`     | Switchyard holds the assignment and session for inspection.                                                |

```sh
pnpm --silent start agent status EXECUTION_ID
pnpm --silent start agent inspect EXECUTION_ID
pnpm --silent start agent recover
pnpm --silent start agent cancel EXECUTION_ID
```

`status` reads SQLite only. Rex `inspect` checks the recorded attempt's files and block, reconciles available evidence and can return the same confirmed result repeatedly. `recover` does the same for unresolved remote attempts without returning response content. Run recovery in a separate CLI invocation after controller restart to keep GitHub polling independent of the Rex connection. Each operation observes existing work without dispatching.

Rex dispatch records launch authorization immediately before calling `rex run`. If the staging process exits first, `recover` can close the attempt as `not_started` and prevent it from launching. The operator can then retry with a new execution ID. A live or reused PID leaves staging intact.

Once authorized, an attempt stays held while its outcome is uncertain. A missing file, broken connection or process exit supplies no native outcome by itself. A later inspection can recover the correlated block and result from executor evidence, validated against the original attempt, assignment and session. A differing launch acknowledgement is retained for diagnosis. For a held PR workflow, an operator can [abandon coordination of an unknown assignment](autonomous-pr-workflow.md#inspect-and-direct-a-workflow). The execution record and native session keep their existing outcome and reuse protections.

Rex `cancel` requires an executor-correlated block and verifies the running block's session, ID and attempt label before sending Ctrl-C. Its `interruption` field reports whether Rex acknowledged the request. Use `inspect` for process exit and the separately recorded native outcome. SIGINT or SIGTERM during `agent run` requests cancellation on the selected placement. A Rex process exit may leave descendants or external effects that require native inspection.

For local attempts, `recover` marks dead owners' claims unknown. A live or reused PID leaves the claim intact. The pinned Codex SDK can terminate its invoking Node process when its CLI exits early. With Rex, the crash is confined to the executor process and the original claim remains on the controller. Local runs use the standalone process boundary. Use supported native inspection when needed. [Codex App Server](https://developers.openai.com/codex/app-server) · [Claude Code session inspection](claude-code.md#inspecting-an-interrupted-session)

Keep the Rex session and evidence until the operator no longer needs inspection. The executor retains the claim marker and latest evidence file. An interruption during staging may leave a private request file, and the operator owns retention of these directories and Rex blocks. Process inspection and cancellation use the original session. If that session is gone, `inspect` and `recover` can still retrieve durable files through any available session on the same Rex endpoint. If the endpoint has no sessions, create one before retrieving the files. See the separate [controller cutover procedure](autonomous-pr-workflow.md#cutover-and-rollback).
