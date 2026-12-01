# OpenCard — OpenCode client for CardputerZero

A thin, keyboard-driven terminal client that runs on the M5Stack **CardputerZero**
and drives an OpenCode server either **locally** (on the device) or **remotely**
(on a workstation or cloud host). The client speaks the OpenCode HTTP API; it does
not reimplement the agent.

## 1. Target hardware (facts that shape every decision)

| Item | Value | Consequence |
|------|-------|-------------|
| SoC | Raspberry Pi CM0 — RP3A0, 4× Cortex-A53 @ 1 GHz | Slow; keep client work O(1) per keystroke |
| RAM | **512 MB** LPDDR2 | Remote-first. On-device server is a stretch goal, not default |
| Display | 1.9" **320×170** IPS (≈40 cols × 13 rows at 7×9 font) | Single-column, line-oriented UI only |
| Keyboard | 46-key compact QWERTY, no dedicated arrows | Fn/modifier chords for scroll/approve |
| Network | Wi-Fi 4 (2.4 GHz), BT 4.2 LE, optional Ethernet | Stream deltas; don't poll fat payloads |
| OS | Debian / RPi OS (aarch64), `apt` available, real terminal | Install Bun + OpenCode; no cross-compile needed |

## 2. Architecture

```
┌───────────── CardputerZero ─────────────┐        ┌───────────── remote ─────────────┐
│  opencard  (this repo, ~thin)           │  HTTP  │  opencode serve / background     │
│  Bun + TS, reuses @opencode/client      │◄──────►│  service (owns sessions, tools,  │
│  terminal UI tuned for 320×170          │  event │  permissions, model calls)       │
└─────────────────────────────────────────┘ stream └───────────────────────────────────┘
```

- **The client is dumb.** All agent logic, tool execution, and model calls live in
  the OpenCode server. We never duplicate them.
- **Remote-first.** The server runs where the CPU/RAM is. The CardputerZero is a
  pocket terminal. Local mode (server on-device) is an explicit later milestone
  that may not fit 512 MB comfortably.
- **One protocol, one client library.** We reuse the generated
  [`@opencode/client`](https://opencode.ai/docs/build/client) (browser-compatible
  `fetch`, typed endpoints, async-iterable event stream). No hand-written HTTP or
  SSE/WebSocket framing.

## 3. Tech stack

- **Runtime:** Bun (linux-arm64). Standalone `bun build --compile` yields a single
  aarch64 binary — no runtime to install on the device.
- **Language:** TypeScript, reusing `@opencode/client` for API + event stream +
  types.
- **OpenCode v2 required.** The API surface below (`/api/*`, `session.text.delta`,
  `server.connected`, `/api/pair`, `/auth/connect`, forms) and `@opencode/client`
  2.x target OpenCode **v2**; `@opencode-ai/sdk` 1.x is the separate v1 track —
  don't mix. Pin versions in M0.
- **UI:** small hand-rolled terminal renderer (ANSI) sized to the screen. No Ink /
  React / blessed — too heavy for 512 MB and unnecessary for one column.
- **No other dependencies** for v1 (besides `@opencode/client`).

Why not Go/Rust single binary: they force reimplementing the API surface and event
framing that `@opencode/client` already provides. Why not a native LVGL/`czdev`
GUI app: nicer pixels but far more work, and it can't reuse the TS client.
`shortcut: terminal UI only in v1; a czdev LVGL frontend is a possible v2, upgrade when the 46-key terminal ergonomics become the limiting factor`.

## 4. Connection modes

| Mode | How | Auth |
|------|-----|------|
| **Local** | `opencode serve --port 4096` (or background service) on-device; client → `http://127.0.0.1:4096` | Basic `opencode` + `OPENCODE_PASSWORD`, or service token |
| **Remote — SSH tunnel** | `ssh -N -L 4096:127.0.0.1:<remote-port> user@host`, client → `127.0.0.1:4096` (remote port from `opencode service status`; `opencode serve --port 4096`) | server password/token |
| **Remote — Tailscale/WireGuard** | client → `http://<tailscale-ip>:<port>` | server password/token |
| **Remote — reverse proxy** | Caddy/nginx with HTTPS + CORS, client → `https://opencode.example.com` | `Authorization` header / token |
| **Remote — OpenTunnel** | `opencode pair --remote` prints a public tunnel URL | pairing code flow |

**Auth.** Set `Authorization` (`@opencode/client` `headers`): `Bearer <token>`, or
Basic `opencode` + `OPENCODE_PASSWORD` for `opencode serve` / the managed service
(`opencode service set password`; local service uses `Service.headers`). v2
default port is **49374** on mac/linux; pin `--port 4096` or read
`opencode service status`. Store only token **references** in a profile file
(0600 perms), never secrets in the repo.

**Pairing.** `POST /api/pair` → single-use code, `GET /auth/connect/{code}` →
redeem (link expires in 5 min). CLI `opencode pair` / `opencode pair --remote`
(OpenTunnel `opentunnel.xyz`; first use asks before exposing, `--yes` when
non-interactive; needs the shared service; `OPENCODE_PASSWORD` guards access;
docs `opencode.ai/docs/cli/web`).

Profiles live in `profiles.json` (name → { baseUrl, headers/tokenRef, kind }).
The client lists profiles at startup; `local` is pre-wired to `127.0.0.1:4096`.

## 5. UI for 320×170 + 46 keys

