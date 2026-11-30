# Changelog

All notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Every release that changes plugin code or manifest files raises the `version` in `.claude-plugin/plugin.json`; installed clients only pick up a release whose version differs from the one they have.

## 0.2.13 - 2026-11-30

### Fixed
- Adding a Codex account preserves existing model routes and reports changes to the shared list; setup refuses requests to dropped models instead of sending them through the subscription.
- Setup prompts describe the free-text option without relying on its label in Claude Code.
- Codex spend-limit errors (`apiKeySpendLimitExceeded`, `projectSpendLimitExceeded`, `organizationSpendLimitExceeded`) are reported as rate limits instead of server errors and no longer retried as transient 500s.
- Codex `sandboxError` is reported as a request error and is not retried.
- Codex model lists without `nextCursor` are accepted.

### Changed
- Configuration documents that API requests require curl 7.76.0 or newer; the README and Limitations no longer quote a fixed context size from Claude Code's unrecognized-model warning.
- Corrected the 0.2.11 and 0.2.12 entries in place: removed the version-only claim, clarified when invalid tool-call IDs produce the unreadable-response message, and marked delivery of built-in patch rejections to the model as unverified.

## 0.2.12 - 2026-11-29

### Fixed
- Codex login: models run commands with the provided Bash tool again. In 0.2.11 the helper told models that built-in shell tools were unavailable, and some models then stopped running commands at all. That instruction is removed; the instructions are the same as in 0.2.10.

### Verified against a real Codex login
Not run for this release. The helper's instructions and tool descriptions are unchanged since 0.2.12.

### Not verified
- Adding a second Codex account and the setup changes were checked by the plugin tests only, not in a Claude Code session or with a real Codex login.
- The new Codex error kinds (spend limits, `sandboxError`) and a model list without `nextCursor` were checked against the Codex CLI 0.172.0 app-server schema and the helper tests, not against a real account reaching those limits.
- Whether models that call Codex's built-in patch tool receive the rejection and recover on their own. If app-server reports a `fileChange` item to the bridge, the bridge ends the turn with an error.

## 0.2.11 - 2026-11-29

### Fixed
- `web_fetch` now checks permission rules on every redirect URL, not just the first URL. A redirect to a different host needs the same approval as a direct fetch.
- When you change the active API's origin (scheme, host or port), readd a removed API, or repair a refused `baseUrl`, setup asks once before sending the stored key to the endpoint you choose. Readding no longer asks for approval to use the default loopback endpoint before you can enter your own.
- An API stream with a duplicate, empty or missing tool-call ID in one response now fails the turn instead of mismatching tool results. It reports `upstream sent an unreadable response` only if the HTTP status is below 400.
- A complete API stream can succeed even if curl exits nonzero afterward. HTTP 400 or higher, curl exit 22, stream errors and cancellation still fail the turn. Server-sent event (SSE) data that decodes to something other than an object is ignored unless it is an error event, which still reports an error.
- The model picker no longer offers a model ID that matches the API key echoed by the upstream. API models no longer list `generate_image` when image generation is off, and `imageModel` values such as `None` and `NONE` now mean no image model.
- The upstream domain block now matches only `anthropic.com`, `claude.ai` and their subdomains. A host that merely ends in those letters (for example, `my-anthropic.com`) is no longer blocked by that rule.

### Changed
- The stored-key confirmation and the menus for removing an API or logging out of or removing a Codex account now list the safe choice first, including in the dialog fallback used in Remote Control and narrow terminals.
- `/model-mod:status` and `/model-mod:doctor` distinguish a refused `baseUrl` from an invalid `apiKey`. Setup lets you replace a refused URL and explains when a key contains unusable characters, such as spaces in an authorization header pasted instead of a raw key. Key hints point to `/plugin → model-mod configure`. Status and doctor ignore an invalid key retained after an API is removed; setup still flags it when you try to readd that API.
- For Codex login, the helper now tells the model to edit files only with the provided tools because built-in patch and shell tools are unavailable. Reverted in 0.2.12: some models stopped running commands.
- Documentation in English and Traditional Chinese: clarified redirect approvals, `chmod 700` for manually created account directories, where the model-list request sends the API key, what the review gate sees for files stored through Git LFS or git-crypt, and how another program can take a default port when nothing is listening. Moved Transfer limitations to their own section and removed duplicate Configuration text.
- The first bullet of the 0.2.9 entry was corrected in place to distinguish the helper's HTTP 400 response from the generic failure shown in Claude Code sessions.
- Internal: removed redundant and permutation tests and unused fake-Codex branches, pinned the helper check's JSON fields with a test, shared the upstream URL validator and Codex failure messages, handled failures from optional toasts, and removed the unused `promptsDir` runtime value. No behavior change is intended for these internal edits.

### Verified against a real Codex login
Not run for this release.

### Not verified
- Codex CLI 0.172.0 through a full Claude Code session and on Windows.
- Models other than the ones the 0.2.8 checks used.
- The `web_fetch` redirect permission handling and the setup key confirmation were checked by the plugin tests only, not against real Claude Code permission rules or a real upstream.
- Chat requests through a Codex login were not re-run for this release; the tool instruction text changed, and whether models follow it was not checked.
- Other Codex login paths beyond the 0.2.8 checks (the tests use a fake `codex`).
- Ignore handling for the review gate with Git versions other than the one used in testing, with ignore files that are not regular files, in linked worktrees and submodules, and on Windows.
- The 8-option install form, the cleared retry status line and the unprefixed command results in Remote Control, desktop and VS Code sessions and on Windows.
- The setup menu order in the dialog fallback was checked by the plugin tests only, not in Remote Control or a narrow terminal.
- Whether a session started while the automatic fallback is active switches back after the reset.
- The text values `off`, `false` and `0` for `keepThinking`, `localTitle` and `localContext` in a configuration file are not covered by the tests. In a terminal session against a local test upstream, `keepThinking` and `localContext` behaved as off for these values and for the JSON number `0`, and no local title request was sent for `localTitle`; the title request to the official side was not observed.

