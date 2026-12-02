import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { record, validRexId, type RexPlacement } from "./agent-config.ts";
import type { createAgentStore, ExecutionRecord, SessionRecord } from "./agent-store.ts";
import type { AgentResult, AgentTurn } from "./agent.ts";
import type { PublicationCredential, PublicationScope } from "./github-app.ts";
import { publicationRequestFile, readPublicationCredential } from "./publication-auth.ts";
import { readEvidence, type ExecutionCorrelation } from "./remote-execution.ts";

type RexCommand = (binary: string, args: string[], signal?: AbortSignal) => Promise<string>;
const exec = promisify(execFile);
const blockLabel = (key: string) => "Switchyard " + key;

async function runRex(binary: string, args: string[], signal?: AbortSignal): Promise<string> {
  const { stdout } = await exec(binary, args, {
    encoding: "utf8",
    timeout: 30_000,
    signal,
    maxBuffer: 256 * 1024,
  });
  return stdout;
}

type ProcessEvidence =
  | { state: "unavailable" }
  | { state: "running" }
  | { state: "exited"; exitCode: number; signal?: string };

async function temporary<T>(useDirectory: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "switchyard-rex-"));
  try {
    return await useDirectory(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function createRexExecution(
  executions: ReturnType<typeof createAgentStore>,
  run: RexCommand = runRex,
  deadline?: AbortSignal,
  issuePublication?: (
    scope: PublicationScope,
    signal?: AbortSignal,
  ) => Promise<PublicationCredential>,
) {
  function command(rex: RexPlacement, ...args: string[]): Promise<string> {
    deadline?.throwIfAborted();
    return run(rex.executable, ["--autostart=false", "-S", rex.endpoint, ...args], deadline);
  }

  function attempt(id: string) {
    const execution = executions.get(id);
    if (!execution?.remote) throw new Error("Remote execution record not found.");
    const session = executions.session(execution.sessionId)!;
    const rex = session.rex!;
    const correlation: ExecutionCorrelation = {
      version: 1,
      key: execution.remote.key,
      executionId: execution.id,
      assignmentId: execution.assignmentId,
      sessionId: execution.sessionId,
      expectedNativeId: execution.remote.expectedNativeId,
    };
    return {
      execution,
      session,
      rex,
      correlation,
      directory: posix.join(rex.stateDirectory, correlation.key),
    };
  }

  function hold(id: string, reason: string): void {
    executions.recordRemote(id, { outcome: { outcome: "unknown", reason } });
  }

  async function discardPublicationRequest(rex: RexPlacement, directory: string): Promise<void> {
    try {
      await command(
        rex,
        "run",
        "-s",
        rex.session,
        "--wait",
        "--shell=none",
        "--focus=false",
        "--",
        "/bin/rm",
        "-f",
        "--",
        posix.join(directory, publicationRequestFile),
      );
    } catch {
      throw new Error(
        "Could not remove the staged App request. Inspect the private Rex attempt directory.",
      );
    }
  }

  async function processEvidence(
    rex: RexPlacement,
    blockId: string | null,
  ): Promise<ProcessEvidence> {
    if (!blockId) return { state: "unavailable" };
    try {
      const reply = record(
        JSON.parse(
          await command(rex, "block", "call", "-s", rex.session, "-b", blockId, "process", "{}"),
        ),
      );
      const exit = record(reply?.last_exit);
      if (typeof exit?.exit_code === "number" && Number.isInteger(exit.exit_code))
        return {
          state: "exited",
          exitCode: exit.exit_code,
          ...(typeof exit.signal === "string" ? { signal: exit.signal } : {}),
        };
      if (reply?.last_exit === null && Number.isInteger(record(reply.child)?.pid))
        return { state: "running" };
    } catch {
      deadline?.throwIfAborted();
      // A missing block or a broken connection cannot establish process exit.
    }
    return { state: "unavailable" };
  }

  async function inspect(
    id: string,
    reread = true,
  ): Promise<{
    execution: ExecutionRecord;
    session: SessionRecord;
    observation: { process: ProcessEvidence; evidence: "valid" | "unavailable" | "conflicting" };
    result?: Extract<AgentResult, { outcome: "completed" }>;
  }> {
    deadline?.throwIfAborted();
    const { execution, session, rex, correlation, directory } = attempt(id);
    const remote = execution.remote!;
    if (!remote.launchAuthorized) {
      if (rex.githubAuth === "installation" && executions.exitedPrelaunchOwner(id) !== undefined) {
        await discardPublicationRequest(rex, directory);
        executions.recoverRemotePrelaunch(id);
      }
      return {
        execution: executions.get(id)!,
        session,
        observation: { process: { state: "unavailable" }, evidence: "unavailable" },
      };
    }

    // The acknowledgement can bridge startup until the executor publishes its block.
    let processBlockId = remote.blockId ?? remote.acknowledgedBlockId;
    let process = await processEvidence(rex, processBlockId);
    async function read() {
      try {
        return await temporary(async (local) => {
          const path = join(local, "evidence.json");
          // Rex can transfer through another session on this endpoint if the original block is gone.
          await command(rex, "cp", ":" + posix.join(directory, "evidence.json"), path);
          const raw = await readFile(path);
          try {
            const evidence = readEvidence(JSON.parse(raw.toString("utf8")), correlation);
            return {
              state: "valid",
              evidence,
              digest: createHash("sha256").update(raw).digest("hex"),
            } as const;
          } catch {
            return { state: "conflicting" } as const;
          }
        });
      } catch {
        deadline?.throwIfAborted();
        return { state: "unavailable" } as const;
      }
    }
    let observed = await read();
    if (!remote.blockId && observed.state === "valid") {
      const observedBlock = observed.evidence.blockId;
      if (observedBlock !== processBlockId) {
        processBlockId = observedBlock;
        process = await processEvidence(rex, processBlockId);
      }
      // If the executor exited since the first read, a final atomic replacement may be available.
      if (process.state === "exited" && !observed.evidence.result) {
        const latest = await read();
        if (latest.state === "valid" && latest.evidence.blockId !== observedBlock)
          observed = { state: "conflicting" };
        else if (latest.state !== "unavailable") observed = latest;
      }
    }

    deadline?.throwIfAborted();
    let result;
    let finalObserved = false;
    let state: "valid" | "unavailable" | "conflicting" = observed.state;
    if (observed.state === "valid") {
      const { evidence, digest } = observed;
      const accepted = executions.recordRemote(id, {
        blockId: evidence.blockId,
        nativeId: evidence.nativeId,
        ...(evidence.result ? { outcome: evidence.result, digest } : {}),
      });
      if (!accepted) state = "conflicting";
      else if (evidence.result) {
        finalObserved = true;
        if (evidence.result.outcome === "completed") result = evidence.result;
      }
    }

    if (state === "conflicting") hold(id, "Remote execution evidence conflicts with the claim.");
    else if (process.state !== "running" && !finalObserved)
      hold(
        id,
        process.state === "exited" && (remote.blockId || state === "valid")
          ? "The Rex process exited without a confirmed native outcome."
          : "Could not confirm the Rex process or native outcome.",
      );

    const current = executions.get(id)!;
    const verifiedBlockId = current.remote!.blockId;
    if (verifiedBlockId !== processBlockId && (verifiedBlockId || process.state !== "running"))
      process = { state: "unavailable" };
    // A concurrent observer can commit final evidence while this read holds an interim snapshot.
    if (reread && !finalObserved && !remote.resultDigest && current.remote!.resultDigest)
      return inspect(id, false);
    return {
      execution: current,
      session: executions.session(current.sessionId)!,
      observation: { process, evidence: state },
      ...(result ? { result } : {}),
    };
  }

  async function cancel(id: string) {
    const inspected = await inspect(id);
    const { execution, session } = inspected;
    const rex = session.rex!;
    const blockId = execution.remote!.blockId;
    if (
      !blockId ||
      execution.remote!.resultDigest ||
      (execution.status !== "running" && execution.status !== "unknown") ||
      inspected.observation.evidence === "conflicting" ||
      inspected.observation.process.state !== "running"
    )
      return { ...inspected, interruption: "unavailable" as const };
    try {
      const reply = record(
        JSON.parse(await command(rex, "block", "inspect", "-s", rex.session, blockId, "--json")),
      );
      const block = record(reply?.block);
      if (
        reply?.session_id !== rex.session ||
        block?.block_id !== blockId ||
        block.label !== blockLabel(execution.remote!.key)
      )
        return { ...inspected, interruption: "unavailable" as const };
    } catch {
      return { ...inspected, interruption: "unavailable" as const };
    }
    const current = executions.get(id)!;
    if (
      current.remote!.resultDigest ||
      (current.status !== "running" && current.status !== "unknown")
    )
      return { ...(await inspect(id)), interruption: "unavailable" as const };
    try {
      await command(rex, "send-key", "-s", rex.session, "-b", blockId, "ctrl+c");
    } catch {
      return { ...(await inspect(id)), interruption: "unconfirmed" as const };
    }
    return { ...(await inspect(id)), interruption: "requested" as const };
  }

  return {
    inspect,
    cancel,
    async recover() {
      const observations = [];
      for (const id of executions.unresolvedRemote()) {
        if (attempt(id).rex.githubAuth !== "installation") executions.recoverRemotePrelaunch(id);
        const { execution, observation } = await inspect(id);
        observations.push({ execution, observation });
      }
      return observations;
    },
    async dispatch(
      execution: ExecutionRecord,
      session: SessionRecord,
      {
        prompt,
        outputSchema,
        signal,
        confirmLaunch,
        mayLaunch,
        canAdmit = () => true,
        waitForResult = true,
        publication,
      }: Pick<AgentTurn, "prompt" | "outputSchema" | "signal"> & {
        confirmLaunch?: () => Promise<boolean>;
        mayLaunch?: () => boolean;
        canAdmit?: () => boolean;
        waitForResult?: boolean;
        publication?: PublicationScope;
      },
    ) {
      deadline?.throwIfAborted();
      const id = execution.id;
      const { rex, correlation, directory } = attempt(id);
      const saved = () => ({
        execution: executions.get(id)!,
        session: executions.session(session.id)!,
      });
      const notStarted = (reason: string) => {
        deadline?.throwIfAborted();
        executions.recordRemote(id, { outcome: { outcome: "not_started", reason } });
        return saved();
      };

      const app = session.rex?.githubAuth === "installation";
      if (app !== Boolean(publication) || (app && !issuePublication))
        return notStarted("The Rex attempt has no configured App publication scope.");
      async function stage(credential?: PublicationCredential) {
        await temporary(async (local) => {
          const source = join(local, correlation.key);
          await mkdir(source, { mode: 0o700 });
          await writeFile(
            join(source, credential ? publicationRequestFile : "request.json"),
            JSON.stringify({
              ...correlation,
              context: session.context,
              prompt,
              outputSchema,
              credential,
            }),
            { mode: 0o600 },
          );
          await command(rex, "cp", "-s", rex.session, "-r", source, ":" + rex.stateDirectory + "/");
        });
      }

      if (!canAdmit()) return saved();
      if (signal?.aborted) return notStarted("Canceled before Rex dispatch.");
      if (!app) {
        try {
          await stage();
        } catch {
          return notStarted("Could not stage the Rex request before dispatch.");
        }
      }
      if (!canAdmit()) return saved();
      if (signal?.aborted) return notStarted("Canceled before Rex dispatch.");
      if (app) {
        let credential;
        try {
          const signals = [signal, deadline].filter((entry) => entry !== undefined);
          credential = readPublicationCredential(
            await issuePublication!(
              publication!,
              signals.length ? AbortSignal.any(signals) : undefined,
            ),
          );
          if (
            credential.repository !== publication!.target.repository ||
            credential.bot.id !== publication!.producerId
          )
            throw new Error("Publication credential does not match the assignment.");
        } catch {
          return notStarted("Could not issue a matching GitHub App publication credential.");
        }
        if (!canAdmit()) return saved();
        if (signal?.aborted) return notStarted("Canceled before Rex dispatch.");
        try {
          await stage(credential);
        } catch {
          await discardPublicationRequest(rex, directory);
          return notStarted("Could not stage the App request before dispatch.");
        }
      }
      let authorized = false;
      let approved = true;
      let confirmFailed = false;
      let confirmationError: unknown;
      try {
        if (canAdmit() && !signal?.aborted && confirmLaunch) {
          try {
            approved = await confirmLaunch();
          } catch (error) {
            confirmFailed = true;
            confirmationError = error;
          }
        }
        deadline?.throwIfAborted();
        if (approved && !confirmFailed && canAdmit() && !signal?.aborted)
          authorized = executions.authorizeRemoteDispatch(
            id,
            () => !signal?.aborted && canAdmit() && (mayLaunch?.() ?? true),
          );
      } finally {
        if (app && !authorized) await discardPublicationRequest(rex, directory);
      }
      if (confirmFailed) {
        notStarted("Could not confirm Rex dispatch preconditions.");
        throw confirmationError;
      }
      if (!authorized) {
        if (!canAdmit()) return saved();
        if (signal?.aborted) return notStarted("Canceled before Rex dispatch.");
        return notStarted(
          approved
            ? "Rex dispatch authorization no longer applies."
            : "Rex dispatch preconditions no longer apply.",
        );
      }

      let ack: unknown;
      try {
        ack = JSON.parse(
          await command(
            rex,
            "run",
            "-s",
            rex.session,
            "--json",
            "--shell=none",
            "--keep-open",
            "--focus=false",
            "--label",
            blockLabel(correlation.key),
            "--",
            rex.node,
            rex.executor,
            directory,
          ),
        );
      } catch (error) {
        deadline?.throwIfAborted();
        const { code, syscall } = (error as NodeJS.ErrnoException | null) ?? {};
        if (
          syscall === "spawn " + rex.executable &&
          (code === "ENOENT" || code === "EACCES" || code === "EPERM")
        ) {
          if (app) await discardPublicationRequest(rex, directory);
          return notStarted("Could not launch the local Rex client.");
        }
        // Failure to receive a usable acknowledgement does not authorize a second launch.
      }
      deadline?.throwIfAborted();
      const blocks = record(ack)?.block_ids;
      const blockId = Array.isArray(blocks) && blocks.length === 1 ? blocks[0] : undefined;
      if (validRexId(blockId, "block")) executions.recordRemoteAcknowledgement(id, blockId);
      if (!waitForResult) return saved();

      for (;;) {
        const stopping = signal?.aborted;
        const inspected = stopping ? await cancel(id) : await inspect(id);
        if (!stopping && signal?.aborted) continue;
        if (inspected.execution.status === "completed" && !inspected.result)
          throw new Error(
            "The execution completed but its correlated Rex result is unavailable. Inspect the same execution.",
          );
        if (
          stopping ||
          (inspected.execution.status !== "running" &&
            (inspected.execution.status !== "unknown" ||
              inspected.execution.remote?.resultDigest)) ||
          inspected.observation.process.state !== "running" ||
          inspected.observation.evidence === "conflicting"
        )
          return inspected;
        await delay(1500, undefined, { signal }).catch((error: unknown) => {
          if (!signal?.aborted) throw error;
        });
      }
    },
  };
}