- **One column:** session list view → chat view (streaming text + tool status line).
- **Chat view:** last N messages, auto-scroll to the bottom while streaming, a
  status/footer line (model, "running"/"idle", token count).
- **Input:** single line at the bottom; Enter sends; Fn+Enter = newline.
- **Keys:** Fn chords for scroll up/down, approve (y) / reject (n) a permission,
  interrupt (Esc), switch session, back to session list. Keys arrive on **stdin
  as ANSI sequences** in a terminal (not evdev); Fn chords → escape sequences,
  tune on hardware; keep the map in one file (`keymap.ts`).
- **Permission/forms:** inline prompts reuse the same footer line with y/n/select.
- No mouse. No split panes. No syntax highlighting of diffs in v1 (defer to a pager).

## 6. API surface the client uses

- `GET /api/session`, `POST /api/session` (create with `location.directory`)
- `POST /api/session/{sessionID}/prompt` — send a message
- `GET /api/event` — subscribe to the live event stream (filter to session/agent/
  permission/form/usage types). Streamed text arrives via `session.text.delta`.
- `GET /api/session/{sessionID}/message` — full history, used to **resync after reconnect**
- `POST /api/session/{sessionID}/permission/{requestID}/reply` — approve/deny
- `POST /api/session/{sessionID}/form/{formID}/reply` — answer a form
- `GET /api/session/{sessionID}/permission`, `GET /api/permission/request`,
  `GET /api/form`, `GET /api/session/{sessionID}/form` — re-list pending
  permission/form on resync
- `POST /api/session/{sessionID}/interrupt` — stop a run
- `GET /api/model`, `GET /api/agent` — pickers
- `GET /api/info` — health/version at connect

Full reference: <https://opencode.ai/docs/openapi.json> (source of truth).

**Reconnect contract (critical):** the event stream is live-only — no replay, no
auto-reconnect. On drop: **subscribe first** to `GET /api/event`, then re-fetch
`GET /api/session/{sessionID}/message` to repaint, and treat `server.connected` as the
resync marker. Because `permission.asked` / `form.created` emitted while
disconnected are not replayed, also re-list pending permissions/forms (`GET
/api/session/{sessionID}/permission`, `GET /api/permission/request`, `GET /api/form`,
`GET /api/session/{sessionID}/form`). Apply the snapshot, then live events; **dedupe by
message id**; buffer before slow work (`@opencode/client` waits for subscribers
to accept each event). This is the one non-trivial logic path; it gets its own
test.

## 7. Milestones

**M0 — Prove the pipe (no new code).** Install Debian/RPi OS on the device,
install **OpenCode v2** + matching `@opencode/client`, run `opencode mini` in the
stock terminal, connect to a remote
server over an SSH tunnel. *Accept:* send a prompt, see a streamed reply on the
display.

**M1 — The client (core loop).** `opencard` connects to a remote server, lists/
creates sessions, sends a prompt, streams `session.text.delta` into the chat view,
scrolls, interrupts. *Accept:* full remote chat loop on-device.

**M2 — Auth, reconnect, permissions.** Profiles for SSH/Tailscale/reverse-proxy/
OpenTunnel; token + pairing-code flow; reconnect/resync; approve/deny permissions;
answer forms. *Accept:* approve a tool call, and kill/restart the tunnel mid-run
without losing the conversation view.

**M3 — Local mode.** Run `opencode serve` on-device with a remote provider model;
add zram swap and a single-session cap. *Accept:* a prompt is answered end-to-end
on the device. *May be memory-constrained; if it OOMs, document the limit and ship
remote-only.*

**M4 — Packaging.** `bun build --compile` → single aarch64 binary; systemd unit
(autostart + auto-reconnect to a default profile); `deploy/install.sh`.
*Accept:* flash → install → auto-connect with no manual steps.

Each milestone is shippable on its own; M1 alone already delivers the core ask.

## 8. Risks & constraints

- **512 MB** is the ceiling. Local mode is the only part at risk; remote mode is
  a thin client and fits easily. Never add a dependency without a memory reason.
- **Live-only event stream:** reconnect/resync (M2) is mandatory, not optional.
- **Wi-Fi 4 / 2.4 GHz:** keep payloads small; rely on deltas, never full history
  polling while idle.
- **46-key layout:** chords may be awkward; keep the keymap centralized and tunable.
- **Exact cell geometry** (cols×rows) must be confirmed on hardware before M1 UI
  work; plan assumes ≈40×13 but the renderer must adapt to the detected size.
- **Bun/OpenCode arm64** availability on this SoC — verify in M0.

## 9. Out of scope for v1 (explicitly skipped)

- Native LVGL/`czdev` GUI app (terminal UI is enough; revisit as v2).
- On-device inference (impossible at 512 MB — always a remote provider or server).
- Voice, image/video generation, browser tunnel, persistent PTY terminals.
- Full diff viewer / syntax highlighting; delegate to an external pager if needed.
- Desktop or web UI.

## 10. Repo layout (bootstrap in M1)

```
opencard/
  package.json, tsconfig.json
  src/
    main.ts        # entry: parse args, select profile, start UI
    client.ts      # OpenCode client factory + auth + reconnect/resync
    profiles.ts    # load/save profiles.json (token refs, never secrets in-repo)
    keymap.ts      # 46-key → action map (single place to tune)
    ui/            # renderer.ts, views/{chat,sessions,permission,form}.ts
  profiles.example.json
  deploy/          # opencard.service, install.sh
```
