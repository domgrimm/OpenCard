# AGENTS.md

Guidance for agents (and humans) working in this repo.

## What this is

**OpenCard** is a thin, keyboard-driven native 320×170 pixel GUI (with a
40×13 `--display tui` fallback) client that runs on the M5Stack **CardputerZero**
and drives an OpenCode server, locally or remotely. The client only renders a UI
and speaks the OpenCode HTTP API — it does **not** implement any agent logic,
tools, or model calls.

Full plan and rationale: [`PLAN.md`](PLAN.md). Read it before starting.

## The one rule

**Never reimplement what the OpenCode server or `@opencode/client` already does.**
No hand-rolled HTTP client, no SSE/WebSocket framing, no session/agent/tool
logic. Reuse the generated client and the documented API. The whole point is that
this repo stays small.

## Ground truth (external)

- OpenCode docs: <https://opencode.ai/docs/>
- HTTP API (source of truth, 200 ops): <https://opencode.ai/docs/openapi.json>
- TypeScript client: <https://opencode.ai/docs/build/client>
  (`@opencode/client` 2.x; requires **OpenCode v2**, not `@opencode-ai/sdk` 1.x)
- Remote connection model (SSH tunnel / Tailscale / reverse proxy / `pair --remote`):
  <https://opencode.ai/docs/cli/> and <https://opencode.ai/docs/network/>

When the API shape is uncertain, check the openapi.json before guessing a field name.

## Target hardware constraints (hard limits)

- **512 MB RAM.** Remote-first. The on-device server (local mode, M3) may OOM.
- **320×170 display** — native pixel GUI (`src/gui/`) rendering directly to Linux
  framebuffer (`/dev/fb0` / `/dev/fb1`) on hardware and optional SDL2 desktop
  window (`libSDL2` via `bun:ffi`), with `--display tui` (≈40 cols × 13 rows in
  `src/ui/`) as an explicit fallback. Single-column, line-oriented UI only.
- **46-key keyboard**, no dedicated arrows — Fn/modifier chords, centralized in
  `keymap.ts`.
- **Wi-Fi 4 / 2.4 GHz** — stream deltas; never poll full history while idle.
- **Debian/RPi OS aarch64** — Bun + `bun build --compile` single binary.

Any dependency, abstraction, or view that ignores these limits should be rejected
unless the plan explicitly justifies it.

## Conventions

- TypeScript on Bun, zero extra npm dependencies besides `@opencode/client`.
  UI is a zero-dependency 320×170 pixel renderer (`src/gui/`, pure `node:fs`
  fbdev + optional `bun:ffi` `libSDL2`) plus a small hand-rolled terminal
  fallback (`src/ui/`, `--display tui`) — do **not** add Ink/React/blessed,
  Electron, or C/LVGL dependencies.
- Profiles store **token references**, never secrets. `profiles.example.json` is
  the template; the real `profiles.json` is gitignored and mode `0600`.
  Credentials entered in the in-app `connect` screen or redeemed from pairing
  codes are persisted to mode `0600` token files (`tokens/<profile>.token` in a
  mode `0700` `tokens/` directory) referenced by `profiles.json`.
- One non-trivial logic path: **reconnect/resync** (event stream is live-only,
  no replay; `server.connected` + full re-fetch + re-list pending + dedupe; see
  PLAN §6). Keep it in one place (`client.ts`) and keep its test.
- Keep the keymap in a single file (`keymap.ts`) across every context
  (`servers`, `connect`, `projects`, `sessions`, `chat`, `permission`, `form`,
  `picker`, `paste`, `help`) so hardware tuning is one edit.
- Comments only for the *why* the code can't show, one line.

## Build / run / test

```sh
bun install
bun run src/main.ts                    # start GUI login/auto display (--display auto|fb|sdl|tui)
bun run src/main.ts --profile <name>   # connect directly against a saved profile
bun test                               # unit tests (reconnect/resync, gui, profiles, keymap, etc.)
bun build --compile --outfile opencard src/main.ts   # single binary
scripts/package-deb.sh                 # arm64 .deb for the CardputerZero launcher (APPLaunch)
```

There is no real device in CI. The pixel GUI supports an in-memory backend and
mock `/dev/fb*` + sysfs testing (`src/gui/gui.test.ts`), and the `--display tui`
fallback adapts to detected terminal size so it can be exercised at 40×13.

## Doing a task in this repo

1. Read `PLAN.md` for the milestone and constraints.
2. Confirm the API shape against `openapi.json` if you touch endpoints.
3. Make the smallest change that completes the milestone — including callers,
   tests, and `profiles.example.json`/`deploy/` when they change.
4. Add one small test for any new branch/loop/parser or the reconnect path.
5. Note anything deferred as `shortcut: <limit>, <when to upgrade>`.

## Do not break

- Auth and token handling (no secrets in `profiles.json`, repo, or logs;
  `tokens/` is mode `0700` and `tokens/*.token` / `profiles.json` /
  `opencard.env` are mode `0600`).
- The reconnect/resync contract (`server.connected` marker + full message
  re-fetch + re-list pending permissions/forms + dedupe by message id).
- Memory: no dependency added without a memory reason; local mode stays guarded.
- Streaming: rely on `session.text.delta`; do not poll message history while idle.
