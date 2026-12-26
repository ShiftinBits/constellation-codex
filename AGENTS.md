# constellation-codex

Codex plugin for Constellation code intelligence.

## Structure

- `.agents/plugins/marketplace.json`: local marketplace (`constellation-plugins`).
- `plugins/constellation/.codex-plugin/plugin.json`: plugin manifest.
- `plugins/constellation/.mcp.json`: stdio MCP server config. `--no-skills` keeps the server from serving the skills a second time; versions without that option ignore it.
- `plugins/constellation/skills/`: **generated, never edit it here** (see [Skills](#skills)). `*/SKILL.md` are the `$constellation:*` skills, `*/agents/openai.yaml` their Codex metadata and invocation policy.
- `skills.lock.json`: the `constellation-mcp` commit the skills were generated from.
- `plugins/constellation/hooks/hooks.json`: Codex `SessionStart`, `SubagentStart` and `PostToolUse` command hooks. The only hooks file the plugin loads; it registers no `mcp_tool` hook, so the plugin makes no `code_intel` call by default.
- `plugins/constellation/hooks/opt-in-hooks.json`: the two `mcp_tool` hooks (`PostToolUse` `Bash` search augmentation, `PreToolUse` `apply_patch|Edit|Write` impact notice) in the hooks.json shape (only `description` and `hooks`), for users to copy into `~/.codex/hooks.json`. Not loaded by the plugin.
- `plugins/constellation/assets/`: icons.
- Hook files in `plugins/constellation/hooks/`: `lib.js`, `classify.js`, `inject.js`, `bash.js`, `code-intel.js`, `freshness.js`, `programs.js`, `primpact.js`, `opt-in-hooks.json`, with `*.test.js` and `fixtures/` beside them; run `npm test`. `test/` holds the tests for the plugin configuration.
- Settings are environment variables (for example `CONSTELLATION_NUDGE_LIMIT`) because Codex plugins have no per-plugin user settings.
- Each `mcp_tool` `code` literal in `opt-in-hooks.json` must equal its `PROGRAMS` entry in `programs.js`. Programs stay self-contained (helpers nested inside the function). `programs.test.js` fails on drift and prints the expected literal.
- Hook state lives in `PLUGIN_DATA` or `os.tmpdir()/constellation-codex`, pruned after 7 days; hooks fail open within their timeout.

## Skills

The skills are copies of the shared ones in [`constellation-mcp`](https://github.com/ShiftinBits/constellation-mcp). CI checks out the commit in `skills.lock.json` and fails if a copy differs from what that commit generates, or if the commit is not on `constellation-mcp`'s `main`.

To change a skill:

1. Edit it in `constellation-mcp`: the text in `skills/`, or what only Codex gets (names, descriptions, `agents/openai.yaml`, rewording) in `scripts/skill-hosts/codex.mjs`. Merge that first.
2. Set `commit` in `skills.lock.json` to the full hash of a commit on `constellation-mcp`'s `main`, and check out that commit there.
3. Generate the copies and commit them together with the lock file:

   ```bash
   node <constellation-mcp>/scripts/export-skills.mjs --host codex --out plugins/constellation/skills
   ```

   The script lists files that are no longer part of the export; delete those. Add `--check` to only compare.

`.gitattributes` keeps the copies at LF, because the check compares bytes.

The skills read error codes from `errorDetails`, which `@constellationdev/mcp` 1.3.0 and older do not return. Do not release this plugin before the server version that adds it.

## Access key

- The hooks and the MCP server follow the same contract: a `CONSTELLATION_ACCESS_KEY` that is set always wins, even when it is invalid. Only when it is missing, empty or an unexpanded placeholder does `~/.constellation/credentials.json` count. `isConfigured` in `hooks/lib.js` must accept and refuse the same files as `src/config/access-key.ts` in `constellation-mcp`.
- The hooks only need yes or no. Never output the key, the file's content or part of either.
- Tests must not read the developer's own key file: point `HOME` and `USERPROFILE` at a temporary folder.

## Rules

- Active behavior belongs in skills and MCP.
- Use `mcp__constellation__code_intel` for structure: symbols, callers, dependencies, impact, architecture, orphaned code.
- Use local text search for literals, configs, logs, and fallback.
- Keep manifest paths plugin-relative.

## Decisions

- MCP server stays on `@constellationdev/mcp@latest`: with a warm npx cache the exact pin and `@latest` start in the same time (median 1.13s each) and both start offline, so pinning gives no startup benefit.
- `env_vars` lists `CONSTELLATION_API_URL` next to `CONSTELLATION_ACCESS_KEY`: without the address, a key for the user's own server would go to the default service in a project without `apiUrl`. A listed variable that is not set is left out of the server's environment, without an error or an empty value; one that is set but empty is passed on empty, which the server treats as not set (openai/codex `982695cd` and `2c3aa99b`, `rmcp-client/src/utils.rs` `create_env_for_mcp_server`). `HOME` (`USERPROFILE` on Windows) is always passed on, so the server finds the key file.
- Impact hooks are `mcp_tool` hooks on the plugin's own `constellation` server calling `code_intel` (the only MCP tool) with a fixed `code` program and the hook input as a structured argument, in `@constellationdev/mcp`'s hook mode. The normal `code_intel` envelope cannot be hook output because Codex hook output is `deny_unknown_fields`, so every call would fail (never block). A warm call takes a median 95ms; the first call of a session can wait on server start (about 1.1 to 1.5s) inside the hook timeout, then fails open.
- `mcp_tool` hooks (`type`, `server`, `tool`, `input`, `timeout`, `statusMessage`) call `code_intel` with `{"code": <PROGRAMS literal>, "cwd": "${cwd}", "hook": {"event": "<Event>", "sessionId": "${session_id}", "input": {"tool_name": "${tool_name}", "tool_input": "${tool_input}", "cwd": "${cwd}"}}}`, with no `settings`: adding the hook is the opt-in. Verified against openai/codex `982695cd` (`hooks/src/engine/mcp_runner.rs`): placeholders resolve recursively through objects and arrays, a string that is exactly one placeholder keeps the field's JSON type (so `hook.input.tool_input` is the Bash `{ "command": ... }` object), a missing field fails the hook (so only always-present fields are used, never `agent_id`), every `${...}` in any string is expanded (so program code never contains that sequence), and `input` must be representable as TOML (no `null`).
- The `mcp_tool` hooks are opt-in user hooks, verified against openai/codex `982695cd`: the plugin loads only the manifest's `hooks` path (`core-plugins/src/loader.rs` `load_plugin_hooks`); user hooks come from `hooks.json` beside the user `config.toml` or its `[hooks]` tables (`hooks/src/engine/discovery.rs`, `config/src/state.rs` `hooks_config_folder`); a hooks file accepts only `description` and `hooks` (`config/src/hook_config.rs` `HooksFile`, `deny_unknown_fields`); a user hook runs only once trusted in `/hooks`; and `server` is looked up by name across all MCP servers, plugin ones included under their `.mcp.json` key, with a user `config.toml` server of the same name winning (`codex-mcp/src/catalog.rs`, `connection_manager.rs` `validate_tool_call`).
- Bash hook `tool_input` is only `{ "command": ... }` (`core/src/tools/handlers/unified_exec/exec_command.rs` `pre_tool_use_payload`, and `core/src/tools/context.rs` `post_tool_use_input` for `PostToolUse`): the model's `workdir` never reaches hooks, so `primpact.js` resolves the repository from `cwd` and any `cd <dir>` in the line.
- PR impact runs inside `bash.js` (`PostToolUse` Bash), not as its own hook: a plugin `PreToolUse` Bash hook would start node on every shell command, and a user hook cannot reach the plugin's files because Codex sets `PLUGIN_ROOT` only for plugin hooks (`hooks/src/engine/discovery.rs`). `PostToolUse` Bash fires only when the command finishes inside its yield time, 10 s by default (`core/src/tools/handlers/unified_exec.rs` `default_exec_yield_time_ms`; `post_tool_use_response` is `None` while the process runs).
- Plugin layout stays on `.codex-plugin/plugin.json` and `.mcp.json` until a cross-plugin format decision: portable `mcp.json` cannot forward `CONSTELLATION_ACCESS_KEY` (its `env` expands only `${PLUGIN_ROOT}` and `${PLUGIN_DATA}`, Agent Plugins spec 1.0.0 section 9.2), so the overlay with `env_vars` would still be required.
- Distribution stays marketplace-only: the public directory requires no lifecycle hooks and a remote HTTPS MCP endpoint, but this MCP server must run locally to read `constellation.json` and the git branch (OpenAI plugin submission docs, checked 2026-10-19).

## Worktrees

Create git worktrees only under this repo's `.claude/worktrees/<branch-slug>` (already gitignored), e.g. `git worktree add .claude/worktrees/feat-x -b feat/x origin/main`. Never create them outside the repo (e.g. sibling `../constellation-<name>-<branch>` folders) or in a `.worktrees/` directory.
