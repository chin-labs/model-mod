# Troubleshooting

[繁體中文](TROUBLESHOOTING.zh-TW.md) · [README](../README.md)

## Check that it works

After `/model-mod:setup`:

1. Run `/model-mod:status`. When the mod is active it prints a report whose first line is `model-mod <version>: picker=active` (followed by `; N warnings` when there are warnings), then QUOTA, CURRENT PATH and DIAGNOSTICS. Under DIAGNOSTICS, the Picker group shows `picker active` and `models`, the number of models offered, and with an API upstream also `host` and `config`; a Codex login adds one group per account. `model-mod: inactive; …` means there is no usable upstream configuration (see [Symptoms](#symptoms)). If the reply is a text saying that the plugin hooks are not loaded, the plugin is not active in this session: run `/reload-plugins` or restart Claude Code.
2. If something is wrong, run `/model-mod:doctor`. It sends no prompt and uses no Codex quota or model tokens. It checks the API models list for key-configured upstreams and each Codex account's login and quota; it does not check header-file upstreams or prove a chat request will succeed.
3. Run `/model-mod:model`, pick one of your models and send a short message. The answer comes from your upstream. If the upstream is down or rejects the key, the turn ends with an error message; it is never retried on your subscription.

## Symptoms

| Symptom | Likely cause | What to do |
|---|---|---|
| Status shows `inactive`, or no models are listed | No valid upstream configuration, a refused URL, or a `models` entry containing claude/anthropic, or the plugin is not loaded | Configure Codex accounts and models or an API key and permitted URL, run `/reload-plugins`, then `/model-mod:setup`. |
| An account block is marked `[LIMIT]` | A window is at 100% used, or the account reports a rate limit (the reason is on the block); a model step that hits the limit does not complete | Wait for the reset time shown, or use another account or a `fallbackModel`. |
| An account block shows `無法取得: …` | The quota query did not finish: not logged in, `codex` missing or a timeout | Read the reason, then the account's `login` and `codex` rows under DIAGNOSTICS; other accounts are unaffected. |
| An API upstream shows `沒有額度資料` | API servers report no quota | Expected; nothing to fix. |
| The setup pane says `Keyboard not captured` | The pane does not hold the keyboard | Press Ctrl+X, then Tab. |
| `setup is already open; finish or close it first.` | A setup pane from an earlier `/model-mod:setup` is still open | Finish it, or press Esc in the pane. |
| Model-list error during setup | Network, authentication or server problem | Fix the upstream or key and run setup again. Alternatively, set `models` by hand in the plugin’s `options` object under `pluginConfigs` in the Claude Code settings file and use them without setup; restart Claude Code. Setting `models` by hand does not fix a wrong key or URL. |
| Doctor reports refused, DNS, timeout or TLS | The API URL or network is unreachable | Check the address, network and TLS certificate. |
| Doctor reports 401 or 403 | The API key was rejected | Check the key in `/plugin → model-mod configure`. |
| Doctor reports `The apiKey option holds characters that cannot be used.` | With a base URL and no valid Codex upstream, a nonempty key is not a string, exceeds 512 characters, or contains characters outside the permitted printable ASCII range (including spaces, double quotes and backslashes) | Re-enter the key in `/plugin → model-mod configure`. |
| Doctor reports `A quota window reported no usage figure.` | A quota window has no usage figure | Check `/model-mod:status` and try again later. |
| Doctor reports `image tool: not listed` | The image tool is not listed | Start a new session, or run `/model-mod:doctor` again after the next prompt. |
| Doctor shows `[--]` for an unsupported models list | With explicit `models`, a 404, 405, 501 or non-JSON response is informational and does not count as a problem | The configured models are used. |
| Doctor reports 404 | The API base URL may include `/v1` or a wrong path prefix | Set the base URL without `/v1`. |
| Doctor reports 429 or a 5xx error | The API is rate limited or has a server error | Wait and try again. |
| `invalid codexThreadReuse; using on.` or a similar `invalid …; using …` warning | An option has an unsupported value | The default shown in the warning is used; see [Advanced options](CONFIGURATION.md#advanced-options) for accepted values. |
| Doctor reports an invalid or empty models list | The server did not return a valid, non-empty models list | Check that the server offers a `/v1/models` list, or set `models` explicitly. |
| `model is not in the allowlist` | The ID is outside `models` | Choose an allowed ID or update the list. |
| `No result is available.` for a background job | The job has not finished, or it failed or was cancelled; only a completed job has a result | Check its state with `/model-mod:jobs`. A failed, timed-out, cancelled or interrupted `--write` job may already have changed the working directory; check `git status` and `git diff`. |
| Background jobs fail right after a plugin update or removal | The previous version’s broker is still running | On macOS or Linux, run `python3 /path/to/updated/plugin/helper/delegate.py client shutdown <<<'{}'` with the same `XDG_STATE_HOME` the previous broker used (leave it unset if it used the default). Wait for `model-mod/delegate/v1/broker.pid` in that state directory to disappear, then retry. This interrupts any jobs still running under the old broker. |
| `This model step did not finish` | The step failed and model-mod will not retry it automatically; any earlier automatic retries have already happened. | Check the last message and send it again if needed. |
| Claude Code reports an issue with the selected model (usually a newly released Codex model) | The model ID is not in `codexModels` | Add the ID in `/plugin configure model-mod@model-mod`, or select the new model in `/model-mod:setup` to add it without dropping existing entries. Before removing a model from `codexModels`, switch every session using it to another model with `/model-mod:model` or `/model` so requests do not fall through to the subscription. |
| Errors after selecting a model | Model unavailable, upstream down or key rejected | Run `/model-mod:doctor` first; fix the upstream, model or key, then restart Claude Code. There is no subscription fallback. |
| Effort suffix rejected | The upstream does not understand `model(level)` | Set the advanced option `effortMode` to `none`. |
| Image tool missing or refused | No local model selected, API image model missing, permission denied, or Codex login, quota or image generation unavailable | Select a configured model and approve the request. API models need `imageModel` (an [advanced option](CONFIGURATION.md#advanced-options)); Codex uses its built-in image model. For Codex failures check login, quota and the CLI version. If the image exceeds 20 MiB, request a smaller image; if the output path exists or is outside the working directory, choose another path. |
| `web_fetch` refuses a URL | Not HTTP(S), or a private destination | Use a public HTTP(S) URL. |
| Compacts too early, or long input is rejected | The assumed window differs from the model's real one | Adjust `contextWindow` (an [advanced option](CONFIGURATION.md#advanced-options)). |
| Actions blocked in auto permission mode although the upstream works | The classifier runs on your subscription and failed | Use default or acceptEdits mode with allow rules. |
| Claude Code starts on an unusable model after uninstalling | Claude Code saved your last model selection | Run `/model sonnet`, or remove the saved `model` entry from your settings. |

## Codex login

| Symptom | What to do |
|---|---|
| Not logged in or account directory missing | Run `/model-mod:setup`, select Codex login and follow the device-auth link and code; select Continue after logging in. If setup cannot obtain the link or code, follow its manual terminal commands and rerun setup. Windows uses PowerShell commands instead. |
| `model is not in the allowlist; set codexAccountsDir in the settings file (see Advanced options in the configuration docs)` | The accounts directory could not be determined, so Codex model IDs were excluded. Set an absolute `codexAccountsDir` (an [advanced option](CONFIGURATION.md#advanced-options)), or make sure `HOME` or `APPDATA` is available for the default directory; create the account directory and log in if needed. Reload the plugin. |
| Codex too old | Upgrade the official CLI to at least 0.165.0, then retry. |
| Helper cannot start | Install Python 3.9+ and check `pythonBin` and `codexAccountsDir` (both [advanced options](CONFIGURATION.md#advanced-options)); check the `codexBin` path. Executables must be command names or absolute paths. |
| `Codex used a built-in tool that model-mod does not support` | The helper stopped the turn on an unsupported item. Check the Codex version and effective settings before retrying. See [limitations](LIMITATIONS.md#codex-login-limitations). |
| `incompatible app-server protocol; update or check Codex` | Update or check Codex and its effective settings before retrying. If you already use the latest Codex, make sure model-mod is up to date too; if it is still incompatible, point [`codexBin`](CONFIGURATION.md#codex-login-options) to an older compatible Codex (minimum version 0.165.0). |
| Tool name appears as `bridge_` followed by a hash | Reserved names such as `mcp__...` and names outside Codex's accepted format are mapped to aliases for the Codex call and restored on return. See [limitations](LIMITATIONS.md#codex-login-limitations). |
| 429, quota or rate limit | Check your Codex subscription's quota and reset time. Before output, retries use `Retry-After` up to 15 seconds; a longer requested wait ends the turn. No automatic account rotation occurs. |
| Transfer rejects a custom `CLAUDE_CONFIG_DIR` | Transfer supports the default `~/.claude` directory only: Codex 0.166 import detection was tested to search `HOME/.claude`. Unset the custom setting and use a session from the default directory. |
| Account configuration failed and rollback failed | Open `/plugin configure model-mod@model-mod` and manually restore the previous `codexModels` value; check `codexAccounts` too. Then rerun setup if needed. |

If setup cannot display the device-auth link and code, follow its displayed commands or create the account directory yourself and run `CODEX_HOME=<codexAccountsDir>/<account> codex login --device-auth`. On Windows, use the account-specific `CODEX_HOME` in PowerShell. Then run setup again.

In setup, **Manage configured upstreams** offers **Log out** (retains settings and the account directory) and **Remove** (removes settings and retains the directory unless you confirm deletion separately). Deletion is limited to that account's directory and attempts logout first. If credentials remain after logout, the directory and settings are retained; run the displayed logout command and retry. If a removed model remains selected, use `/model` to choose another model. A file-provided API must be removed by editing its configuration file yourself. Removing an API disables it but leaves its key in the client’s secure storage; model-mod cannot clear the key. When readding an API or changing its origin, setup confirms the destination before sending the stored key.

## Update

```bash
claude plugin marketplace update
claude plugin update model-mod@model-mod
```

Then restart Claude Code to apply the update. An update arrives only when the release has a new version (see the [changelog](../CHANGELOG.md)). Updating replaces the files in the installed plugin directory, so keep custom prompts in a directory set with `promptsDir`; your configuration is stored outside the plugin directory.

## Uninstall

1. Run `/model-mod:setup` → **Manage configured upstreams** and remove upstreams or accounts you no longer want. Remove file-provided APIs by editing their configuration files; model-mod cannot clear stored API keys from the client’s secure storage.
2. Select a subscription model (for example `/model sonnet`); Claude Code saves interactive model choices as its default.
3. Run `/plugin uninstall model-mod@model-mod` in a session, or `claude plugin uninstall model-mod@model-mod` in a shell, then restart.
4. Remove the marketplace with `claude plugin marketplace remove model-mod` or `/plugin marketplace remove`.

Unless removed by hand, the plugin cache, Codex logins and Codex thread files under the accounts directory, job records and results under `delegate/v1` and the thread registry under `threads/v1` remain. After all sessions close, an idle broker exits by itself within about 30 minutes.
