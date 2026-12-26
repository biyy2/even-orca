# Even Orca

English | [한국어](README.ko.md) | [日本語](README.ja.md)

Control [Orca](https://github.com/stablyai/orca) agent sessions from **Even Realities G2** glasses.

Originally based on 2ero20ne/orca-glass.

Even Orca is **self-hosted, Windows + Tailscale only** by design. For security it intentionally **disables** cloudflared / Cloudflare Quick Tunnels, ntfy.sh, any other public tunnel and any non-Tailscale LAN connection. The bridge listens only on loopback and your Tailscale IP, and the app only accepts Tailscale addresses. The phone and the PC must be on the same tailnet. macOS/Linux may still run the bridge, but they are not what this project is tested on.

Even Orca is for local / self-hosted personal use only and is **not published on the Even Hub Store**. The primary, recommended way to run it on G2 is **Even Hub Prototype Mode**: the phone loads the app straight from your PC over Tailscale via a QR code.

## Features

- **Orca chat + terminal sessions** — lists terminal agents *and* Orca chat sessions together, shows which are waiting for you (●) and the latest answer (tool output and thinking are filtered out).
- **Reply** — one-tap templates, or **1-click inline push-to-talk voice**: click to start, click to stop, check the transcript on the glasses and send. The thread screen is not cleared while you talk. Transcription runs on your own PC with whisper.cpp.
- **Whisper auto language detection** — `auto` by default, so you can speak any language Whisper supports. This needs a **multilingual** model (not `*.en`). Pin a language with `WHISPER_LANG` or the `stt` map in `bridge/config.json`.
- **Session hide / restore and custom ordering** — on the glasses, long-press a session or open **⚙ Manage sessions** (move up/down, hide from G2, restore hidden sessions, close terminal). The phone settings page has the same order list and a hidden list with restore. "Hide" only removes the session from the G2 list; the Orca session is kept.
- **New session** — pick workspace, agent, model and a first prompt. Supported agents: `claude`, `codex`, `antigravity` (`agy`), `gemini`, `copilot`, `cursor` (`cursor-agent`); edit the list in `bridge/config.json` / `bridge/config.local.json`. The bridge **auto-detects which of these CLIs are installed on your PC** (PATH plus the usual per-user install dirs; launcher stubs such as VS Code's `copilot-shim` are ignored) and only offers those. **Models are discovered live on your PC, never hard-coded**: the bridge asks `orca agent models` (claude, codex, antigravity, …) and falls back to the CLI's own list command (`agy models`); a CLI that cannot list models, or a probe that fails or times out, offers just `default`. Results are cached for 5 minutes and refreshed in the background (on bridge start and when + New Session opens), so new models appear without a config change and G2 never waits on a slow CLI.
- **Usage display** — Even Orca does not impose any usage limit. It simply shows, on the glasses, the 5-hour / weekly remaining subscription rate limits that Orca (`orca account list`) reports for providers that expose them (such as Claude Code or Codex).
- **Automatic UI language** — the phone page and the G2 menus follow your phone's OS language: English, 한국어, 日本語, 简体中文, Español, Français or Deutsch (anything else falls back to English). There is no language picker; reply templates and prompts switch with the language.

```
G2 ⇄ Even app (Even Orca) ⇄ Tailscale (tailnet only) ⇄ bridge on your PC ⇄ orca CLI
                     http://100.x.y.z:8787  and/or  https://<pc>.<tailnet>.ts.net  (tailscale serve)
```

## Setup (self-hosted — Even Hub Prototype Mode)

`app/app.json` ships with an **empty network allow-list**, because the address of your PC cannot be known in advance (and must not be committed). The Even Hub app can only reach hosts listed in its package, so **you build your own package** from your clone, with your own Tailscale addresses filled in at build time.

1. Install Tailscale on the PC and the phone (same tailnet). Install Orca on the PC. Node.js 20+.
2. Clone this repository, then `npm install --prefix app` and `npm run doctor`.
3. Build the app bundle: `npm run build:app` (runs `tsc`, `vite build`, writes the allow-list into the git-ignored `app/app.personal.json`, then `evenhub pack` → `app/even-orca.ehpk`).
4. Start the bridge: `npm start` (foreground) or `npm run bg:start` (hidden background process).
5. **Launch in Prototype Mode (primary).** In `app/`, generate a QR code that points to your PC's Tailscale bridge URL:

   ```
   npx evenhub qr -u http://<your-tailscale-ip>:8787/
   ```

   or, if you use `tailscale serve`:

   ```
   npx evenhub qr -u https://<pc>.<tailnet>.ts.net:8443/
   ```

   Do not pass `-e` if you want the QR code printed directly in the terminal (`-e` opens it in an external program). On the phone, enable **Prototype Mode** in the Even app / Even Hub and scan the QR code. Even Orca launches directly from your local PC over Tailscale.

   *Optional alternative:* sideload the self-built `app/even-orca.ehpk` via the Even Hub developer flow. Prototype Mode is the primary local workflow. Details: [docs/WINDOWS.md](docs/WINDOWS.md).
6. `npm run pair` prints the Tailscale URL(s), the token and a pairing code (`eho2.…`). Paste the code into Even Orca on the phone — or enter the URL and token by hand.

The token is generated at first run into `bridge/.token` (git-ignored). Machine-specific Tailscale addresses are detected at run time and never committed.

Just want to look? Tap **Try the demo** in the app — no bridge needed.

Windows details, Task Scheduler autostart, `tailscale serve` for HTTPS, and voice setup: [docs/WINDOWS.md](docs/WINDOWS.md).

## What leaves your PC

| Where | What |
| --- | --- |
| Your tailnet only (Tailscale) | Bridge traffic between the phone and your PC. The bridge listens on the Tailscale IP + loopback (never `0.0.0.0`), rejects peers outside `100.64.0.0/10`, and every API call requires your token. |
| Nowhere | Voice. Audio is transcribed locally by whisper.cpp (optional). |

The app only accepts Tailscale addresses (`100.64.0.0/10` or `*.ts.net`) as bridge URLs. Only fixed templates and text you confirm on the glasses are ever typed into your agents.

## Requirements

Windows 10/11 (macOS / Linux for the bridge only, untested); Node.js 20+; Orca (running); Tailscale. Voice is optional: `whisper-cli` (whisper.cpp) + a multilingual model (`npm run get-model` fetches large-v3-turbo-q5_0, ~550 MB). Without them everything except voice replies works.

## License

MIT — see [LICENSE](LICENSE).
