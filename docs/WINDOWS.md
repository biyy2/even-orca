# Even Orca on Windows (Tailscale-only)

Even Orca is self-hosted and Windows + Tailscale only. cloudflared, public tunnels, ntfy.sh and non-Tailscale LAN connections are intentionally disabled. It is for local / self-hosted personal use only and is not published on the Even Hub Store; the primary way to run it on G2 is **Even Hub Prototype Mode** (section 6). Because `app/app.json` ships with an empty network allow-list, you must build the app yourself first.

## 1. Prerequisites
- Node.js 20+, Orca (CLI at `%LOCALAPPDATA%\Programs\orca\resources\bin\orca.exe`, auto-detected; override with `ORCA_BIN`), Tailscale (logged in).
- `npm install --prefix app` once. (`app/.npmrc` sets `legacy-peer-deps` because the Even Hub CLI declares a TypeScript 5 peer.)
- `npm run doctor` checks everything (whisper is optional).

## 2. Run
| What | Command |
| --- | --- |
| Foreground | `npm start` |
| Hidden background | `npm run bg:start` (PID `run\bridge.pid`, log `run\bridge.log`); `npm run bg:status`, `npm run bg:stop` |
| PowerShell helper | `powershell -ExecutionPolicy Bypass -File scripts\windows\even-orca.ps1 start\|stop\|status\|pair\|doctor\|build` |
| Pairing info | `npm run pair` (add `-- --copy` to copy the code, `-- --json` for JSON) |

The bridge listens on `127.0.0.1:8787` and the Tailscale IPv4 (`tailscale ip -4`), nothing else. Requests from outside `100.64.0.0/10` / loopback get 403; `/api/*` needs `Authorization: Bearer <token>`.
Token: `bridge/.token`, created on first run (git-ignored, ACL restricted with `icacls`). Rotate by deleting it and restarting. `EHO_TOKEN` overrides.

Other env vars: `PORT`, `HOST` (comma list, explicit override), `EHO_TAILSCALE_IP`, `EHO_DNS_NAME`, `EHO_HTTPS_URL`, `ORCA_BIN`, `TAILSCALE_BIN`, `WHISPER_BIN`, `WHISPER_MODEL`, `WHISPER_LANG`.

## 3. Optional HTTPS via `tailscale serve`
The phone webview may refuse plain `http://` to a Tailscale IP. If so, expose the bridge on its own HTTPS port (this does **not** touch an existing `serve` mapping on 443). Run yourself:

```
tailscale serve --bg --https=8443 http://127.0.0.1:8787
```