## 0.2.10 - 2026-11-27

### Changed
- `tool_search` honors Claude Code deny rules for `mcp__model-mod__tool_search` and reports the rule's reason. It still never prompts; allow rules, bypass mode and `-p` work as before. If the permission check throws, lookup continues.
- Image generation through a Codex login now omits workspace context, permission instructions and project instruction files such as `AGENTS.md`, matching chat requests (`include_environment_context=false`, `include_permissions_instructions=false`, `project_doc_max_bytes=0`).
- `web_fetch` now refuses `*.localhost` and local host names written with a trailing dot (for example `localhost.`) before DNS lookup.
- The SessionStart hook and the background broker's child processes now start Python with `-E -s`, like other helper launches, so variables such as `PYTHONPATH` and user site-packages do not affect them.
- When a model is excluded because the Codex accounts directory is unavailable, `/btw` and compaction now report: `model is not in the allowlist; set codexAccountsDir in the settings file`.
- Documentation: Limitations clarifies that model-mod creates a missing account directory with mode 0700 and leaves existing permissions unchanged, and removes a stale caveat about real-Codex `outputSchema` verification. Features documents the `*.localhost` block and that `tool_search` honors deny rules without prompting. Both documents were updated in English and Traditional Chinese.
- Internal: moved comments, removed a stale test fixture and an unreachable branch, and extended tests. No behavior change is intended for those edits.

### Verified against a real Codex login
Checked on 2026-11-27 on commit `763f243` with Codex CLI 0.172.0, by calling the image helper directly (not through a Claude Code session, and not on Windows): image generation with the new settings returned a PNG and the helper reported success. The release commit changes only the version and this file.

