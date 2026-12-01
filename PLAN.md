# OpenCard — OpenCode client for CardputerZero

A thin, keyboard-driven native pixel GUI (and fallback terminal UI) client that
runs on the M5Stack **CardputerZero** and drives an OpenCode server either
**locally** (on the device) or **remotely** (on a workstation or cloud host). The
client speaks the OpenCode HTTP API; it does not reimplement the agent.

## 1. Target hardware (facts that shape every decision)

| Item | Value | Consequence |
|------|-------|-------------|
| SoC | Raspberry Pi CM0 — RP3A0, 4× Cortex-A53 @ 1 GHz | Slow; keep client work O(1) per keystroke and dirty-frame blit |
| RAM | **512 MB** LPDDR2 | Remote-first. On-device server is a stretch goal, not default |
| Display | 1.9" **320×170** IPS (native framebuffer `/dev/fb0` or `/dev/fb1`; ≈40 cols × 13 rows in `--display tui` fallback) | Single-column, line-oriented pixel GUI (`src/gui/`) with 5×7 bitmap font |
| Keyboard | 46-key compact QWERTY, no dedicated arrows | Fn/modifier chords for scroll/approve/switch-server |
| Network | Wi-Fi 4 (2.4 GHz), BT 4.2 LE, optional Ethernet | Stream deltas; don't poll fat payloads |
| OS | Debian / RPi OS (aarch64), `apt` available | Install Bun + OpenCode; `bun build --compile` single binary |

## 2. Architecture

```
┌───────────── CardputerZero ─────────────┐        ┌───────────── remote ─────────────┐
│  opencard  (this repo, ~thin)           │  HTTP  │  opencode serve / background     │
│  Bun + TS, reuses @opencode/client      │◄──────►│  service (owns sessions, tools,  │
│  320×170 pixel GUI (fbdev/SDL2) + TUI   │  event │  permissions, model calls)       │
└─────────────────────────────────────────┘ stream └───────────────────────────────────┘
```

- **The client is dumb.** All agent logic, tool execution, and model calls live in
  the OpenCode server. We never duplicate them.
- **Remote-first.** The server runs where the CPU/RAM is. The CardputerZero is a
  pocket client. Local mode (server on-device) is an explicit later milestone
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
- **UI:**
  - **Primary (`src/gui/`):** Zero-dependency 320×170 pixel GUI with an embedded
    5×7 bitmap font (6×8 cell) and `Uint32Array` RGBA8888 canvas. On CardputerZero
    it renders directly to the Linux framebuffer (`/dev/fb0` / `/dev/fb1`,
    16bpp RGB565 or 32bpp BGRA8888) via pure `node:fs`. On desktop/dev hosts
    with `DISPLAY` or `WAYLAND_DISPLAY`, it optionally opens a scaled native
    desktop window via `libSDL2-2.0.so.0` loaded lazily with `bun:ffi`.
  - **Fallback (`src/ui/`, `--display tui`):** Hand-rolled 40×13 ANSI terminal
    renderer retained as an explicit fallback for SSH/serial consoles or headless
    terminals without a framebuffer.
  - No Ink / React / blessed / Electron / LVGL C bindings — too heavy for 512 MB
    and unnecessary for a single-column 320×170 UI.
- **No extra npm dependencies** besides `@opencode/client`.

Why not Go/Rust single binary: they force reimplementing the API surface and event
framing that `@opencode/client` already provides. Rendering pixels directly from
TypeScript to `/dev/fb0`/`/dev/fb1` (and optionally `libSDL2` via `bun:ffi`)
delivers a crisp native 320×170 GUI while still reusing `@opencode/client` and
compiling to a single binary within the 512 MB RAM ceiling.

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
`opencode service status`. Store only token **references** in `profiles.json`
(`0600` perms), never literal secrets in `profiles.json` or the repo.

**Pairing.** `POST /api/pair` → single-use code, `GET /auth/connect/{code}` →
redeem (link expires in 5 min). CLI `opencode pair` / `opencode pair --remote`
(OpenTunnel `opentunnel.xyz`; first use asks before exposing, `--yes` when
non-interactive; needs the shared service; `OPENCODE_PASSWORD` guards access;
docs `opencode.ai/docs/cli/web`).

**Profiles & integrated in-app login (`connect` screen).** Profiles live in
`profiles.json` (name → `{ baseUrl, tokenRef, kind, description, sshTunnel }`),
with `local` pre-wired to `127.0.0.1:4096`. On startup (when no `--profile` /
`OPENCARD_PROFILE` auto-connects, or on first boot) and anytime via the
`switch_server` action (`Alt+g` / `Ctrl+G` / `[Server]`), the app opens the
`connect` screen where users can:
- Choose, add, edit, or delete profiles (`local`, `ssh-tunnel`, `tailscale`,
  `reverse-proxy`, `opentunnel`).
- Enter the server URL and choose an auth method (`Password` / `Bearer` /
  `Pairing Code` / `None`).
- Test (`/api/info`) or connect directly.
- Persist entered passwords/bearer tokens or redeemed pairing tokens into atomic
  `0600` token files (`tokens/<profile>.token` inside a `0700` `tokens/` directory
  next to `profiles.json`), referenced via `tokenRef.file` in `profiles.json`.
  `profiles.json` remains 100% free of literal secrets.

## 5. UI for 320×170 + 46 keys

- **Display selection (`--display` / `OPENCARD_DISPLAY`):**
  - `auto` (default): use native SDL2 window if running under Bun with
    `DISPLAY`/`WAYLAND_DISPLAY` and `libSDL2-2.0.so.0`, else Linux framebuffer
    (`/dev/fb0` / `/dev/fb1` or `OPENCARD_FBDEV`), else fall back to TUI.
  - `fb`: Linux framebuffer (`src/gui/backend.ts` `createFbdevBackend`).
  - `sdl`: native SDL2 desktop window (`createSdl2Backend` via `bun:ffi`).
  - `tui`: 40×13 ANSI terminal renderer (`src/ui/`).
