# Bro My Limits

Check how many tokens your coding agents used, what they cost and when each account's limits reset. Compare Codex, Claude Code, Antigravity/Pi, OpenCode, Grok and Devin in one local dashboard.

## Install

Use Node.js 20 or newer. Use Node.js 22 or newer for optional Helm support. The installer can set up the Claude status line. Add `--no-statusline` to leave it alone.

**Linux and macOS**

```sh
curl -fsSL https://raw.githubusercontent.com/HaseebUllahButt/BroMyLimits/main/install.sh | sh
```

Or run `./install.sh 47291` from a checkout. The installer starts a user service. Run `bro-my-limits status` to check it and `bro-my-limits update` to update it. On macOS, you can also double-click `install.command`.

**Windows 10 or 11**

Use PowerShell with Git and Node.js installed. Keep the launcher window open.

```powershell
git clone --depth 1 https://github.com/HaseebUllahButt/BroMyLimits.git
cd BroMyLimits
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 47291
& "$env:LOCALAPPDATA\bin\cc-usage-dashboard.cmd"
```

## Read your first report

1. Open [the local dashboard](http://127.0.0.1:47291) and choose a provider.
2. Expand **Accounts**. Compare usage and reset times for each account. Percentages belong to separate limits, so the dashboard keeps them separate.
3. Open **Limit Economics** to see tokens and cost per percentage point. For example, 12,000 tokens over six percentage points gives 2,000 tokens per point.
4. With Helm, choose one machine or **All machines** to change the scope of reports.

The dashboard reads local agent records. Clicking **Refresh** on an account contacts its provider. Helm shares summaries across joined machines. These summaries exclude credentials and raw conversations.

### Antigravity OAuth migration

Local usage reports and quota readings from a running, signed-in Antigravity IDE need no new settings. With the IDE closed, **Refresh** can still use an existing access token with more than five minutes left.

To renew an expiring token, set both `ANTIGRAVITY_CLIENT_ID` and `ANTIGRAVITY_CLIENT_SECRET` in the environment of the dashboard process or its user service, then restart it. Use an authorized OAuth client that matches the refresh token. Changing clients may require signing in again with the matching client. Keep values out of the checkout and command history. If you cannot configure a matching client, use the IDE for limits. Missing configuration stops renewal before any OAuth request.

Earlier public revisions exposed embedded client credentials. Removing the defaults leaves those values in Git history and existing copies. Treat them as compromised. The credential owner should revoke or rotate them. Do not reuse the old values.

<details>
<summary>Where the numbers come from</summary>

| Provider | Source of limits |
| --- | --- |
| Codex | Rate limits in rollout transcripts |
| Claude Code | Status line and local configuration cache |
| Grok | CLI log and snapshot |
| Antigravity | Local language server while the IDE runs |
| Devin and OpenCode | Usage only |

Cache savings subtract the extra cost of cache writes from savings on reads. Providers without separate rates contribute tokens only to this calculation.

The app compares readings within one limit window. It can reconstruct Codex history from local sessions. Other measurements start when the app first runs. When a weekly window has moved five points or less, an estimate can use the last seven days of usage. Antigravity has separate quotas, so the app skips this estimate.

The live history lives in `limit-history.jsonl`. Codex backfill runs at startup and every six hours. Set `LIMIT_HISTORY_SAMPLER=off` to disable sampling or adjust `LIMIT_HISTORY_SAMPLE_MS` from the five-minute default.

</details>

<details>
<summary>Profiles, cached data and local API</summary>

The dashboard checks `~/.claude*`, `~/.codex*`, `~/.grok*` and Devin's `~/.local/share/devin/cli/sessions.db`. Override paths with `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_CONFIG_DIR`, `GROK_HOME` or `DEVIN_DB`. List additional folders in `CC_USAGE_CONFIG_DIRS`. OpenCode details need a Node.js build with `node:sqlite`.

Set `CC_USAGE_DISABLED_PROVIDERS=claude,codex` before launch to skip those providers. Hiding an account in Settings only changes its visibility.

Scans reuse unchanged databases and read new log entries from the last complete line. The app rebuilds `usage-cache.json`, `scan-index.json` and `limit-history-backfill.jsonl` if needed.

Try `curl http://127.0.0.1:47291/api/health`.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/limit-history` | Derived view: per account and window, the per-percent rate for each cycle plus a pooled figure. |
| `GET /api/limit-history/raw?account=&window=&limit=` | Raw ledger rows, for exporting or charting elsewhere. |
| `POST /api/limit-history/backfill` | Re-replay the Codex transcripts now. |
| `GET /api/usage` | Local and Helm peer usage: per-account spend, tokens, models, limits and prompt-cache stats. |
| `GET /api/usage?scope=local` | This machine only, with no peer aggregation. |
| `GET /api/health` | Lightweight service health check. |
| `GET /api/usage?force=1` | Re-check every file, seal included, and re-read only what changed. |
| `GET /api/usage?rebuild=1` | Distrust the cache key and re-read every byte. The repair for an entry whose `(mtime, size, ino)` lied. |
| `GET /api/cache` | What the scan cache is doing: files and databases reused, bytes skipped, per-account timings. |
| `POST /api/refresh-limits?id=` | Ask one provider for its limits over the network. The only path that does. |

</details>

<details>
<summary>Connect other machines with Helm</summary>

An installed peer shares `~/.helm/bro-my-limits.json` over an authenticated Helm tunnel on loopback port 47292. Sync runs every minute. A sleeping peer keeps its last reading in `helm-cache.json`. Revoked machines drop out.

Without the add-on, Helm reports supply totals but lack account limits and daily provider charts. The dashboard uses one source per machine. Copied session logs can still count twice across machines. Refresh limits on the originating machine.

```sh
bro-my-limits install-mesh VM
bro-my-limits install-mesh
bro-my-limits update --mesh
```

The first command targets one machine named VM. The others install or update across reachable peers. Targets need a POSIX shell, Node.js, tar and Helm SSH access. Retry offline machines after they reconnect.

Set these in the service environment and restart it.

| Variable | Purpose |
| --- | --- |
| `BRO_MY_LIMITS_HELM=off` | Read only local data |
| `BRO_MY_LIMITS_HELM_PEERS_ONLY=1` | Include only peers with this add-on |
| `HELM_DIR`, `BRO_MY_LIMITS_HELM_SOURCE` | Point to custom Helm locations |
| `BRO_MY_LIMITS_SYNC_PORT` | Change the sync port on all participating devices |

</details>

<details>
<summary>Installer options, portable Windows build and removal</summary>

On Linux or macOS, use `--skip-deps`, `--no-service` or `--no-browser` as needed. For the one-line installer, replace the final `sh` with `sh -s -- --no-browser`. Supply a port number to change the default. The compatible launcher is `cc-usage-dashboard`.

On Windows, install missing prerequisites with `winget install --id OpenJS.NodeJS.LTS -e` and `winget install --id Git.Git -e`. Reopen PowerShell afterward. Run `npm run build:windows` to create a portable ZIP in `dist/`. Extract it and run `start-dashboard.cmd`.

Run `./uninstall.sh` from the Linux or macOS checkout. On Windows, run `node "$env:LOCALAPPDATA\cc-usage-dashboard\uninstall.js"` to uninstall and restore backed-up Claude settings.

</details>