Then re-run `npm run pair` (the HTTPS URL is auto-detected from `tailscale serve status` and put first in the pairing code) and `npm run build:app` (so the URL is in the package's network whitelist). Undo with `tailscale serve --https=8443 off`.

## 4. Autostart at logon (Task Scheduler) — not done automatically
Run in an elevated or normal PowerShell if you want it:

```powershell
$repo = 'C:\path\to\even-orca'   # your clone
$action  = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$repo\scripts\windows\run-bridge.ps1`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
Register-ScheduledTask -TaskName 'EvenOrcaBridge' -Action $action -Trigger $trigger -Description 'Even Orca bridge (Tailscale)'
# remove: Unregister-ScheduledTask -TaskName 'EvenOrcaBridge' -Confirm:$false
```
(Do not run both the task and `npm run bg:start`; they use the same port.)

## 5. Voice (optional)
Without `whisper-cli` the bridge runs normally; the voice item disappears from the reply menu and `/api/transcribe` answers 503 with a clear message.
Lookup order — binary: `WHISPER_BIN` > `bridge/config.local.json` `whisper.bin` > `tools/whisper/bin/whisper-cli.exe` > PATH. Model: `WHISPER_MODEL` > `whisper.model` > `tools/whisper/models/ggml-small-q5_1.bin` (or small / large-v3-turbo-q5_0 / base) > `~/.cache/even-orca`.
`tools/whisper/` and `bridge/config.local.json` are gitignored. Install: unzip `whisper-bin-x64.zip` from the ggml-org/whisper.cpp releases (the `Release\\whisper-cli.exe` and all DLLs) into `tools/whisper/bin/`, and put a multilingual `ggml-*.bin` (not `*.en`) in `tools/whisper/models/`; `npm run get-model` fetches large-v3-turbo-q5_0 (~550 MB) instead.
Example `bridge/config.local.json`: `{ "whisper": { "bin": "tools/whisper/bin/whisper-cli.exe", "model": "tools/whisper/models/ggml-small-q5_1.bin", "language": "auto", "threads": 8 } }`.
STT language defaults to **`auto`** (whisper detects the spoken language; needs a multilingual model, not `*.en`). To pin one language: `WHISPER_LANG` > `whisper.language` > `bridge/config.json` → `stt` (e.g. `{ "ja": "ja", "default": "auto" }` maps the app language to a fixed STT language).

## Orca chat sessions
`/api/threads` lists terminal agents *and* Orca chat sessions (`orca agent list`, `kind: chat`), newest first; each item has `kind: "chat" | "terminal"`. Chat handles are `chat:<orca_session_id>`. Reading uses `orca agent read` (last few messages, tool calls dropped); replying (preset, voice or text) uses `orca agent send`, which queues behind a running turn. Digit-only presets ("1/2/3") are for terminal menus and are refused for chats.

## 6. Run on G2: Even Hub Prototype Mode (primary)
`npm run build:app` → `app/even-orca.ehpk` (package id `com.biyy2.evenorca`, override with `EHO_PACKAGE_ID`; name `Even Orca`, override with `EHO_APP_NAME`). The network whitelist is generated at build time from the detected Tailscale addresses into `app/app.personal.json` (git-ignored); the token is never included. Add more origins with `EHO_EXTRA_WHITELIST=https://a.ts.net,http://100.x.y.z:8787`.

The public `app/app.json` has an empty allow-list on purpose, so this self-build step is required; there is no shared prebuilt package.

Load on Even Hub / G2 with **Prototype Mode** (primary, recommended):
1. `npm run build:app`, then start the bridge (`npm start` or `npm run bg:start`).
2. In `app/`, generate the QR code pointing to your PC's Tailscale bridge URL:
   ```
   npx evenhub qr -u http://<your-tailscale-ip>:8787/
   ```
   or, with `tailscale serve` (section 3):
   ```
   npx evenhub qr -u https://<pc>.<tailnet>.ts.net:8443/
   ```
   Do not pass `-e` if you want the QR code printed directly in the terminal (`-e` opens it in an external program).
3. On the phone, enable **Prototype Mode** in the Even app / Even Hub and scan the QR code. Even Orca launches directly from your local PC over Tailscale.
4. Open **Even Orca**, paste the code from `npm run pair`, tap *Save and reconnect*.

Optional alternative: sideload the self-built `app/even-orca.ehpk` via the Even Hub developer flow (Even App → developer / Even Hub → upload `.ehpk`). Prototype Mode is the primary local workflow.

## Session hide / restore and ordering
State lives in `bridge/hidden.json` and `bridge/order.json` (both git-ignored; hiding only removes a session from the G2 list, the Orca session is untouched). Manage it on the glasses (long-press a session, or **⚙ Manage sessions**: move up/down, hide, restore) or in the phone settings (order list, hidden list with restore).

## Agents
`bridge/config.json` → `agents` lists what **New session** can start: `claude`, `codex`, `antigravity` (command `agy`), `gemini`, `copilot`, `cursor` (command `cursor-agent`). An agent whose command is not installed is shown as unavailable. Override per machine in `bridge/config.local.json`.

## Tests
`npm test` (pairing parser, i18n key parity, Windows path/Orca/Tailscale helpers).
