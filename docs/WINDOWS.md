# Even Orca on Windows (Tailscale-only)

Even Orca is self-hosted and Windows + Tailscale only. cloudflared, public tunnels, ntfy.sh and non-Tailscale LAN connections are intentionally disabled. It is for local / self-hosted personal use only and is not published on the Even Hub Store; the recommended daily-use way to run it on G2 is **Even Hub Private Testing** (section 6), with Prototype Mode for quick local testing. Because `app/app.json` ships with an empty network allow-list, you must build the app yourself first.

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
| Pairing QR (auto-pairs the Even app) | `npm run qr`, or double-click `scripts\windows\qr.bat` (starts the bridge if needed, then prints a terminal QR) |
| Pairing info (manual) | `npm run pair` (add `-- --copy` to copy the code, `-- --json` for JSON) |

The bridge listens on `127.0.0.1:8787` and the Tailscale IPv4 (`tailscale ip -4`), nothing else. Requests from outside `100.64.0.0/10` / loopback get 403; `/api/*` needs `Authorization: Bearer <token>`.
Token: `bridge/.token`, created on first run (git-ignored, ACL restricted with `icacls`). Rotate by deleting it and restarting. `EHO_TOKEN` overrides.

Other env vars: `PORT`, `HOST` (comma list, explicit override), `EHO_TAILSCALE_IP`, `EHO_DNS_NAME`, `EHO_HTTPS_URL`, `ORCA_BIN`, `TAILSCALE_BIN`, `WHISPER_BIN`, `WHISPER_MODEL`, `WHISPER_LANG`.

Child processes (Orca, Tailscale, whisper, the daemon and the QR helper) are started hidden, so no console windows flash on Windows.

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
Without `whisper-cli` the bridge runs normally. Voice is then unavailable: a thread shows the quick-reply list instead of inline voice, and `/api/transcribe` answers 503 with a clear message.
Lookup order — binary: `WHISPER_BIN` > `bridge/config.local.json` `whisper.bin` > `tools/whisper/bin/whisper-cli.exe` > PATH. Model: `WHISPER_MODEL` > `whisper.model` > `tools/whisper/models/ggml-small-q5_1.bin` (or small / large-v3-turbo-q5_0 / base) > `~/.cache/even-orca`.
`tools/whisper/` and `bridge/config.local.json` are gitignored. Install: unzip `whisper-bin-x64.zip` from the ggml-org/whisper.cpp releases (the `Release\\whisper-cli.exe` and all DLLs) into `tools/whisper/bin/`, and put a multilingual `ggml-*.bin` (not `*.en`) in `tools/whisper/models/`; `npm run get-model` fetches large-v3-turbo-q5_0 (~550 MB) instead.
Example `bridge/config.local.json`: `{ "whisper": { "bin": "tools/whisper/bin/whisper-cli.exe", "model": "tools/whisper/models/ggml-small-q5_1.bin", "language": "auto", "threads": 8 } }`.
STT language defaults to **`auto`** (whisper detects the spoken language; needs a multilingual model, not `*.en`). To pin one language: `WHISPER_LANG` > `whisper.language` > `bridge/config.json` → `stt` (e.g. `{ "ja": "ja", "default": "auto" }` maps the app language to a fixed STT language).

The phone option **Confirm before sending** applies to both inline voice in a thread and the voice first prompt of a new session: the transcript is shown and sent only after one more click.

## Orca chat sessions
`/api/threads` lists terminal agents *and* Orca chat sessions (`orca agent list`, `kind: chat`), newest first; each item has `kind: "chat" | "terminal"`. Chat handles are `chat:<orca_session_id>`. Reading uses `orca agent read` (last few messages, tool calls dropped); replying by voice uses `orca agent send`, which queues behind a running turn. On the glasses, the divider lines (`────`) are stripped, and for Antigravity the thought, tool and status lines are removed too.

## 6. Run on G2: Private Testing (recommended) and Prototype Mode (quick testing)
`npm run build:app` → `app/even-orca.ehpk` (package id `com.biyy2.evenorca`, override with `EHO_PACKAGE_ID`; name `Even Orca`, override with `EHO_APP_NAME`). The network whitelist is generated at build time from the detected Tailscale addresses into `app/app.personal.json` (git-ignored); the token is never included. Add more origins with `EHO_EXTRA_WHITELIST=https://a.ts.net,http://100.x.y.z:8787`.

The public `app/app.json` has an empty allow-list on purpose, so this self-build step is required; there is no shared prebuilt package.

### Daily use: Even Hub Private Testing (recommended)
1. `npm run build:app` produces `app/even-orca.ehpk`. Sign in at https://hub.evenrealities.com, open your project, go to the **Builds** tab and upload `app/even-orca.ehpk`. It appears under **Private builds**.
2. On the phone, open the Even app → **Even Hub** tab (Developer Mode) → **Me → Apps → Private builds** and tap **Install**.
3. Start the bridge (`npm start` or `npm run bg:start`) and pair once: run `npm run pair` and paste the pairing code (`eho2.…`) into Even Orca's pairing screen.

Why this suits daily use: the app is installed on your own Even app account and stays in your app list. It does not close like a temporary Prototype Mode session when you switch to another screen in the Even app, and you do not need to re-scan a QR code each time you open it. Even's docs say private builds survive backgrounding only partially, so after a long phone lock you may need to relaunch the app from the phone's app list (no QR needed).

