import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { object, positiveInteger, repositoryName } from "./github-data.ts";
import type { PublicationCredential } from "./github-app.ts";

export const publicationRequestFile = "app-request.json";

export function readPublicationCredential(value: unknown): PublicationCredential {
  const entry = object(value);
  const bot = object(entry?.bot);
  const repository = repositoryName(entry?.repository);
  if (
    !repository ||
    typeof entry?.value !== "string" ||
    !/^[a-zA-Z0-9_.-]{16,4096}$/.test(entry.value) ||
    !positiveInteger(entry.expiresAt) ||
    entry.expiresAt <= Date.now() ||
    !positiveInteger(bot?.id) ||
    typeof bot.login !== "string" ||
    !/^[a-z0-9][a-z0-9-]*\[bot\]$/.test(bot.login)
  )
    throw new Error("Invalid or expired App publication credential.");
  return {
    value: entry.value,
    expiresAt: entry.expiresAt,
    repository,
    bot: { id: bot.id, login: bot.login },
  };
}

export function nativePublicationAuth(credential: PublicationCredential) {
  const directory = mkdtempSync(join(tmpdir(), "switchyard-github-"));
  const close = () => rmSync(directory, { recursive: true, force: true });
  try {
    // gh uses its native credential store format and Git uses gh's credential helper.
    writeFileSync(
      join(directory, "hosts.yml"),
      [
        "github.com:",
        "    user: x-access-token",
        "    git_protocol: https",
        `    oauth_token: "${credential.value}"`,
        "",
      ].join("\n"),
      { mode: 0o600, flag: "wx" },
    );
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) {
      if (value !== undefined) env[name] = value;
    }
    for (const name of Object.keys(env)) {
      if (
        /^(?:GH_(?:ENTERPRISE_)?TOKEN|GITHUB_TOKEN|GITHUB_ENTERPRISE_TOKEN|GH_DEBUG|GH_PROMPT_DISABLED|GIT_CONFIG_PARAMETERS|GIT_ASKPASS|SSH_ASKPASS|GIT_CURL_VERBOSE)$/.test(
          name,
        ) ||
        /^(?:GIT_TRACE|GIT_CONFIG_(?:KEY|VALUE)_)/.test(name)
      )
        delete env[name];
    }
    const gitConfig: [string, string][] = [
      ["credential.helper", ""],
      ["commit.gpgSign", "false"],
      ["credential.useHttpPath", "true"],
      ...["", ".git"].map((suffix): [string, string] => [
        `credential.https://github.com/${credential.repository}${suffix}.helper`,
        "!gh auth git-credential",
      ]),
    ];
    gitConfig.forEach(([key, value], index) => {
      env[`GIT_CONFIG_KEY_${index}`] = key;
      env[`GIT_CONFIG_VALUE_${index}`] = value;
    });
    const { id, login } = credential.bot;
    const email = `${id}+${login}@users.noreply.github.com`;
    Object.assign(env, {
      GH_CONFIG_DIR: directory,
      GH_HOST: "github.com",
      GH_PROMPT_DISABLED: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: String(gitConfig.length),
      GIT_AUTHOR_NAME: login,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: login,
      GIT_COMMITTER_EMAIL: email,
    });
    return { env, close };
  } catch (error) {
    close();
    throw error;
  }
}
