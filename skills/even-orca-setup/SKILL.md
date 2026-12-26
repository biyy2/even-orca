---
name: even-orca-setup
description: Set up Even Orca on this PC (Windows + Tailscale; the bridge also runs on macOS/Linux) so Even Realities G2 glasses can list, read, reply to and start Orca agent sessions over Tailscale. Use when the user asks to set up, start, re-pair, or troubleshoot Even Orca, or mentions controlling Orca from G2 / Even Hub.
---

# Even Orca setup (Tailscale-only)

Two halves:

- **Glasses app** — the Even Hub package in `app/` (`npm run build:app` → `app/even-orca.ehpk`).
- **Bridge** (this repository) — a small Node server wrapping the `orca` CLI. It listens only on the Tailscale IPv4 and loopback; there is no Cloudflare tunnel and no ntfy.sh. Phone and PC must be on the same tailnet.

Do every step yourself; stop for the user only where a step says so. Details: `docs/WINDOWS.md`.

## 0. Folder
Run from a stable checkout of this repository (the token lives in `bridge/.token`). Do not run from a plugin cache.

## 1. Prerequisites
```sh
npm install --prefix app
npm run doctor
```
Fix each `NG`: Node.js 20+; Orca installed and running (do not install it for the user); Tailscale installed and logged in. `whisper-cli` and the whisper model are optional (voice only; `npm run get-model` downloads ~550 MB — ask first).

## 2. Configure (optional)
`bridge/config.json` has reply templates, agents, prompts and the `stt` language map. Machine-specific overrides go in `bridge/config.local.json` (not committed).

## 3. Start
```sh
npm run bg:start     # hidden background process; or `npm start` in the foreground
npm run bg:status
```

## 4. Pair
```sh
npm run pair
```
Prints the Tailscale URL(s), the token and a pairing code (`eho2.…`). The user pastes the code into Even Orca on the phone (or enters URL + token). Treat the token and code as secrets: do not paste them anywhere persistent.
If HTTPS is needed, `npm run pair` prints the `tailscale serve` command for the user to run; never run or reset `tailscale serve` yourself.

## 5. Autostart (ask first)
See `docs/WINDOWS.md` §4 (Task Scheduler at logon). Ask before registering anything.

## Troubleshooting
- App says it cannot reach the PC: Tailscale connected on both devices? `npm run bg:status`; check `run/bridge.log`.
- `403 forbidden (tailnet only)`: the request did not come from Tailscale/loopback.
- `401`: wrong token — re-run `npm run pair`.
- Voice item missing: whisper-cli/model not installed (expected, optional).
- Replies "選択肢が出ていません": numeric replies are only sent while the agent shows a `❯ 1.` style menu.
- A new session does not receive its first prompt: the agent shows a trust dialog in that folder; answer it once on the PC.
- Revoke access: delete `bridge/.token`, restart, pair again.