A private build is tied to your own account; each user builds and uploads their own `.ehpk`. After changing the app code, run `npm run build:app` again and upload the new `.ehpk` (bump `version` in `app/app.json` if useful). If the portal rejects the upload with "package_id taken", choose a unique reverse-DNS package id you control, using the `EHO_PACKAGE_ID` environment variable (PowerShell: `$env:EHO_PACKAGE_ID='com.<your-domain>.evenorca'`) or `package_id` in `app/app.json`, then rebuild. Do not hand-edit `app/app.personal.json`: it is regenerated on every build.

### Quick local testing: Prototype Mode
Load with **Prototype Mode** for quick local testing:
1. `npm run build:app`, then start the bridge (`npm start` or `npm run bg:start`).
2. Run `npm run qr` (on Windows you can double-click `scripts\windows\qr.bat`). It starts the bridge if it is not running and prints a QR code. The QR encodes `http://<your-tailscale-ip>:8787/#pair=…`; the URL, pairing code and token are never printed.
   - Manual alternative (no auto-pairing): `npx evenhub qr -u http://<your-tailscale-ip>:8787/` run from `app/`, or with `tailscale serve` (section 3): `npx evenhub qr -u https://<pc>.<tailnet>.ts.net:8443/`. Do not pass `-e` if you want the QR code printed directly in the terminal (`-e` opens it in an external program). With this option you paste the pairing code yourself (step 4).
3. On the phone, enable **Prototype Mode** in the Even app / Even Hub and scan the QR code. Even Orca opens straight from your local PC over Tailscale and saves the URL and token automatically, then leaves demo mode and clears the `#pair=` part from the address. Prototype Mode is a temporary session: it closes when you leave the screen or lock the phone, so scan the QR code again next time.
4. Only if you used the manual QR: open **Even Orca**, paste the code from `npm run pair`, and tap *Save and reconnect*.

**Desktop launcher (created automatically).** The first time `npm run qr` runs (or `scripts\windows\qr.bat` is double-clicked), it creates `EvenOrca-QR.bat` on the Desktop (`EvenOrca-QR.command` on macOS). If a file with that name already exists, it is left untouched and never overwritten. After that, double-click the Desktop launcher to start the bridge if it is not running and show the pairing QR; you do not need to run `npm start` or `npm run pair` by hand (both remain available). The launcher contains the absolute path of the project folder, so if you move the project, delete the launcher and run `npm run qr` once to recreate it. The Desktop folder is found through the Windows shell, so a OneDrive-redirected Desktop is detected automatically.

## 7. Sessions, workspaces and new sessions

### Hide, delete and ordering
Sessions can be managed in two places:
- **Phone webview:** every session has up / down and **Hide**. Hide only removes the session from the G2 list; the Orca session is untouched. Terminal sessions also have **Delete**, which asks for confirmation and then closes the terminal with `orca terminal close`, so the agent running in it ends too. Chat sessions cannot be deleted from the CLI, so they only get Hide. A hidden list with **Unhide all** (and per-item restore) is at the bottom of the page.
- **G2:** long-press a session row to open its action menu: move up / down, hide, and close the terminal (terminals only). Hide and close ask for confirmation first; the first row there is *Keep*, so an accidental click never closes anything.

State lives in `bridge/hidden.json` and `bridge/order.json` (both git-ignored). The Orca session itself is never changed by Hide.

### Default workspace
On the phone webview, the **Default workspace** dropdown lists **Ask on G2** plus every workspace. The choice is saved on the bridge (local storage shared with the glasses). When a default is set, **+ New session** on G2 skips the workspace picker and goes straight to the agent step. A saved default that no longer exists is shown as "Ask on G2" and the G2 picker is used.

### Creating a workspace (phone webview)
- **New worktree**: creates a new git worktree inside a git project that is already registered in Orca (`orca worktree create`, with repo setup hooks skipped). Plain-folder projects are not offered, because they have no worktrees.
- **Add existing folder**: registers a local folder that **already exists** on the PC, given as an absolute path (`orca repo add`). It does **not** clone a git URL. Choose the kind: *Git repository* or *Plain folder* only tells Orca what kind of folder it is. Adding a path that is already registered reuses the existing project.

### New sessions on G2
**+ New session** asks for, in order: workspace (skipped when a default is set), agent, model, and then a voice first prompt (optional; you can start without one). Single click never leaves the voice step: it only starts or stops recording. Double-click goes back. A short guard ignores stale or duplicate clicks right after a screen appears.
Agents that Orca can launch are started with `orca agent launch`, so they follow Orca's own **Chat | CLI** setting and show up in Orca's session list. Agents Orca cannot launch get a visible terminal running their CLI instead. Only CLIs installed on the PC are offered.

## Agents
`bridge/config.json` → `agents` lists what **New session** can start: `claude`, `codex`, `antigravity` (command `agy`), `gemini`, `copilot`, `cursor` (command `cursor-agent`). An agent whose command is not installed is shown as unavailable. Override per machine in `bridge/config.local.json`. Model lists are fetched live from this PC (`orca agent models`, or the CLI's own list command); they are cached for 5 minutes and nothing is hard-coded.

## Tests
`npm test` runs the unit tests (bridge, app, screen, new-session, pairing, workspaces, webview). They use stubbed Orca / Tailscale calls, so they need neither Orca nor Tailscale.
