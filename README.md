# andrew-code-agent

A macOS-only command line agent that runs Codex against one Git repository at a time, through a portable configuration bundle built from your own Codex profile.

**Experimental. No support guarantee.**
This is a personal project published as a reference implementation; see [SECURITY.md](SECURITY.md).

It is deliberately small.
It does not run unattended, it refuses to act on a repository that is not clean, and it declines any action it cannot get an explicit answer for.
The boundaries are listed in full under [v0.1 limitations](#v01-limitations).

## Requirements

- macOS. The runtime refuses every other platform.
- Node.js `^24.22.3` and pnpm `^12.23.0` (compatible updates within the same major version).
- Codex `0.174.0` exactly.
  A different version is a Doctor blocker and fails before the App Server starts.
- A Git worktree to act on, and a clean Git worktree to build the bundle from.

## Install

The npm package stays `"private": true` so it is never published to a registry by accident; the GitHub repository being public is a separate setting.
The development toolchain stays pinned through `.nvmrc` and `packageManager`; `engines` declares the compatible installation range.
The `@types/node` declaration package follows the Node.js major selected by `.nvmrc`.
The engine ranges retain the previously pinned versions as conservative support baselines, rather than measured technical minimums.
Build it from a checkout:

```bash
git clone https://github.com/AndrewDongminYoo/andrew-code-agent.git
cd andrew-code-agent
pnpm install --frozen-lockfile
pnpm build
```

Then put a wrapper on your PATH.
A wrapper keeps working across clean builds, which a symlink to `dist/cli.js` does not:

```bash
mkdir -p ~/.local/bin
target=~/.local/bin/andrew-agent
printf '#!/bin/sh\nexec node "%s/dist/cli.js" "$@"\n' "$PWD" > "$target"
chmod +x "$target"
"$target" --help
```

`~/.local/bin` is not on a stock macOS `PATH`, so `andrew-agent` resolves only after you add it — in your shell profile if you want it to persist:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

## Bundle configuration

Every run builds a portable bundle from a source root and installs it into a managed Codex home.
The source root must be a Git worktree root, must be clean, and every file the bundle names must be tracked.

The bundle is described by `agent-bundle.toml` at the source root.
It names the config file and the exact config keys to carry over, the files to install and their modes, the hooks to enable, the optional capabilities, the external requirements to check, and the literals, path segments, and secret patterns that must never appear in a rendered file.

Anything not named in that manifest is not carried into the managed home.
Sessions, logs, caches, and authentication material stay where they are.

### mcp_servers

An optional `[[mcp_servers]]` array in `agent-bundle.toml` declares stdio MCP servers to write into the managed `config.toml`.
Each entry accepts:

- `name` (required) — matches `^[a-z][a-z0-9_-]{0,63}$`.
- `command` (required) — an absolute POSIX path, validated the same way as
  `requirements[].executable`: no `.` or `..` segments, no backslashes, no glob characters, and no control characters.
- `args` (optional array of strings, default `[]`) — always rendered.
- `env` (optional table of `NAME = "value"` pairs; names must match
  `^[A-Z][A-Z0-9_]*$`) — rendered as `[mcp_servers.<name>.env]` only when non-empty.
- `env_vars` (optional array of strings; forwarded variable names) — omitted
  from the rendered table when empty.
- `enabled_tools` (optional array of strings) — omitted from the rendered
  table when empty.
- `default_tools_approval_mode` (optional) — `approve` or `prompt`.
- `startup_timeout_sec` and `tool_timeout_sec` (optional integers, `1`
  through `3600`).
- `capability` (optional) — must name a capability declared in
  `[[capabilities]]`; the entry is rendered only when that capability is enabled for the run.

An invalid entry fails with `INVALID_MCP_SERVER`, a repeated `name` fails with `DUPLICATE_MCP_SERVER`, a `capability` that no `[[capabilities]]` entry declares fails with `UNDECLARED_CAPABILITY`, and any key outside this list fails with `UNKNOWN_KEY`.
Top-level `config_keys` and `config_overrides` may not name `mcp_servers.*` — that would bypass a server's own `capability` gate — and fail with `RESERVED_CONFIG_KEY`; MCP servers are declared only through `[[mcp_servers]]`.

The runtime Oracle root never appears in the rendered config; a server reaches it through `env_vars` forwarding or through a shell that reads `$LLM_WIKI_ROOT`.
Codex 0.152.1 accepts `env_vars` under strict config.
The synthetic-vault gate also forwarded `LLM_WIKI_ROOT` through `env_vars`, started the real provider, and completed two real CLI turns.
See `docs/notes/2026-09-05-oracle-boundary-gate-run.md`.

```toml
[[mcp_servers]]
name = "wiki"
command = "/bin/sh"
args = ["-c", "exec wiki-mcp --root \"$LLM_WIKI_ROOT\""]
env_vars = ["LLM_WIKI_ROOT"]
capability = "oracle"
```

## First run

Select a bundle source first. The source root must be a Git worktree root whose tree is clean.
`~/.codex` is already a Git worktree root, but it will rarely be clean — Codex writes to it on every session — so clone it into a dedicated tree and point the agent at the clone:

```bash
git clone ~/.codex ~/andrew-agent-source
export ANDREW_AGENT_CODEX_SOURCE=~/andrew-agent-source
```

The clone must contain `agent-bundle.toml` and every file that manifest names, all committed.
Re-clone or pull when you want the agent to pick up profile changes; nothing else keeps the two trees in step.

Then authenticate the managed Codex home.
The agent never copies your existing credentials into it, and `codex login` does not create the directory — it fails outright when `CODEX_HOME` does not exist. Both the state root and the managed home must be owner-only, or a run refuses with exit 3.

```bash
managed="$HOME/Library/Application Support/andrew-code-agent/codex-home"
mkdir -p "$managed"
chmod 700 "$(dirname "$managed")" "$managed"
CODEX_HOME="$managed" codex login
```

Skipping this is the most likely first failure: Doctor reports `blocker AUTH_CONFIGURATION`, and `run` exits 3 with `Candidate readiness failed: AUTH_CONFIGURATION.` before it reaches the App Server.

```bash
andrew-agent doctor
```

With authentication in place but nothing installed yet, Doctor still reports `ACTIVE_INSTALL`, `BUNDLE_DIGEST`, and `STRICT_CONFIG` as blockers and exits

1. That is expected — all three describe an installation that does not exist
   yet, and the first `run` creates it.

```bash
andrew-agent run /path/to/repository "describe the change you want"
```

A run prints the thread id, then the turn's activity, then a final record:
starting HEAD, terminal HEAD, turn id, terminal status, and the repository's final Git status.

## Commands

- `andrew-agent clean-gone` removes local branches whose upstream is gone, together with their worktrees, when invoked from a terminal, after printing a preview.
- `andrew-agent commit [--long | --short]` proposes one subject and body for the staged changes in the current repository, then commits automatically when invoked from a terminal.
- `andrew-agent doctor` reports readiness and exits 0 only when nothing is a blocker.
- `andrew-agent drift` has Codex audit the committed `CLAUDE.md`, `AGENTS.md`, `README.md`, and `docs/specs/` Markdown against the code at HEAD and reports each stale claim with its document line and code evidence; it never edits documents.
- `andrew-agent pr [base]` drafts a Markdown pull-request body from committed current-branch changes against an explicit base or the default `origin/HEAD` base.
- `andrew-agent review [--staged | base]` reviews committed current-branch changes against an explicit base or the default `origin/HEAD` base, or, with `--staged`, only the staged changes against HEAD.
- `andrew-agent run <repository> <prompt>` builds, installs, and runs one turn.
- `andrew-agent resume <thread-id> [prompt]` prints a stored thread, or continues it.
- `andrew-agent status [thread-id]` prints the stored record, and live status when given an id.
- `andrew-agent triage <pr>` reads the unresolved bot review threads of one pull request through the `gh` login and has Codex classify each finding as valid, invalid, or already fixed at the checked-out PR head; it never writes to GitHub.
- `andrew-agent verify-fix [base] [--with <path>]... [--test <path>]... -- <command> [args...]` runs your test command once with the branch's production changes reverted and once at HEAD, in isolated checkouts with the network blocked, and exits 0 only when the tests fail without the fix and pass with it.

`status` with no argument resolves the latest thread for the repository you are standing in.
`resume` with no prompt prints the stored record and starts no turn.

`clean-gone` reads the `[gone]` upstream state that already exists in the repository; it does not fetch, invoke Codex, or contact GitHub.
It prints a preview of every candidate branch, its worktree if any, and either the action or the reason it is kept.
A direct terminal invocation authorizes the deletion without another prompt; piped or other non-interactive input prints the preview and deletes nothing.
It keeps the current branch, a branch checked out in the main worktree, a branch a rebase or bisect in some worktree will return to, a branch whose worktree is dirty (untracked files included, whatever `status.showUntrackedFiles` says, and any assume-unchanged or skip-worktree index entry, whose edits `git status` hides), locked, missing, or unreadable, a branch whose tip is not reachable from `origin/HEAD`, and a branch whose tip is not reachable from the current HEAD, which `git branch -d` would reject.
In a repository that merges by squash or rebase, merged branches are therefore kept.
Before each deletion, it builds the plan again and keeps any branch whose tip, worktree, or ignored entries changed since the preview.
It removes a worktree with `git worktree remove` without `--force` and then deletes the branch with `git branch -d`, never `-D`.
Removing a worktree deletes its ignored files, so the preview lists up to ten ignored entries for each worktree it will remove.
If `origin/HEAD` cannot be resolved, nothing is deleted and the command exits `3`; if a removal or deletion fails, it stops, reports what was not attempted, and exits `1`.
`docs/specs/2026-10-27-clean-gone-command.md` owns the full contract.

`commit` reads the staged diff, committed root `AGENTS.md` when present, and eight recent commit subjects.
It does not stage unstaged or untracked files.
The proposal runs in an ephemeral, read-only scratch directory with a managed `CODEX_HOME` and the shell tool disabled.
If Codex returns an authentication error, check the configured provider credentials.
If you use managed Codex login, sign in again using the managed `CODEX_HOME` from [First run](#first-run) before retrying.
The command sends the staged patch and style context without passing the repository root.
The read-only sandbox is a write boundary; it does not itself restrict every file the Codex process can read.
Long format is the default and records the proposed subject, a blank line, and the proposed summary as the commit body.
`--long` selects that format explicitly, while `--short` records only the subject.
The command displays the message, included body, and staged paths before committing.
A direct terminal invocation authorizes the commit without another prompt.
Piped or other non-interactive input can display a proposal but cannot authorize a commit.
After authorization, the command checks HEAD and staged content again, runs the normal Git commit hooks, and checks the resulting patch and complete message against the reviewed proposal.
It passes the complete message to Git through a private temporary file rather than shell interpolation.
If another writer changes HEAD or the index after that check, Git may create a different commit before this command can report the mismatch; inspect HEAD before retrying.
The model is asked to recommend splitting unrelated changes; the command does not split, push, or publish.
Diffs larger than 256 KiB are refused instead of being truncated.

Without `--staged`, `review` requires a named branch and a clean worktree because it reviews committed branch changes only.
With no argument, it resolves the symbolic `origin/HEAD` remote-tracking ref; one positional ref selects another base.
The command resolves and displays the exact HEAD, base commit, and merge base for a three-dot comparison.
It copies the exact committed comparison into a temporary standalone repository under managed runtime state, without retaining a remote to the source worktree.
Checkout construction ignores system and global Git configuration and preserves shallow source boundaries.
Tracked symlinks are written into the checkout as plain files that hold their target, so the review cannot follow one out of the checkout.
It invokes `codex exec` with the managed `CODEX_HOME` in that isolated checkout, using an ephemeral read-only sandbox and disabling user configuration.
System provider configuration can still apply, so the managed home alone does not identify which provider credentials are required.
The sandbox restricts writes but is not a universal filesystem read boundary; the isolated checkout keeps normal repository inspection away from transient source-worktree content.
The review must tie defects to changed paths and lines, explain their failure mechanism, and list missing verification separately from correctness findings.
After Codex finishes, the command rechecks HEAD, the branch ref, the base ref, and worktree cleanliness before it prints the response.
It discards a stale response if any reviewed input changed and never edits, commits, pushes, or publishes review comments.
If temporary-checkout cleanup fails, it emits a redacted warning without discarding the review response or replacing the original review failure.
If the user interrupts the review, it terminates the Codex process group and attempts checkout cleanup before returning a failure.
An empty comparison exits successfully without invoking Codex.

`review --staged` reviews only the staged changes against HEAD, so it can run before `commit`.
It needs an existing HEAD but not a named branch or a clean worktree, because unstaged and untracked content never reaches the review.
It fetches the HEAD commit into the same kind of isolated checkout and applies the staged patch there, then requires the checkout's index listing to match the source index byte for byte.
An intent-to-add entry from `git add -N` next to another staged change breaks that match, so the command stops with exit `3` before Codex runs.
An intent-to-add entry alone leaves the staged patch empty, so the command exits successfully without invoking Codex.
Tracked symlinks are written into the checkout as plain files that hold their target, so the review cannot follow one out of the checkout.
A merge in progress, an unresolved conflict, or a staged submodule is refused, and nothing staged exits successfully without invoking Codex.
If HEAD or the index changes during the review, the command discards the response; an unstaged edit does not.
The review rules, cleanup warnings, and interrupt handling are the same as for the branch review.
`--staged` cannot be combined with a base ref.

`pr` uses the same named-branch, clean-worktree, exact-comparison, isolated-checkout, race-recheck, cleanup, and interruption boundaries as `review`.
Before drafting, it runs `git diff --check` against the resolved base and HEAD commits.
That result is the only validation it reports as passed; it states explicitly that project-specific tests and quality gates were not run by the command.
The generated English Markdown contains exactly `## Summary` and `## Verification` sections and is limited to 64 KiB of UTF-8.
The command rejects terminal controls, an outer fence, or any Verification text other than the two host-supplied facts.
It also rejects raw angle-bracket syntax and fenced-code markers in Summary so Markdown cannot hide the Verification section.
The generation prompt tells Codex not to put validation results in Summary; the host does not attempt to infer the meaning of arbitrary prose with a word filter.
Successful output contains only the body so it can be redirected or passed to another command.
The command does not write a file, generate a title, contact GitHub, open or update a pull request, commit, or push.

`triage <pr>` requires a named branch, a clean worktree, and a local HEAD equal to the pull request's head commit on GitHub.
It reads that head commit and every page of the review threads through `gh api graphql`, using the existing `gh` login; `GH_TOKEN` and the other token variables are removed from the `gh` environment.
It selects an unresolved thread only when GitHub reports the author of its first comment as a `Bot` actor, never by the author's login.
More than 50 selected threads, or a selected comment above 8 KiB of UTF-8, is refused with exit `3` rather than truncated.
Codex runs in the same isolated checkout and read-only sandbox as `review`, receives the thread text inside a delimited data block that it must treat as data, and must classify every thread exactly once as valid, invalid, or already fixed with repository evidence.
After Codex finishes, the command reads the local HEAD and the pull request head again and discards the output with exit `3` if either moved.
It never replies, reacts, resolves a thread, edits a pull request, or pushes.
`docs/specs/2026-10-27-triage-command.md` owns the full contract.

`drift` requires a named branch and a clean worktree, and audits only the committed HEAD.
It audits `CLAUDE.md`, `AGENTS.md`, and `README.md` at the repository root and every Markdown file under `docs/specs/`; `docs/plans/` and `docs/notes/` are dated records and are never audited, and a repository with none of the audited documents exits `3`.
Codex runs in the same isolated checkout and read-only sandbox as `review` and must return a JSON list of findings, each with the document path and line, the stale claim, and a contradicting code path and line or a statement that the referenced item does not exist.
A finding outside the audited documents or at a line that does not exist at HEAD rejects the whole response with exit `1`.
The command exits `0` with no findings and `1` when it reports findings, rechecks HEAD, the branch, and worktree cleanliness afterwards, and discards the result with exit `3` if anything moved.
`docs/specs/2026-10-29-drift-command.md` owns the full contract.

`verify-fix` uses the same named-branch, clean-worktree, exact three-dot comparison, and isolated-checkout boundaries as `review`, and never runs Codex.
You name the test command after `--`; it runs as an argument vector without a shell, and the command never reads one from the repository.
A changed path is a test path when it lies under a `test`, `tests`, `__tests__`, or `spec` directory or its file name contains `.test.`, `.spec.`, or `_test.`; any `--test <path>` replaces those defaults.
An empty test set or production set is refused with exit `3`.
If the complete HEAD tree contains a tracked symlink, even an unchanged one, the command refuses with exit `3` before creating checkouts or running the test command and names the first symlink path.
This check covers HEAD only; a symlink present only in the merge base can still be restored as a plain file in checkout A.
Checkout A is HEAD with every production path restored to the merge base, and checkout B is HEAD.
Each `--with <path>` names an untracked path inside the worktree, such as `node_modules`, that is cloned into both checkouts with APFS copy-on-write.
Each run executes under `/usr/bin/sandbox-exec` with all network access denied, loopback included, reads of the source worktree denied, and file writes allowed only inside its checkout and a dedicated `TMPDIR`, plus `/dev/null`; if the sandbox cannot be applied, the command refuses to run.
Each run is limited to 10 minutes and 1 MiB of combined output, and a timeout or an exceeded limit is reported as neither a pass nor a fail.
The command prints both runs' status and an escaped tail of their output, rechecks the comparison afterwards, and discards the verdict with exit `3` if anything moved.
`docs/specs/2026-10-29-verify-fix-command.md` owns the full contract.

Exit codes:

- `0` succeeded, or the turn completed.
- `1` the turn, review, PR draft, or triage failed, `drift` reported findings or its Codex run or output failed, `verify-fix` did not verify the fix, a `clean-gone` worktree removal or branch deletion failed, the thread was not found, or output could not be written.
- `2` invalid command usage.
- `3` repository, comparison, preflight, or runtime preparation failed, including a failed Doctor check, or a triage GitHub read, size bound, or head check refused the run, or `verify-fix` could not classify, prepare, sandbox, or recheck its runs, or `drift` found no audited document or discarded a result whose inputs moved.
- `4` the App Server failed.
- `130` the turn was interrupted.

## Optional Oracle capability

Oracle is disabled for normal runs and is enabled only when `run` requests the `oracle` capability.
Set `ANDREW_AGENT_ORACLE_ROOT` to an existing absolute wiki root, then request the capability explicitly:

```bash
export ANDREW_AGENT_ORACLE_ROOT=/absolute/path/to/wiki
andrew-agent run --capability oracle /path/to/repository \
  "describe the change you want"
```

The bundle manifest must declare the optional `oracle` capability.
The Oracle root must not overlap the bundle source or runtime state root.
If the flag is present but `ANDREW_AGENT_ORACLE_ROOT` is unset, the command exits 3 with `Capability preparation failed: ORACLE_ROOT_UNSET.` A missing, unreadable, overlapping, or otherwise invalid root also makes the requested run exit 3 during runtime preparation.
The command never continues as a non-Oracle run after either failure.

Each new thread records its capability grant and a digest of the canonical Oracle root.
To continue an Oracle thread with a new prompt, provide the same capability and root:

```bash
export ANDREW_AGENT_ORACLE_ROOT=/absolute/path/to/the-same-wiki
andrew-agent resume --capability oracle <thread-id> "follow-up prompt"
```

A prompted resume refuses a different capability set or Oracle root.
`andrew-agent resume <thread-id>` without a prompt only reads the stored record, so it does not require the flag or an available Oracle root.

`andrew-agent doctor` does not take a capability flag.
When `ANDREW_AGENT_ORACLE_ROOT` is set, Doctor evaluates the optional Oracle input and reports `OPTIONAL_ORACLE` as ready or as a nonblocking warning.
When the variable is unset, Doctor reports that Oracle was not requested.

## Approval and safety model

Codex asks for approval before a gated action.
This agent answers that request itself, and the rule is strict:

**An approval is never granted unless stdin is a terminal.** In any non-interactive context, including a script, a pipeline, or CI, every gated action is declined immediately without a prompt.
This is a boundary, not a bug: the agent will not decide on your behalf.

On a terminal you get a bounded prompt naming the request, thread, turn, and item, the relevant context, and a numbered list of choices ending in `Selection:`.
Anything other than a listed choice is treated as the safest option, which is always a decline.
A malformed or unrecognized request is declined without being executed.

Beyond approvals, the agent refuses to start when the target repository is not clean, and it re-reads HEAD after the turn to report exactly what changed.

### The turn may only write inside the repository

Every turn runs under a `workspaceWrite` sandbox whose writable roots are the target repository and `/tmp`.
Network access is off.
Everything else is denied, including everything under `$HOME` and any shared SDK root.

The policy also names the process temporary directory, but that grants nothing here: the App Server child is started with an environment built from `CODEX_HOME`, `PATH` and, with the capability on, `LLM_WIKI_ROOT`, so `TMPDIR` reaches it unset.
A tool that reads `TMPDIR` therefore falls back to `/tmp` and stays inside the boundary.
**A tool that resolves the Darwin per-user temporary directory does not**: `confstr` answers from the system rather than the environment, so it still returns a path under `/var/folders`, which is outside both writable roots and is refused like any other outside path.

That keeps a turn's blast radius equal to the thing under version control.
It also means **a command that populates a cache outside the repository has nowhere to write**, so a toolchain whose mutable state lives outside the workspace may not work inside a turn.
A repository whose dependency tree is already installed can hide that entirely.

This boundary is measured rather than inferred.
`docs/notes/2026-09-02-sandbox-boundary-measurement.md` records a managed run in which a write inside the repository and a write to `/tmp` both succeeded while a write to a sibling directory outside both was refused, corroborated by the Codex session record as well as the command's own output.
`doctor` states the boundary before a turn starts, as the `SANDBOX_BOUNDARY` finding.

No specific toolchain is named here because none has been observed failing this way, and the measurement deliberately touched no real cache.
It shows what happens to such a write, not that any toolchain needs one.
`docs/notes/2026-08-25-writable-root-boundary.md` records which caches on one machine sit outside the boundary, and why an earlier claim that this stopped a real run was withdrawn.

## Runtime locations

The two base roots must not overlap, and an Oracle run adds a third root that must not overlap either base root:

- The bundle source root is `~/.codex`, overridden by
  `ANDREW_AGENT_CODEX_SOURCE`.
- All runtime state lives under
  `~/Library/Application Support/andrew-code-agent`, overridden by `ANDREW_AGENT_STATE_ROOT`.
- The optional Oracle root is read from `ANDREW_AGENT_ORACLE_ROOT` only when
  the `oracle` capability is requested.
  It must resolve from an absolute path to an existing readable directory.

`ANDREW_AGENT_CODEX_BIN` overrides the `codex` binary, which is otherwise resolved from `PATH`.

Under the state root:

- `codex-home/` is the managed Codex home the App Server runs against.
- `bundles/` holds built candidate artifacts, addressed by content.
- `threads/` holds one record per thread.
- `run.lock` is held for the duration of a command.
- `active-install.json` records what the current install owns.
- `install-journal.json` and `install-preimages/` exist only while an install
  is in flight.

State directories are created owner-only (`0700`) and are rejected if they are symbolic links or owned by anyone else.

## Recovery

**A command reports `Process lock release failed` or refuses to start.** Another `andrew-agent` process holds `run.lock`.
v0.1 does not reclaim a lock whose owner is gone; check for a live process, and remove the lock file only when you are sure none is running.

**Doctor reports `blocker ACTIVE_INSTALL` after a previous run was killed.** An install did not finish, so `install-journal.json` is still present and the installation is not yet considered valid.
Run the command again: a well-formed journal is rolled back automatically before the new candidate is installed, so this usually resolves itself.
Do not delete the journal or the preimages — they are the material that rollback consumes.
Only recovery state the program cannot account for, such as a malformed or orphaned journal, makes `run` refuse with exit 3 rather than install over an unknown state.

**Doctor reports `blocker STRICT_CONFIG` after a candidate is installed.** The real Codex rejected the configuration the bundle rendered, so `run` stops with exit 3 and `Candidate readiness failed: STRICT_CONFIG.` before the App Server starts.
This almost always means the manifest names a key this Codex version does not know.
Ask Codex directly which one:

```bash
managed="$HOME/Library/Application Support/andrew-code-agent/codex-home"
CODEX_HOME="$managed" codex app-server --strict-config --listen stdio:// < /dev/null
```

It names the offending field and line.
Remove that key from the manifest's `config_overrides` or `config_keys` and run again.

**Doctor reports `blocker SOURCE_DIRTY`.** Commit or stash the source root, or point `ANDREW_AGENT_CODEX_SOURCE` at a clean tree.

**Doctor reports `blocker CODEX_VERSION`.** The resolved `codex` is not the pinned version.
Install the pinned version, or point `ANDREW_AGENT_CODEX_BIN` at it.

**A run exits 3 with `Repository preflight failed`.** The target is not a Git worktree, is not clean, or contains a submodule.
The line names which:
`NOT_GIT_REPOSITORY`, `GIT_WORKTREE_DIRTY`, `GIT_HEAD_UNAVAILABLE`, `GIT_STATUS_FAILED`, or `GIT_SNAPSHOT_RACE`.
A submodule is reported by its own sentence rather than a code.
`Runtime preparation failed` and `Candidate readiness failed` name their cause the same way — the first with the failing installer or path check, the second with every Doctor blocker that stopped the run.
Those blocker codes are the ones `andrew-agent doctor` prints, so both commands answer in one vocabulary.

## v0.1 limitations

These are support boundaries, chosen deliberately.
None of them is hidden behind a fallback.

- **macOS only.** Every other platform is refused at startup.
- **One repository, one process.** A single lock covers the whole state root.
- **`run`, prompted `resume`, `pr`, and `review` require a clean target worktree.**
  `commit` has its separate staged-only boundary.
- **Submodules and gitlinks are unsupported.** Any `160000` entry, in the
  commit tree or in the index, is rejected.
- **The bundle source root must be clean, and bundled files must be tracked.**
  This is the boundary most likely to block you: measured on 2026-08-22, the default source root `~/.codex` carried 100 dirty entries, nearly all of them Codex's own writes under `memories/`.
  If you use Codex normally, that tree is almost never clean.
  Point `ANDREW_AGENT_CODEX_SOURCE` at a dedicated clean tree instead.
- **Approvals require a terminal.** Non-interactive contexts decline
  everything gated.
- **Git output is bounded at 16 MiB** per captured stream. A repository whose
  status or diff exceeds that fails rather than truncating silently.
- **Protocol lines are bounded at 16 MiB** of UTF-8 wire bytes.
- **A turn's final item list is not a complete inventory.** `codex-cli
0.152.1` completes a turn with an item view that is not the full inventory, so the terminal status is authoritative but the item list that arrives with it is not. Which view arrives depends on how the turn ended: a completed turn was measured as `summary` and an interrupted one as `notLoaded`, both against 0.148.0, and the reducer accepts either.
  What the agent reports is what it observed while the turn streamed.
- **A stale lock is not reclaimed automatically.**
- **Piping output to a reader that closes early misreports the outcome.**
  `andrew-agent doctor | head -1` or `| grep -m1 blocker` closes the pipe before the command has finished writing, so the write fails and the command exits 3 with `Doctor preflight failed.` even though Doctor ran correctly and the line you asked for was printed.
  Read the full output, or redirect to a file first, before trusting a nonzero exit from a piped invocation.
- **The Codex version is pinned exactly.** There is no compatibility range.
- **The `shared-memory` capability is unreachable.** Oracle is supported
  separately as the opt-in capability described above.

## Documentation

- [docs/architecture.md](docs/architecture.md): what a run crosses, layer by layer
- [docs/threat-model.md](docs/threat-model.md): what is trusted, what is not, and where each boundary sits
- [docs/dogfooding-case-study.md](docs/dogfooding-case-study.md): two real runs and what they found

## Development

```bash
pnpm check                  # typecheck plus every test layer
trunk check --all --no-fix
```

The generated-contract and real-Codex smoke gates below are opt-in and do not run by default:

```bash
# Verify the generated trees byte-for-byte against a pinned Codex.
ANDREW_AGENT_PINNED_CODEX_BIN=<pinned codex> pnpm test:contract

# Verify the real Codex accepts the configuration this product installs.
ANDREW_AGENT_REAL_SMOKE=1 \
  ANDREW_AGENT_SMOKE_CODEX_BIN=<pinned codex> \
  pnpm test:e2e
```

Both want the pinned release binary.
A standalone Codex install keeps its versioned releases under `~/.codex/packages/standalone/releases/<version>-<arch>/bin/codex`, which is outside the tracked source tree and so does not affect source cleanliness.

Unset, each skips with a printed notice; pointed at a version that does not match the pin, each fails and names the version it found.

## Codex App Server contract

The committed App Server TypeScript and JSON Schema artifacts are generated by exactly `codex-cli 0.174.0` without experimental fields.
Regenerate both trees from the repository root, using the pinned release binary rather than whatever `codex` resolves to on your PATH:

```bash
codex=~/.codex/packages/standalone/releases/0.174.0-aarch64-apple-darwin/bin/codex
"$codex" --version
"$codex" app-server generate-ts --out src/generated/codex-app-server
"$codex" app-server generate-json-schema --out schemas/codex-app-server
```

Generate into empty directories when replacing an existing contract; the generator does not remove obsolete files from its output directory.
Regenerating changes the trees, so it also changes `REQUIRED_CODEX_CONTRACT_DIGEST` in `src/constants.ts`.
Doctor compares that digest against a tree it regenerates from the resolved binary, which is how it tells the pinned binary apart from a rebuilt one that reports the same version while emitting a different contract.
Update the constant in the same commit; `pnpm test:unit` recomputes it from the committed trees and reports the computed digest as the actual value when they disagree, and running `andrew-agent doctor` against the pinned binary is the end-to-end check.

Do not edit or format files under either generated tree by hand.
The contract test regenerates both trees in a temporary directory and compares their complete relative path, mode, and byte inventories.

### Upstream contract monitoring

The `Codex contract monitor` workflow checks the latest stable `openai/codex` release daily at 03:17 UTC and supports manual runs from GitHub Actions.
Manual runs on other branches skip detection and publication.
It downloads the matching macOS binary, verifies the release asset SHA-256 and reported version, and generates both non-experimental contract trees in empty directories.
A newer release with identical paths and bytes creates no PR or mention.
A generation or download failure fails the workflow instead of reporting an unchanged contract.

When the contract changes, a separate job opens a draft PR with both generated trees, the runtime pin, contract digest, explicit version fixtures, and README updated together.
The draft mentions `AndrewDongminYoo` and records the comparison base, release, digest, and remaining verification.
Open and closed PRs for the same release suppress duplicate PRs; existing branches are never force-pushed or overwritten.
The release API request uses the detection job’s read-only `GH_TOKEN`, which is removed from candidate version and generator subprocesses.
The candidate binary runs only in the detection job with read-only repository permissions; only the publisher receives repository and PR write permissions.

The repository must enable **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests** for `GITHUB_TOKEN` to open drafts.
The workflow does not approve or merge PRs.
GitHub may require manual approval before CI runs on a PR created with `GITHUB_TOKEN`.
Required CI and an authenticated real-Codex smoke check still gate adoption; schema equality does not prove runtime compatibility.
See [GitHub workflow-token behavior](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).

When a maintainer marks a contract draft **Ready for review**, the **Codex contract PR body** workflow reads the live PR diff and uses the OpenAI Responses API to write or replace its **Summary** section.
It combines the generated summary with the latest PR body before posting, preserving release metadata, verification notes, and edits already present when it reads that body.
For large diffs it prioritizes hand-maintained source and test changes, includes generated contract changes within the input limit, and identifies partial coverage in the summary.
It reserves room for patches when the changed file list is large and reports omitted file metadata in the summary.
The workflow runs from the base branch and reads PR changes through the GitHub API.
Set the repository's GitHub Actions secret `OPENAI_API_KEY` to enable the workflow.
API failures leave the existing PR body available, and failed runs can be rerun from GitHub Actions.

For a local comparison without modifying the adopted contract, build first and run:

```bash
pnpm build
CODEX_MONITOR_OUTPUT="$(mktemp -d)" node .github/scripts/codex-contract-update.mjs
```

The output directory receives `result.json`; the workflow also uses `--prepare` to stage a candidate patch in its disposable checkout.
This comparison needs network access but no Codex login or inference request.

The generated TypeScript package uses the CommonJS boundary in `src/generated/package.json`.
The build copies that boundary to `dist/generated/package.json`; verify they stay identical with `cmp src/generated/package.json dist/generated/package.json`.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the generated contract trees.
