/// <reference types="node" />

import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const maxGitOutputBytes = 16 * 1024 * 1024;

export type GitProcessErrorCode = "GIT_OUTPUT_TOO_LARGE";

export class GitProcessError extends Error {
  readonly code: GitProcessErrorCode;

  constructor(code: GitProcessErrorCode, message: string) {
    super(message);
    this.name = "GitProcessError";
    this.code = code;
  }
}

export interface GitProcessOptions {
  // Exposes the SSH agent socket so that Git can sign with a loaded SSH key.
  // Hooks inherit it too, so only the call that creates a commit sets this.
  readonly allowSshAgent?: boolean;
  readonly isolateConfig?: boolean;
}

export async function executeGit(
  repositoryRoot: string,
  args: readonly string[],
  options: GitProcessOptions = {},
): Promise<string> {
  try {
    const { stdout } = await execFile("git", ["-C", repositoryRoot, ...args], {
      encoding: "utf8",
      // v0.1 bounds each captured stream; larger output requires future streaming support.
      maxBuffer: maxGitOutputBytes,
      env: gitEnvironment(options),
    });
    return stdout;
  } catch (error) {
    throw boundedOutputError(error);
  }
}

// Returns stdout as raw bytes, for output that must round-trip unchanged
// (a patch whose content is not UTF-8), under the same bound and environment.
export async function executeGitBytes(
  repositoryRoot: string,
  args: readonly string[],
  options: GitProcessOptions = {},
): Promise<Buffer> {
  try {
    const { stdout } = await execFile("git", ["-C", repositoryRoot, ...args], {
      encoding: "buffer",
      maxBuffer: maxGitOutputBytes,
      env: gitEnvironment(options),
    });
    return stdout;
  } catch (error) {
    throw boundedOutputError(error);
  }
}

function gitEnvironment(options: GitProcessOptions): NodeJS.ProcessEnv {
  return {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    ...(options.allowSshAgent
      ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK }
      : {}),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    ...(options.isolateConfig
      ? {
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        }
      : {}),
    LANG: "C",
    LC_ALL: "C",
  };
}

function boundedOutputError(error: unknown): unknown {
  if (isMaxBufferError(error)) {
    return new GitProcessError(
      "GIT_OUTPUT_TOO_LARGE",
      "Git command output exceeds the v0.1 limit.",
    );
  }
  return error;
}

function isMaxBufferError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
  );
}
