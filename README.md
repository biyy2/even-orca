# Even Orca

English | [한국어](README.ko.md) | [日本語](README.ja.md)

Control [Orca](https://github.com/stablyai/orca) agent sessions from **Even Realities G2** glasses.

Originally based on 2ero20ne/orca-glass.

Even Orca is **self-hosted, Windows + Tailscale only** by design. For security it intentionally **disables** cloudflared / Cloudflare Quick Tunnels, ntfy.sh, any other public tunnel and any non-Tailscale LAN connection. The bridge listens only on loopback and your Tailscale IP, and the app only accepts Tailscale addresses. The phone and the PC must be on the same tailnet. macOS/Linux may still run the bridge, but they are not what this project is tested on.

Even Orca is for local / self-hosted personal use only and is **not published on the Even Hub Store**. The recommended way to run it on G2 for daily use is **Even Hub Private Testing**: upload your self-built `app/even-orca.ehpk` to your own Even Hub Developer Portal Private Testing and install it on your own Even account. For quick local testing, use **Even Hub Prototype Mode**: the phone loads the app straight from your PC over Tailscale, and a QR code pairs it automatically.

## Features

- **Orca chat + terminal sessions** — lists terminal agents *and* Orca chat sessions together, shows which are waiting for you (●) and the latest answer (tool output and thinking are filtered out). Divider lines are stripped, and Antigravity thought / tool / status lines are removed.
- **Reply by voice in one click** — click a thread to start recording, click again to stop, check the transcript on the glasses and send it. The thread stays on screen while you talk. Transcription runs on your own PC with whisper.cpp. If **Confirm before sending** is on in the phone page, the transcript waits for one more click. Quick replies are only a fallback, used when PC voice (whisper) is not available.
- **Whisper auto language detection** — `auto` by default, so you can speak any language Whisper supports. This needs a **multilingual** model (not `*.en`). Pin a language with `WHISPER_LANG` or the `stt` map in `bridge/config.json`.
- **Hide, delete and ordering** — on the phone page, every session has up / down and **Hide**; terminal sessions also have **Delete** (confirmed first, closes the terminal). Hidden sessions can be restored one by one or all at once. On the glasses, long-press a session to move it up / down, hide it, or close a terminal. "Hide" only removes the session from the G2 list; the Orca session is kept.
- **New session** — pick a workspace, an agent, a model, then speak an optional first prompt (you can also start without one). A single click never leaves the voice step; double-click goes back. Agents that Orca can launch are started with `orca agent launch`, so they follow Orca's Chat | CLI setting; other agents open a visible terminal. The supported agents are `claude`, `codex`, `antigravity` (`agy`), `gemini`, `copilot` and `cursor` (`cursor-agent`); edit the list in `bridge/config.json` / `bridge/config.local.json`. The bridge **auto-detects which of these CLIs are installed on your PC** and only offers those. **Models are discovered live on your PC, never hard-coded**, and cached for 5 minutes.
- **Default workspace** — choose a default workspace on the phone page and **+ New session** on the glasses skips the workspace picker. Choose **Ask on G2** to see the picker again.
- **Workspaces from the phone** — **New worktree** creates a git worktree in a git project that Orca already knows (`orca worktree create`). **Add existing folder** registers a folder that already exists on the PC, by its absolute path (`orca repo add`); it does not clone a remote URL. The *Git repository* / *Plain folder* choice only tells Orca what kind of folder it is.
- **QR auto-pairing** — `npm run qr` (on Windows, double-click `scripts\windows\qr.bat`) starts the bridge if needed and prints a QR code. Scan it in the Even app with Prototype Mode and Even Orca saves the bridge URL and token by itself. Manual pairing with `npm run pair` still works.
- **Quiet on Windows** — child processes (Orca, Tailscale, whisper, the background daemon) start hidden, so no console windows flash.
- **Automatic UI language** — the phone page and the G2 menus follow your phone's OS language: English, 한국어, 日本語, 简体中文, Español, Français or Deutsch (anything else falls back to English). There is no language picker.

```
G2 ⇄ Even app (Even Orca) ⇄ Tailscale (tailnet only) ⇄ bridge on your PC ⇄ orca CLI
                     http://100.x.y.z:8787  and/or  https://<pc>.<tailnet>.ts.net  (tailscale serve)
```

## Recent changes

- **Private Testing documented as the daily-use install** — upload your self-built `app/even-orca.ehpk` to your own Even Hub Private Testing so the app stays in your Even app list. Prototype Mode (`npm run qr`) remains the quick local-testing option.
- **New session flow** — workspace → agent → model → optional voice first prompt. The preset start prompts were removed. Single click no longer leaves the flow, double-click goes back, and a short guard ignores stale clicks.
- **Sessions launch like Orca** — `orca agent launch` follows Orca's Chat | CLI setting; agents Orca cannot launch fall back to a terminal.
- **Voice from the thread** — one click on a thread starts inline voice. The quick-reply menu option was removed; the reply list only appears when PC voice is unavailable.
- **Phone page reorganized** — the Usage section and the G2 *Usage* and *Manage sessions* entries were removed. Hide / delete / ordering are managed from the phone page (and long-press on G2).
- **Workspace management** — default workspace selector, new worktrees and adding existing folders from the phone page.
- **QR auto-pairing** — `npm run qr` / `scripts\windows\qr.bat`.
- **Cleaner G2 text and hidden processes** — divider lines and Antigravity thought / tool / status lines are stripped from the session view; Windows child processes start hidden.

## Setup (self-hosted — Private Testing recommended)

`app/app.json` ships with an **empty network allow-list**, because the address of your PC cannot be known in advance (and must not be committed). The Even Hub app can only reach hosts listed in its package, so **you build your own package** from your clone, with your own Tailscale addresses filled in at build time.

1. Install Tailscale on the PC and the phone (same tailnet). Install Orca on the PC. Node.js 20+.
2. Clone this repository, then `npm install --prefix app` and `npm run doctor`.
3. Build the app bundle: `npm run build:app` (runs `tsc`, `vite build`, writes the allow-list into the git-ignored `app/app.personal.json`, then `evenhub pack` → `app/even-orca.ehpk`).
4. Start the bridge: `npm start` (foreground) or `npm run bg:start` (hidden background process).
5. **Daily use: Even Hub Private Testing (recommended).** Upload the `.ehpk` from step 3 and install it on your own account:
   - Sign in at https://hub.evenrealities.com, open your project, and go to the **Builds** tab. Upload `app/even-orca.ehpk`; it appears under **Private builds**.
   - On the phone, open the Even app → **Even Hub** tab (Developer Mode) → **Me → Apps → Private builds**, and tap **Install**.
   - Start the bridge (`npm run bg:start`) and pair once: paste the pairing code from `npm run pair` (`eho2.…`) into Even Orca's pairing screen.
   - Why this suits daily use: the app stays installed on your own Even account and in your app list. It does not close like a temporary Prototype Mode session when you switch to another screen in the Even app, and you do not need to re-scan a QR code each time. Even's docs say private builds survive backgrounding only partially, so after a long phone lock you may need to relaunch the app from the phone's app list (no QR needed).
   - A private build is tied to your own account, so each user builds and uploads their own `.ehpk`. After you change the app code, run `npm run build:app` again and upload the new `.ehpk` (bump `version` in `app/app.json` if useful). If the portal rejects the upload with "package_id taken", set a unique reverse-DNS package id you control via the `EHO_PACKAGE_ID` environment variable (e.g. `com.<your-domain>.evenorca`) or `package_id` in `app/app.json`, then rebuild. Do not hand-edit `app/app.personal.json`; it is regenerated on every build.

   **Quick local testing: Prototype Mode.** Run `npm run qr` (Windows: double-click `scripts\windows\qr.bat`). It starts the bridge if needed and prints a QR code that points to your PC's Tailscale bridge URL. On the phone, enable **Prototype Mode** in the Even app / Even Hub and scan the QR code. Even Orca opens straight from your local PC over Tailscale, and the bridge URL and token are saved automatically. Prototype Mode is a temporary session: it closes when you leave the screen or lock the phone, so you scan the QR code again.

   *Manual alternative:* in `app/`, `npx evenhub qr -u http://<your-tailscale-ip>:8787/` (or `https://<pc>.<tailnet>.ts.net:8443/` with `tailscale serve`). Do not pass `-e` if you want the QR code printed directly in the terminal (`-e` opens it in an external program). This QR does not pair automatically: paste the pairing code from `npm run pair` in the app.

   Windows details (including Private Testing): [docs/WINDOWS.md](docs/WINDOWS.md).

   *Desktop launcher (recommended after the first run):* the first time `npm run qr` runs (or `scripts\windows\qr.bat` is double-clicked), it automatically creates a double-clickable launcher on your Desktop: `EvenOrca-QR.bat` on Windows, `EvenOrca-QR.command` on macOS. An existing file with that name is never overwritten. From then on, double-click the Desktop launcher to start the bridge if needed and show the pairing QR, so you do not need to run `npm start` or `npm run pair` by hand (both remain available as alternatives). The launcher contains the absolute path of this project folder, so if you move the project, delete the launcher and run `npm run qr` once to recreate it. On Windows the Desktop may be redirected to OneDrive; the real Desktop folder is detected automatically.
6. `npm run pair` prints the Tailscale URL(s), the token and a pairing code (`eho2.…`). Paste the code into Even Orca on the phone — or enter the URL and token by hand.

The token is generated at first run into `bridge/.token` (git-ignored). Machine-specific Tailscale addresses are detected at run time and never committed.

Just want to look? Tap **Try the demo** in the app — no bridge needed.

Windows details, Task Scheduler autostart, `tailscale serve` for HTTPS, and voice setup: [docs/WINDOWS.md](docs/WINDOWS.md).

## What leaves your PC

| Where | What |
| --- | --- |
| Your tailnet only (Tailscale) | Bridge traffic between the phone and your PC. The bridge listens on the Tailscale IP + loopback (never `0.0.0.0`), rejects peers outside `100.64.0.0/10`, and every API call requires your token. |
| Nowhere | Voice. Audio is transcribed locally by whisper.cpp (optional). |

The app only accepts Tailscale addresses (`100.64.0.0/10` or `*.ts.net`) as bridge URLs. Only text you confirm on the glasses (or pick from the fallback quick replies) is ever typed into your agents.

## Requirements

Windows 10/11 (macOS / Linux for the bridge only, untested); Node.js 20+; Orca (running); Tailscale. Voice is optional: `whisper-cli` (whisper.cpp) + a multilingual model (`npm run get-model` fetches large-v3-turbo-q5_0, ~550 MB). Without them everything except voice replies works.

## Open source

Even Orca is open source under the **MIT License**. If you want different behavior or extra features, feel free to fork the repository and customize it for your own workflow.

## License

MIT — see [LICENSE](LICENSE).