- **One column, four primary surfaces:**
  - **`connect` view:** integrated server login & profile editor (profile
    selector `< name | + New >`, mode selector, URL input box, auth method
    selector, masked credential / pairing code input + token status pill,
    `[Connect & Save]` / `[Test]` / `[Del]`, status/error banner).
  - **`sessions` view:** header (`profile` + status dot + `[Server]` + `[+ New]`)
    and scrollable session cards.
  - **`chat` view:** top bar (model pill, status dot, running/idle/reconnecting
    badge, token count), scrollable message cards (user / assistant / reasoning /
    tool), active tool strip, bottom bordered input box with cursor & newline
    indicator; Enter sends, Fn+Enter inserts newline.
  - **Overlays:** centered modal dialogs on 320×170 for Model/Agent picker,
    `PermissionRequest` (`Allow Once`, `Allow Always`, `Reject`), and `FormInfo`
    fields (inline footer prompts in `--display tui` fallback).
- **Keys:** Centralized in `src/keymap.ts` across `connect`, `sessions`, `chat`,
  `permission`, `form`, and `picker` contexts (`switch_server`, direct digit/text
  typing in `connect`, Fn chords for scroll, interrupt, and approve/reject).
- No mouse dependency. No split panes. No syntax highlighting of diffs in v1
  (defer to a pager).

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

**M1 — The client (core loop & native 320×170 pixel GUI).** `opencard` connects
to a remote server, renders the 320×170 pixel GUI directly to Linux framebuffer
(`/dev/fb0` / `/dev/fb1`, with optional desktop SDL2 via `bun:ffi` and
`--display tui` fallback), lists/creates sessions, sends a prompt, streams
`session.text.delta` into the chat view, scrolls, interrupts. *Accept:* full
remote chat loop on-device.

**M2 — Auth, in-app login, reconnect, permissions.** Integrated `connect` screen
(choose/add/edit/delete profiles for Local/SSH/Tailscale/reverse-proxy/OpenTunnel,
test connection, persist credentials & redeemed pairing tokens into `0600`
`tokens/<profile>.token` files referenced by `profiles.json`); reconnect/resync;
approve/deny permissions; answer forms. *Accept:* configure and connect to a
remote server from the GUI login screen, approve a tool call, and kill/restart
the tunnel mid-run without losing the conversation view.

**M3 — Local mode.** Run `opencode serve` on-device with a remote provider model;
add zram swap and a single-session cap. *Accept:* a prompt is answered end-to-end
on the device. *May be memory-constrained; if it OOMs, document the limit and ship
remote-only.*

**M4 — Packaging.** `bun build --compile` → single aarch64 binary; systemd unit
(autostart on `/dev/tty1` with `--display auto`, landing in the GUI login/profile
screen on first boot or auto-connecting when `OPENCARD_PROFILE` is configured);
`deploy/install.sh` (creating `tokens/` `0700`, `profiles.json` `0600`,
`opencard.env` `0600`). *Accept:* flash → install → boot straight into the GUI
login or configured profile with no manual steps.

Each milestone is shippable on its own; M1 alone already delivers the core ask.

## 8. Risks & constraints

- **512 MB** is the ceiling. Local mode is the only part at risk; remote mode is
  a thin client and fits easily. Never add a dependency without a memory reason.
- **Live-only event stream:** reconnect/resync (M2) is mandatory, not optional.
- **Wi-Fi 4 / 2.4 GHz:** keep payloads small; rely on deltas, never full history
  polling while idle.
- **46-key layout:** chords may be awkward; keep the keymap centralized and tunable.
- **Display geometry & fallback:** native GUI targets 320×170 (`src/gui/`),
  centering/scaling cleanly on larger framebuffers (`fbdev`) or desktop SDL2
  (`2x`/`3x`); `--display tui` adapts to detected terminal cols×rows (≈40×13).
- **Optional SDL2:** `libSDL2-2.0.so.0` via `bun:ffi` is strictly optional for
  desktop/dev windows and is never required on headless/fbdev CardputerZero.
- **Bun/OpenCode arm64** availability on this SoC — verify in M0.

## 9. Out of scope for v1 (explicitly skipped)

- Heavy C/C++ GUI toolkits (LVGL/`czdev`, GTK, Qt) or Electron/web UI (replaced
  by the zero-dependency 320×170 TypeScript pixel GUI in `src/gui/`).
- On-device inference (impossible at 512 MB — always a remote provider or server).
- Voice, image/video generation, browser tunnel, persistent PTY terminals.
- Full diff viewer / syntax highlighting; delegate to an external pager if needed.

## 10. Repo layout (bootstrap in M1)

```
opencard/
  package.json, tsconfig.json
  src/
    main.ts        # entry: parse args (--display, --profile, ...), start GUI or TUI
    client.ts      # OpenCode client factory + auth + reconnect/resync
    profiles.ts    # load/save profiles.json + 0600 tokens/<profile>.token store
    keymap.ts      # 46-key → action map across connect/sessions/chat/modals
    gui/           # 320×170 pixel GUI: font.ts, canvas.ts, backend.ts (fbdev/sdl2/memory),
                   # types.ts, renderer.ts, views/{connect,sessions,chat,permission,form}.ts
    ui/            # --display tui fallback: renderer.ts, views/{chat,sessions,permission,form}.ts
  profiles.example.json
  deploy/          # opencard.service, install.sh
```