### Not verified
- Codex CLI 0.172.0 through a full Claude Code session and on Windows.
- Models other than the ones the 0.2.8 checks used.
- The `tool_search` deny handling was checked by the plugin tests only; it was not run against a real Claude Code permission rule.
- Chat requests through a Codex login were not re-run for this release (no chat code changed since 0.2.8's checks).
- Other Codex login paths beyond the 0.2.8 checks (the tests use a fake `codex`).
- Ignore handling for the review gate with Git versions other than the one used in testing, with ignore files that are not regular files, in linked worktrees and submodules, and on Windows.
- The 8-option install form, the cleared retry status line and the unprefixed command results in Remote Control, desktop and VS Code sessions and on Windows.
- Whether a session started while the automatic fallback is active switches back after the reset.
- The text values `off`, `false` and `0` for `keepThinking`, `localTitle` and `localContext` in a configuration file are not covered by the tests. In a terminal session against a local test upstream, `keepThinking` and `localContext` behaved as off for these values and for the JSON number `0`, and no local title request was sent for `localTitle`; the title request to the official side was not observed.

## 0.2.9 - 2026-11-24

### Changed
- Codex errors with `codexErrorInfo` `contextWindowExceeded`, `bioPolicy`, `tooManyDenials` and `inferenceHookDenied` are no longer retried. The helper reports HTTP 400 (`invalid_request_error`), while Claude Code sessions show the generic failure: `app-server request failed; check Codex and try again`. `unauthorized` is unchanged.
- Documentation: the newest Codex CLI version checked in Limitations is now 0.171.0 (English and Traditional Chinese, matching the 0.2.8 check); the system tools list in Configuration now names `sleep` (retry waits), `wc` (API image generation) and `git` (review gate).
- Internal: removed a stale tested-version comment from `helper/bridge.py` and added unit test assertions for the four error mappings.

### Not verified
- Codex CLI 0.171.0 through a full Claude Code session and on Windows.
- Models other than the ones the 0.2.8 checks used.
- The four new error mappings were checked by the unit tests only; they were not provoked on a real Codex login.
- Other Codex login paths beyond the 0.2.8 checks (the tests use a fake `codex`).
- Ignore handling for the review gate with Git versions other than the one used in testing, with ignore files that are not regular files, in linked worktrees and submodules, and on Windows.
- The 8-option install form, the cleared retry status line and the unprefixed command results in Remote Control, desktop and VS Code sessions and on Windows.
- Whether a session started while the automatic fallback is active switches back after the reset.
- The text values `off`, `false` and `0` for `keepThinking`, `localTitle` and `localContext` in a configuration file are not covered by the tests. In a terminal session against a local test upstream, `keepThinking` and `localContext` behaved as off for these values and for the JSON number `0`, and no local title request was sent for `localTitle`; the title request to the official side was not observed.

## 0.2.8 - 2026-11-22

### Removed
- Options `codexStopGate`, `codexStopGateBlocks`, `toolsFile` and `codexKeepReasoning` are removed; leftover keys in the Claude Code settings file or in a configuration file (`MODEL_MOD_CONFIG`) are ignored silently without a warning (and are no longer checked by `/model-mod:doctor` or reported by `/model-mod:status`). The automatic Stop-gate review no longer runs, so anyone who had `codexStopGate` on no longer gets automatic review; the manual `/model-mod:review --gate` command and `/model-mod:transfer` are unchanged. Built-in and MCP tools are always offered with open object schemas, and the `no tool schemas; toolsFile could not be read.` warning is gone.
- The Codex login path no longer keeps or replays opaque reasoning across requests (the `mmcx1:` signature, `--no-keep-reasoning`, `experimentalRawEvents` and the `invalid_encrypted_content` retry are removed). With the default `codexThreadReuse: on`, forked requests never kept reasoning, so only `codexThreadReuse: off` is affected; `keepThinking` on the API path is unchanged.
- Legacy 0.1.x `/model` picker rows (`Local API via model-mod`) are no longer recognized as an ownership source; a model that is in no current list (allowlist, cached models or retired models) passes through to the client's upstream instead of being handled or refused locally.

### Changed
- `/model-mod:status`: the `Stop gate`, `keepReasoning` and `MCP without schema` rows are gone; the `Codex settings` group shows only when at least one Codex account is configured; the `tools` row is always `listed`.
- Codex parent thread reuse: the record key no longer includes the removed reasoning option (`no_keep_reasoning` / `experimentalRawEvents`). After upgrading, the first Codex request creates a new parent thread and the existing cleanup deletes the previous record for the same session, account, model and tool list.
- Internal: unused code paths and fields removed (helper JSON output reduced for `check`, `models` and `account-info`; unused job status `unknown` and `incompatible_protocol` error code removed; dedicated tests for removed features deleted), English and Traditional Chinese documentation updated to match, and on-disk formats left unchanged (`delegate/v1`, `threads/v1`, plugin store keys and `token.json`).

### Verified against a real Codex login
Checked on 2026-11-22 on commit `c8d86cf` with Codex CLI 0.171.0, by calling the bridge helper directly (not through a Claude Code session, and not on Windows): the five checks of `helper/live_contract.py` passed (sleep tool disabled, text and effort, history, tool use, write tool use); image generation returned a PNG and the helper reported success. The release commit changes only the version and this file.

### Not verified
- Codex CLI 0.171.0 through a full Claude Code session and on Windows.
- Models other than the ones the checks above used.
- The removals were checked by the test suite and by the checks above; the manual `--gate` review and `/model-mod:transfer` were not run against a real Codex login.
- Other Codex login paths with these changes beyond the checks listed above (the tests use a fake `codex`).
- Ignore handling for the review gate with Git versions other than the one used in testing, with ignore files that are not regular files, in linked worktrees and submodules, and on Windows.
- The 8-option install form, the cleared retry status line and the unprefixed command results in Remote Control, desktop and VS Code sessions and on Windows.
- Whether a session started while the automatic fallback is active switches back after the reset.
- The text values `off`, `false` and `0` for `keepThinking`, `localTitle` and `localContext` in a configuration file are not covered by the tests. In a terminal session against a local test upstream, `keepThinking` and `localContext` behaved as off for these values and for the JSON number `0`, and no local title request was sent for `localTitle`; the title request to the official side was not observed.

## 0.2.7 - 2026-11-22

### Changed
- `/model-mod:setup` now refuses a Codex login label containing `claude` or `anthropic` before creating an account directory or starting login; labels must be 1–32 characters of lowercase letters, digits and hyphens (`a-z0-9-`, starting with a letter or digit).
- After configuring a Codex login account, `/model-mod:setup` now tells you to use `/model-mod:model` to choose a model.
- When `models` contains a reserved name (`claude` or `anthropic`), `/model-mod:status` and `/model-mod:doctor` now report that specific cause and tell you to remove it in `/plugin → model-mod configure`, and `/model-mod:setup` can recover by confirming the stored API key and rewriting `models`.
- Manual Codex login commands shown in setup and error messages now include `--device-auth` (on both POSIX shells and PowerShell).
- When removing a Codex account with directory deletion fails or is cancelled after logout has already succeeded, the reply now notes that the Codex login was already removed (instead of saying nothing changed).
- When the 50-job limit is reached with no finished jobs to clear, the error now advises waiting for a job to finish or cancelling one with `/model-mod:cancel`; background job notices now say `ended` for non-completed jobs and point to `/model-mod:jobs <id>` (plus checking `git status` and `git diff` for `--write` jobs) instead of `/model-mod:result`.
- `/model-mod:doctor`, `web_search` and Codex helper failure messages now point to the Claude Code settings file for advanced options (`codexAccountsDir`, `pythonBin`, `codexWebSearch`, `codexKeepReasoning`, `codexThreadReuse`, `codexServiceTier` and the Stop gate) and to `/plugin → model-mod configure` for install-form options.
- Documentation: `web_fetch` redirect behavior is documented in How It Works and Compliance (up to five redirects; approval covers the initial URL only and a redirect can contact another host without another prompt); Troubleshooting documents stopping a previous background broker after a plugin update or removal, adds rows for invalid-option warnings and an unreadable `toolsFile`, updates guidance for failed, cancelled or interrupted `--write` jobs, incompatible app-server protocols, invalid or empty model lists, reserved `models` entries, rollback failure wording and running `/model-mod:doctor` first; Configuration clarifies the `contextWindow` range (32,000–4,000,000) and precedence over built-in API windows, that reserved `models` entries prevent loading the entire configuration, that setup refuses reserved Codex labels, and that status and doctor read live quota while automatic fallback polls at most every five minutes; Features and Limitations clarify interactive-only setup (and `-p` output), setup Esc cancellation order and three total dialog attempts, lowercase-only job IDs, bare `--model` names for review and rescue, `promptsDir` having no fallback to plugin prompts, `toolsFile` schemas, transfer thread retention, `Retry-After` failure wording, Esc handling for automatic versus manual gate reviews, and tested versions; the README clarifies hook-reload fallback, reusing the same account label on re-login, setting `codexBin` in `/plugin configure`, and plugin-hook test requirements.
- Internal: tests added or adjusted (including restoring `SIGTERM` alongside `SIGHUP` cancellation coverage) and a comment updated; no change in behavior is intended for those.

### Fixed
- Pressing Esc during an automatic Stop gate review (or hitting its timeout) now terminates the spawned review helper with `SIGTERM` and waits for it to exit before releasing the gate's reentry lock, and handles an early helper-result rejection during cancellation without an unhandled rejection. On POSIX, `helper/delegate.py` and `helper/image.py` also treat `SIGHUP` as cancellation alongside `SIGTERM` and `SIGINT`.
- Tool permission checks (`web_fetch`, `web_search`, `generate_image`) now check current permission rules before a remembered "Yes, and do not ask again this session" answer, so a current deny rule overrides the remembered approval while an allow rule still lets the call through.
- `imageModel: "none"` in a configuration file (`MODEL_MOD_CONFIG`) now disables the API image path instead of being treated as a model ID, matching plugin options.
- An explicit `contextWindow` now overrides the built-in API context window table (for models such as `gpt-5.6-sol` and `gpt-5.6-terra`), matching its existing precedence over the Codex catalog window.
- `/model-mod:setup` can now repair an invalid or refused `baseUrl` when an API key is already stored: it falls back to the default endpoint, confirms sending the stored key before any request, and lets you enter a replacement URL.
- `/model-mod:doctor` now also reports invalid Codex fields and invalid Stop gate settings when the plugin is inactive and returns early.

### Verified against a real Codex login
Checked on 2026-11-22 on commit `d0c83a7` with Codex CLI 0.171.0, by calling the bridge helper directly (not through a Claude Code session, and not on Windows): the five checks of `helper/live_contract.py` passed (sleep tool disabled, text and effort, history, tool use, write tool use); image generation returned an inline PNG (`result` present, no `fileId`) and the helper reported success. The release commit changes only the version and this file.

### Not verified
- Codex CLI 0.171.0 through a full Claude Code session and on Windows.
- Whether reasoning is kept after a fork.
- Models other than the ones the checks above used.
- No behavior changes were made after commit `d0c83a7`; the wording and behavior changes in this release were checked by the test suite only.
- Other Codex login paths with these changes beyond the checks listed above (the tests use a fake `codex`).
- Ignore handling for the gates with Git versions other than the one used in testing, with ignore files that are not regular files, in linked worktrees and submodules, and on Windows.
- The 8-option install form, the cleared retry status line and the unprefixed command results in Remote Control, desktop and VS Code sessions and on Windows.
- Whether a session started while the automatic fallback is active switches back after the reset.
- The text values `off`, `false` and `0` for `keepThinking`, `localTitle` and `localContext` in a configuration file are not covered by the tests. In a terminal session against a local test upstream, `keepThinking` and `localContext` behaved as off for these values and for the JSON number `0`, and no local title request was sent for `localTitle`; the title request to the official side was not observed.

## 0.2.6 - 2026-11-20

### Changed
- `codexThreadReuse` in the plugin options accepts the same values as `codexWebSearch` and `codexKeepReasoning`: `on`, `true`, `1`, `off`, `false`, `0` (text is case-insensitive) and the JSON values `true`, `false`, `1` and `0`. Until now `false`, `0`, `true` and `1` were reported as invalid and reuse stayed on; the warning `invalid codexThreadReuse; using on.` now appears only for a value that is none of these.
- A model step that fails with a Codex rate limit always says that it did not finish and will not be retried automatically; before, this depended on the wording of the reason.
- A failed side question (`/btw`) or compaction summary on a Codex login model reports a rate limit as "rate limited; check the account quota or try again later" and a timeout (HTTP 504 from the helper) as "app-server timed out; try again in a moment"; the timeout used to be reported as "app-server request failed".
- A failed or cancelled `--write` delegation tells you to check `git status` and `git diff` before running it again, in the foreground reply and in `/model-mod:result` for a background job; it used to say "check them".
- A background job (`/model-mod:review --background`, `/model-mod:rescue --background`) that is already finished when it is submitted now answers "Job finished." with its job line and a pointer to `/model-mod:jobs`; it used to report that the job had started.
- The permission prompt for `web_fetch` offers "Yes, and do not ask again this session"; the answer now covers the host of the URL asked about, not the tool, so a fetch of another host asks again. Redirects are not asked about, as before. For `web_search` it still covers the tool, and for `generate_image` the tool and the route (Codex login or API upstream), as before. The prompt shows the URL as the URL parser reads it (tabs and newlines in the typed text are dropped), and a URL longer than 300 characters is cut with a count of the characters not shown.
- Tool search ignores MCP tools whose names are not 1 to 64 characters of letters, digits, `_` and `-`.
- Documentation: `codexKeepReasoning`, `codexWebSearch` and `codexThreadReuse` list the accepted values; a model newly offered by Codex must be added to `codexModels` before it can be selected (new Troubleshooting row); Troubleshooting says that a model step that hits a quota limit does not complete and that a failed or timed-out `--write` job may already have changed the working directory; the features guide says what the "do not ask again" answer remembers, that built-in tool schemas come from `toolsFile` when configured, that `/model-mod:status` shows the Tools and Prompts diagnostics groups only with an API upstream, and which `--effort` values the review and rescue commands accept.
- Internal: unused code removed (a model refresh result, a prompt directory field, two unreachable branches), comments and module descriptions corrected, and tests added or adjusted; no change in behavior is intended.

### Fixed
- A `maxTokens` of `0`, a negative number or a fraction in the plugin options turned the whole mod off. It now falls back to 32000, as non-numeric text already did. A configuration file (`MODEL_MOD_CONFIG`) still requires a positive whole number.
- A `contextWindow` in the plugin options that is not a whole number from 32,000 to 4,000,000 is ignored. Before, the value was dropped but still counted as an explicit setting, so a Codex login model got 128,000 tokens instead of the window Codex reports for it.
- A `codexServiceTier` that is not text (for example a number) is now shown as invalid in `/model-mod:status` and `/model-mod:doctor`, as it already was in the status line when the plugin loads; the default tier is used as before.

### Verified against a real Codex login
Checked on 2026-11-16 on commit `420b5d4` with Codex CLI 0.169.0, by calling the bridge helper directly (not through a Claude Code session, and not on Windows):
- The checks made 8 model requests, with no rate-limit error and no retry.
- Image generation returned an inline PNG (`result` present, no `fileId`) and the helper reported success.
- The five checks of `helper/live_contract.py` passed: sleep tool disabled, text and effort, history, tool use and write tool use.
- A request with thread reuse started a fork (`thread/fork`), but no reasoning item was received before the fork, so whether reasoning survives a fork is still not verified.

### Not verified
- Codex CLI 0.169.0 through a full Claude Code session and on Windows.
- Whether reasoning is kept after a fork.
- Models other than the ones the checks above used.
- The changes made after commit `420b5d4` (the `maxTokens` fallback and the `web_fetch` approval and prompt) were checked by the test suite only, not with a real login.
- Other Codex login paths with these changes beyond the checks listed above (the tests use a fake `codex`).
- Ignore handling for the gates with Git versions other than the one used in testing, with ignore files that are not regular files, in linked worktrees and submodules, and on Windows.
- The 8-option install form, the cleared retry status line and the unprefixed command results in Remote Control, desktop and VS Code sessions and on Windows.
- Whether a session started while the automatic fallback is active switches back after the reset.
- The text values `off`, `false` and `0` for `keepThinking`, `localTitle` and `localContext` in a configuration file are not covered by the tests. In a terminal session against a local test upstream, `keepThinking` and `localContext` behaved as off for these values and for the JSON number `0`, and no local title request was sent for `localTitle`; the title request to the official side was not observed.

## 0.2.5 - 2026-11-14

### Removed
- `/model-mod:refresh` and the `refresh` key of a configuration file are removed. Restart Claude Code to read the prompt files again; in plugin-options mode it also reads the upstream model list again, while file mode (`MODEL_MOD_CONFIG`) never fetches it and uses the models in the file. Or run `/model-mod:setup` to change the model selection. A restart does not capture tool schemas: the command that `refresh` could run to rewrite `toolsFile` has no replacement, and `toolsFile` itself is read as before.

### Changed
- Model steps that fail at the upstream (any API upstream failure; Codex rate limits, timeouts and request failures) now say that the step did not finish and will not be retried automatically.
- Failed or cancelled write delegations warn that files may already have changed: in the foreground reply, and in `/model-mod:result` for a background job.
- Documentation: troubleshooting covers model-list configuration, missing background results and unfinished model steps.
- The API image success message labels the size as the requested size.
- The `/model-mod:setup` model-list fallback prompt says the list was not found and asks you to check `baseUrl` before entering model IDs.
- The install form (`/plugin configure model-mod@model-mod`) shows 8 options instead of 20: `baseUrl`, `apiKey`, `models`, `codexAccounts`, `codexModels`, `codexBin`, `fallbackModel` and `workerModel`. The other 12 (`imageModel`, `contextWindow`, `fallbackPercent`, `promptsDir`, `codexAccountsDir`, `pythonBin`, `codexThreadReuse`, `codexKeepReasoning`, `codexWebSearch`, `codexStopGate`, `codexStopGateBlocks`, `codexServiceTier`) keep their names and meaning but are set in the `options` object under `pluginConfigs` in the Claude Code settings file; the configuration guide lists them under Advanced options, and messages that used to tell you to configure one of them now say so.
- `maxTokens`, `contextWindow` and `fallbackPercent` accept a number written in quotes (`"80"`) as that number, and `codexStopGateBlocks` accepts `"1"` or `"2"`. Any other text in a number option is ignored as before (`codexStopGateBlocks` reports it as invalid).
- `keepThinking`, `localTitle` and `localContext` also accept the JSON number `0` and the text `off`, `false` or `0` as "off" (in the plugin options and in a configuration file); until now only the JSON value `false` turned them off.
- The review gate and the Stop gate no longer send untracked files that are ignored through the effective `core.excludesFile` (your global Git config, repository config and conditional includes are honored) or, when `core.excludesFile` is not set, Git's default user ignore file under `XDG_CONFIG_HOME` (`~/.config` by default), in addition to `.gitignore` files and `.git/info/exclude`. System-level Git config, other user-level Git settings (only the value of `core.excludesFile` is taken from your global config) and Git environment variables other than `HOME` and `XDG_CONFIG_HOME` are not read, so ignore rules that exist only there still do not apply and those files are sent.
- Codex login conversation requests start `codex app-server` with `project_doc_max_bytes=0`, so that Codex does not read project documents such as `AGENTS.md` from the helper's own working directory. Project instructions that Claude Code puts into the conversation are sent as before. Review, rescue and image generation start Codex as before.
- Status lines and command results no longer repeat the `model-mod:` prefix, and the `retrying (n/3)` status line is cleared when the turn ends. A response with status 200 whose stream cannot be read now reports "upstream sent an unreadable response" instead of "HTTP error".
- `/model-mod:doctor` points to the Troubleshooting page linked from the README, and that page now lists the doctor rows added in 0.2.4.
- Internal restructuring (turn-step helpers, shared app-server line handling, rate-limit mapping) with more tests around it; no change in behavior is intended.
- Documentation: a model chosen with `/model-mod:model`, and the switch made by the automatic `fallbackModel` fallback, are saved by Claude Code as the default model for new sessions. A session started while the fallback is active starts on the fallback model; if you close the session that switched before the limit resets, choose your usual model with `/model`.
- Documentation: with an empty `imageModel`, an image model found and kept by an earlier session is used first, then `gpt-image-2`, then the first `gpt-image*` the upstream lists.
- Documentation: when the job limit of 50 is reached, the oldest finished job is removed first, except that records marked `possible_leftover` are removed last; finished records older than seven days are removed when the background broker starts and about hourly while it runs.
- Documentation: changes to a tracked file are in the review gate diff even if an ignore rule also matches the file. A `generate_image` file saved in a Git repository is untracked and binary, so the gates return `unknown` until it is deleted or ignored by one of the rules listed in the features guide.
- Documentation: the README no longer lists the Claude Code versions that were tested; it asks you to check that `/model-mod:status` responds after installation. It also says that a "Configure model-mod" form may open after installation, that Codex login needs none of it and that the API route needs only `baseUrl` and `apiKey`.
- Documentation: the conversation text sent to your upstream, and on the Codex login path to OpenAI, can include account details that Claude Code adds, such as your email address, together with the working directory and git status.
- Documentation: in a configuration file, `models: []` does not list every chat model of the upstream; file mode never fetches the upstream's model list. `web_fetch` refuses every IPv6 literal URL, not only some.
- Documentation: uninstall steps now start with removing upstreams and accounts in `/model-mod:setup` and end with removing the marketplace. After a plugin update, a background broker that is already running keeps the old helper code until it exits or is stopped.

### Fixed
- A background job that failed to start no longer reports that it started.
- A background job command (`/model-mod:review --background`, `/model-mod:rescue --background`, `/model-mod:jobs`, `/model-mod:result`, `/model-mod:cancel`) used after the background broker exited from idleness (30 minutes) failed with "Background broker socket is unavailable"; the helper client now starts the broker again and retries once.
- `/model-mod:setup` for Codex login reports "codex unavailable; install Codex or configure codexBin" when the `codex` executable cannot be started.
- `/model-mod:doctor` still prints its report when the tool list cannot be read.
- Stopping the process group of a Codex child process (`codex app-server`, device login) no longer fails when the operating system refuses the signal; the child is stopped directly if it is still running.

### Verified against a real Codex login
Checked on the tree of this release with Codex logins, Claude Code 2.1.325 and codex-cli 0.167.2, in an isolated Claude Code configuration:
- The review gate returned `pass` for a repository that held only fake content.
- The Stop gate blocked once on a deliberately wrong uncommitted change: the model continued after the block, and the status line then showed the after-block notice ("changes were not re-reviewed after the block"). The text of the block reason and the number of model requests were not recorded.
- A conversation turn in a directory whose `AGENTS.md` held a code word did not repeat the code word (`project_doc_max_bytes=0`). This shows that the answer did not contain it, not that Codex never read the file.
- A turn that made one tool call (Read) on a second Codex login completed.

### Not verified
- Other Codex login paths with these changes beyond the checks listed above (the tests use a fake `codex`).
- Ignore handling for the gates with Git versions other than the one used in testing, with ignore files that are not regular files, in linked worktrees and submodules, and on Windows.
- The 8-option install form, the cleared retry status line and the unprefixed command results in Remote Control, desktop and VS Code sessions and on Windows.
- Whether a session started while the automatic fallback is active switches back after the reset.
- The text values `off`, `false` and `0` for `keepThinking`, `localTitle` and `localContext` in a configuration file are not covered by the tests. In a terminal session against a local test upstream, `keepThinking` and `localContext` behaved as off for these values and for the JSON number `0`, and no local title request was sent for `localTitle`; the title request to the official side was not observed.
- The isolated checks did not block the network at system level, so they do not independently show that no outside connection was made.

## 0.2.4 - 2026-11-08

### Changed
- `/model-mod:doctor` treats unsupported model lists (404, 405, 501 or non-JSON responses) as informational when models are explicitly configured; its 404 and invalid-list wording is clearer, and the 404 row of the English and Traditional Chinese troubleshooting pages was updated to match.
- Doctor lists up to four matching `account/model` candidates for ambiguous bare model IDs and suggests `account/model` for unmatched bare IDs with Codex accounts.
- Doctor reports whether the image tool is listed, missing quota usage figures and unusable `apiKey` characters.
- Doctor's Codex check says "Codex could not be started or did not answer" where it used to say "Codex was not found".
- Full-quota wording now follows the rounded usage figure; the `workerModel`/`fallbackModel` warning status lines no longer repeat the `model-mod:` prefix.
- The app-server feature-disable lists share a common base without changing their effective settings.

### Fixed
- When a configured `generate_image` tool disappears from the tool list, it is registered again at most once every 60 seconds and one status line is shown; registration failures expose only a short category.

### Not verified
- `generate_image` re-registration against a real client and a real Codex login (the tests use a stubbed host); the new doctor rows in Remote Control, desktop and VS Code sessions and on Windows.

## 0.2.3 - 2026-11-02

### Added
- `/model-mod:doctor` checks the setup in plain language and prints what is wrong and the next step: whether the plugin is active, whether the API upstream answers its model list (host shown only if it is a loopback address, never the key), invalid Codex settings, `workerModel`/`fallbackModel` values that are not accepted, and per Codex account the Codex install, login, quota read and full windows. It sends no prompt and uses no quota; an upstream configured with a header file is reported as not checked.

### Changed
- `workerModel` and `fallbackModel` accept a bare model ID (for example `gpt-6.1-sol`) under Codex login when exactly one Codex account offers it; with several matching accounts the status line lists up to four `<account>/<model>` candidates, and with none it says to use `<account>/<model>`.
- When a Codex account's quota window is full but upstream still reports ordinary usage as allowed, `/model-mod:status` and the diagnostics say so neutrally ("requests may fail") instead of implying the account is usable.

### Not verified
- A real Codex login with a bare `workerModel`; the exact error shapes the client engine returns for a missing interpreter or a failed network request (doctor classifies by message text and falls back to a generic row); `/model-mod:doctor` in Remote Control, desktop and VS Code sessions and on Windows.

## 0.2.2 - 2026-11-01

### Changed
- `/model-mod:status` prints a plain-text report in the order quota, current path and grouped diagnostics: one quota block per Codex account with 5-hour and weekly usage bars, percent used and the reset time (relative and local); a limited account, a failed query and an API upstream without quota data each carry a text marker (`[LIMIT]`, `[!]`, `[--]`) as well as their reason. Warnings come first, including the newest Stop gate warning of this session; line width follows the terminal and `NO_COLOR` or `TERM=dumb` gives `#`/`-` bars. While the Codex quota is read a toast says so; the status line, which holds messages such as the Stop gate warning, is not touched.
- `/model-mod:setup` shows its fixed menus (upstream, endpoint, model scope, confirmations, manage upstreams) in one pane that stays open until setup ends. Esc or the pane's close mark closes the pane and cancels: setup asks nothing more and writes no setting after that. A step that is already running (a model list request, an account logout) cannot be stopped; it finishes first and its result is discarded. A dialog that another command opens while a menu waits closes the pane the same way. Text inputs and menus of more than 12 entries stay dialogs; where no pane can be seated (`-p`, bridge sessions, a body too small) the menus are dialogs and a typed answer that is not a listed option is asked again, three times at most, then setup cancels.
- A second `/model-mod:setup` while one is open is refused.

### Not verified
- The setup pane in Remote Control, desktop and VS Code sessions; arrow-key selection in the pane was not driven in an automated terminal (Tab, Enter and Esc were). Checked on one Mac with Claude Code 2.1.316 only.

## 0.2.1 - 2026-11-01

### Changed
- Forked requests do not retain raw reasoning; disable thread reuse to allow retention.

### Added
- Reuse a short parent thread for Codex login requests with ephemeral forks and full history replay; the option can be disabled.

## 0.2.0 - 2026-10-31

### Added
- Structured manual Codex review gate and an optional, default-off Stop gate with a bounded block count; checked manually on one Mac, with ordering alongside the official Codex plugin unverified. A turn that continues after a block is not reviewed again.
- Keep opaque Codex reasoning in memory during tool exchanges using experimental app-server APIs; replay with a real Codex turn is unverified.
- Codex login supports native web search when permitted, with activity shown as one assistant text line per search.
- Interactive confirmation for workspace-write Codex rescue.
- Confirmed session transfer to a Codex account.
- Read-only Codex delegation: `/model-mod:review` (native review, `--base`, `--adversarial`) and `/model-mod:rescue` run in the foreground or with `--background`; `/model-mod:jobs`, `/model-mod:result` and `/model-mod:cancel` manage background jobs, with best-effort completion notices.
- Guided Codex device authentication during setup, with account directories shown in setup and status.
- Management of configured Codex accounts and API upstreams from setup, including logout and optional account-directory deletion.
- Codex login upstream through the official `codex app-server` and a local Python helper. Models use `<account>/<model>` IDs and display as `<model> @ <account>`; setup offers an upstream choice. Configure `codexAccounts`, `codexModels`, `codexAccountsDir`, `codexBin` and `pythonBin` in plugin options.
- Status reports Codex accounts and usage limits. API and Codex upstreams can coexist; Codex takes precedence for matching IDs.
- Codex login models can generate images on POSIX through a separate isolated app-server session; requested size and quality are not guaranteed.

### Changed
- Clamp Codex reasoning effort to the model catalog, show quota windows and plan, and support an optional priority service tier.
- Use official Codex rate limits for a configured fallback without automatic account rotation.
- Codex turns use client-provided dynamic tools; other built-in capabilities are disabled, with two MCP resource-list tools still available. Reserved `mcp__` and incompatible tool names use reversible aliases. Codex CLI versions below 0.165.0 are refused.
- The client's built-in ToolSearch is no longer offered to your models (API and Codex); the mod's own `tool_search` loads MCP tool schemas instead. `/model-mod:model` labels each model `(Codex login)` or `(API)`.
- Codex requests use bounded retries and handle upstream 429 responses. Codex uses native search instead of the mod’s `web_search` tool; its context window uses the effective account catalog value, falling back to 128,000 tokens.
- Side-question command messages no longer repeat the client label, and the informational agent message count status is no longer shown.

### Fixed
- Accept Codex workspace-write sandbox responses without explicit writable roots and avoid persisting project trust during rescue. Delegation and Codex image generation refuse enabled or unverifiable project configuration, including when an account already trusts a repository's project configuration.
- Transfer explains when a custom `CLAUDE_CONFIG_DIR` is unsupported.
- Warn instead of silently skipping damaged Git repositories, retain possible-leftover job warnings preferentially, bound process cleanup waits and explain overlong background socket paths.
- Check Codex image output paths before generation and keep image approvals separate for API and Codex upstreams.
- Improve background job cleanup and status messages; avoid appending native search text after a tool call.
- Allow the full device code lifetime during Codex setup and report expired login codes.
- Removing an API upstream disables it without clearing its key from the client’s secure storage; when readding it, setup confirms the host before sending the stored key.
- Explicit Codex `contextWindow` settings are no longer replaced by the default.
- Tool references in Codex tool results are separated from adjacent text.
- Waiting turns check every item for unsupported behavior and retain recognized dynamic tool calls received after interruption.
- Setup and status explain unsupported Codex versions, and model selection reports unavailable account directories.
- Codex turns that invoke built-in sleep or collaboration tools now end normally instead of failing.
- On the Codex path, `tool_reference` blocks in tool results are converted to text, one per line, so a conversation that used the client's tool search no longer fails with an invalid-request error.
- Use UTF-8 for helper standard streams and clarify setup and account-directory error hints.

### Documentation
- Update the English and Traditional Chinese README and documentation for both upstreams. Add a Windows verification checklist; Windows, Python 3.9 and concurrent use of two Codex accounts remain unverified.
- Record the tested Claude Code versions, explain the unrecognized model warning and link to device authentication instructions.
- Clarify Codex and API data flows, isolation limits, setup and refresh behavior, troubleshooting and unverified environments.

## 0.1.2 - 2026-10-30

### Changed
- Retries honour an integer `Retry-After` header on HTTP 429, 502, 503, 504 and 529: a value of 0–15 seconds raises the next wait to at least that value; a larger value ends the turn immediately with the HTTP status and the requested wait. Invalid values and HTTP dates are ignored. The header is read through curl's `--write-out` (curl 7.84 or newer; with an older curl the plain backoff applies), and after a streamed error event the request waits up to 2 seconds for it.
- A streamed request is aborted after about five minutes in which the upstream sends less than one byte per second. The turn is then retried against the same model if nothing was streamed yet.
- Failed requests say more about the cause: a final HTTP 429 reads `upstream rate limited (HTTP 429)`, and curl failures name a connection failure, a timeout or a TLS error with the curl exit code.
- With the plugin options, a session no longer waits up to 8 seconds for the upstream's model list. With cached models the list is refreshed in the background; without them the session waits at most 2 seconds. The image tool is registered when a background refresh finds an image model.
- `/model-mod:status` shows the host name only for loopback addresses (`localhost`, 127.0.0.0/8, `[::1]` and IPv4-mapped 127.0.0.0/8) and `host=remote` otherwise. It warns when plain HTTP sends the API key to a non-loopback host and when the configured `headerFile` is missing.
- Command replies no longer repeat the `model-mod:` label that Claude Code already adds. When the mod is inactive and `MODEL_MOD_CONFIG` is set, the message points to that file.
- `generate_image` creates the output file exclusively and refuses an existing file or symbolic link at the target even if one appears while the image is downloaded. A failed write removes the partial file, and the temporary file is removed when the call is interrupted. A target directory that cannot be resolved is reported as such.

### Documentation
- The marketplace description says the plugin does not modify the Claude Code binary.
- Documented the `Retry-After` handling and the `status` host and warning output; the status example in Troubleshooting shows the client's `model-mod:` label.
- Documented that a failed request is only ever retried against the same model.

## 0.1.1 - 2026-10-24

### Fixed
- A tool call that the upstream stream cut off before the end of its block is no longer handed to the client as a partial call. Tool chunks are now held until the block stops, so an interrupted tool call ends the turn cleanly or is retried instead of making the client resend the request on every turn.
- `generate_image` works with the BSD `sed` that macOS ships.

### Changed
- `generate_image` refuses a path that resolves outside the working directory (including through a symbolic link) and does not overwrite an existing file. The permission prompt shows the path.
- The four `/model-mod:*` commands can no longer be invoked by the model through the Skill tool; they remain available to you.
- A tool block whose `content_block_stop` is missing is emitted when `message_stop` arrives. Events after `message_stop` are ignored.

### Documentation
- Traditional Chinese limitations and features pages brought in line with the English pages.
- Documented that SDK and `-p` callers must check for a result starting with `model-mod:`, when the four tool definitions are registered, and that Claude Code 2.1.310 was tested.

## 0.1.0 - 2026-10-17 — first public release

### Added
- Models from your own Messages-compatible API next to the client's built-in models, chosen per session with `/model-mod:model`.
- `/model-mod:setup`, `/model-mod:refresh` and `/model-mod:status` commands.
- Streaming, tool calls, Skills, MCP servers, subagents and Workflow agents with your models, with retry of transient upstream errors before any output.
- `web_search`, `web_fetch` (with per-hop address checks), `generate_image` and `tool_search` for your models.
- The client's five effort levels, sent as a model suffix.
- Local compaction, session titles and `/btw` through your upstream, with prompts you can replace through `promptsDir`.
- Optional automatic switch to one of your models when the subscription's usage limit is reached (`fallbackModel`, `fallbackPercent`) and a `model-mod:local-worker` agent type (`workerModel`).
- Nine configuration options (`baseUrl`, `apiKey`, `models`, `imageModel`, `contextWindow`, `fallbackModel`, `fallbackPercent`, `workerModel`, `promptsDir`) and eight advanced options.

### Known limitations
- Tested on client versions 2.1.299 to 2.1.301. See [docs/LIMITATIONS.md](docs/LIMITATIONS.md) for differences from a subscription model and for behavior that has not been verified.
