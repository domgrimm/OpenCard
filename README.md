# OpenCard

A pocket client for [OpenCode](https://opencode.ai) on the M5Stack **CardputerZero**.

OpenCard draws a keyboard-driven 320×170 pixel UI straight to the Cardputer's
framebuffer and drives an OpenCode server on your workstation, devbox or the
device itself. It only renders and speaks the OpenCode HTTP API: sessions, tools,
permissions and model calls all stay on the server.

| | |
|---|---|
| ![Servers list](docs/screenshots/1-servers.png) | ![Pairing link step](docs/screenshots/2-pairing.png) |
| **Servers.** Saved servers, last used, open on boot. | **Pair.** Type the link `opencode pair` prints, in groups of 4. |
| ![Paste from other device](docs/screenshots/3-paste.png) | ![Projects](docs/screenshots/4-projects.png) |
| **Paste from another device.** Open the address on your phone and paste the link. | **Projects.** Sessions grouped by project folder; ▲ marks prompts waiting on you. |
| ![Sessions](docs/screenshots/5-sessions.png) | ![Chat](docs/screenshots/6-chat.png) |
| **Sessions.** Waiting sessions sort first; `/` filters. | **Chat.** Streaming transcript, folded thinking, one-line tools. |
| ![Permission prompt](docs/screenshots/7-permission.png) | ![Keys overlay](docs/screenshots/8-keys.png) |
| **Permission.** Amber means it's waiting on you. | **Keys.** `?` shows every key for the current screen. |

*Screenshots are rendered by OpenCard's own pixel renderer at 2× (`bun run scripts/screenshots.ts`).*

## Features

- **Native pixel GUI** for the 320×170 display (Linux framebuffer, or an SDL2
  window on a desktop), with a 40×13 terminal fallback (`--display tui`).
- **Connect without typing passwords:** pair with the link from `opencode pair`,
  have the server issue a code (`Alt r`), or paste the link from your phone over
  a one-shot local web page (`Alt p`).
- **Projects → sessions → chat**, with live streaming, model and agent switching,
  a run timer, and a reconnect banner that resyncs without losing your draft.
- **Permission and question prompts** as bottom sheets, so the transcript stays
  visible above them.
- **Built for a 46-key keyboard:** every action shows its key, and all bindings
  live in one file, [`src/keymap.ts`](src/keymap.ts).
- **Small:** Bun + TypeScript, one runtime dependency (`@opencode/client`),
  compiled to a single binary.

## Requirements

- An OpenCode **v2** server you can reach (`opencode serve`, LAN, Tailscale,
  SSH tunnel, HTTPS reverse proxy, or `opencode pair --remote`).
- [Bun](https://bun.sh) to run from source. To just build the package, Node is
  enough: `scripts/package-deb.sh` fetches Bun through `npx` if it isn't installed.
- On the device: Debian / Raspberry Pi OS (aarch64).

## Install on the Cardputer

OpenCard is a home-screen app: an arm64 `.deb` that adds an **OpenCard** icon to
the stock launcher and reads the built-in keyboard directly.

### From a GitHub Release (recommended)

Run this on your Cardputer (over SSH or in a terminal) to download and install
the latest `.deb` from [Releases](https://github.com/domgrimm/OpenCard/releases/latest):

```sh
DEB_URL=$(curl -fsSL https://api.github.com/repos/domgrimm/OpenCard/releases/latest | grep -o 'https://[^"]*arm64\.deb' | head -n1)
curl -fsSL "$DEB_URL" -o /tmp/opencard_arm64.deb
sudo dpkg -i /tmp/opencard_arm64.deb
rm -f /tmp/opencard_arm64.deb
systemctl --user restart APPLaunch.service
```

Or download `opencard_<version>-1_arm64.deb` from the
[Releases](https://github.com/domgrimm/OpenCard/releases/latest) page on your
computer (each release also includes `SHA256SUMS`), copy it to the device, and
install it:

```sh
scp ~/Downloads/opencard_*_arm64.deb cardputer:
ssh cardputer 'sudo dpkg -i opencard_*_arm64.deb && systemctl --user restart APPLaunch.service'
```

Re-running the same commands upgrades in place and stops any running OpenCard
instance automatically.

### Build the package yourself

```sh
scripts/package-deb.sh                 # cross-compiles and writes dist/opencard_<version>-1_arm64.deb
scp dist/opencard_*_arm64.deb cardputer:
ssh cardputer 'sudo dpkg -i opencard_*_arm64.deb && systemctl --user restart APPLaunch.service'
```

Open it from the home screen. `q` on the servers list (or a long Home press)
returns to the launcher. Once it's in the official Store you'll be able to
install it there instead; the listing lives in [`app-builder.json`](app-builder.json).

Prefer a dedicated device that boots straight into OpenCard, without the
launcher? `sudo deploy/install.sh --binary ./opencard --zram` installs a systemd
unit that owns `tty1` instead.

## Run from source

```sh
bun install
bun run src/main.ts                    # GUI: framebuffer on the device, SDL2 window on a desktop
bun run src/main.ts --display tui      # terminal fallback
bun run src/main.ts --profile devbox   # connect straight to a saved server
```

## Connecting to a server

From the servers list press `+`, choose a method and follow the three steps
(method → details → test & save).

| Method | What you enter |
|---|---|
| Pairing link (no password) | The link printed by `opencode pair` on the host. Paste it from another device with `Alt p`, or `Alt r` to ask the server for a code. |
| URL on LAN or Tailscale | `http://host:port` and the server password. |
| SSH tunnel | The local forwarded port. |
| HTTPS reverse proxy | `https://…` and a bearer token. |
| This device | Runs `opencode serve` locally (needs ~300 MB of the 512 MB). |

Saved servers live in `~/.config/opencard/profiles.json` (or `--profiles` /
`OPENCARD_PROFILES`), which holds only references to secrets. Passwords and
pairing tokens go into `tokens/<name>.token` files beside it (mode `0600`,
directory `0700`); see [`profiles.example.json`](profiles.example.json).

## Keys

The Cardputer has no arrow keys. On screens without a text field, **f / x / z / c**
work as **↑ / ↓ / ← / →**, as in other launcher apps. `j` / `k` also move in lists,
and `1`–`9` open a row.

| Where | Keys |
|---|---|
| Lists | `⏎` open · `Esc` back · `?` keys · `q` quit |
| Projects, sessions | `n` new session · `/` filter (sessions) |
| Servers | `+` add · `e` edit · `d` delete |
| Chat | `⏎` send · `Alt ⏎` new line · `Esc` stop run · `Tab` next agent · `Alt m` model · `Alt t` thinking |
| Anywhere | `Alt s` sessions · `Alt g` servers · `Alt r` retry now · `Alt ?` keys |
| Prompts | `y` allow once · `a` always allow · `n` reject |

## Development

```sh
bun test                               # unit tests, no device needed
bun run scripts/screenshots.ts         # regenerate docs/screenshots (2x)
bun run scripts/screenshots.ts deploy/store/screenshots 1   # Store screenshots (320x170)
bun run scripts/icons.ts               # regenerate the launcher icons
scripts/package-deb.sh                 # build the arm64 .deb
```

Started from the launcher there is no terminal, so OpenCard finds the screen
(`APPLAUNCH_LINUX_FBDEV_DEVICE`, then the panel in `/proc/fb`) and reads the
keyboard from `/dev/input` (`APPLAUNCH_LINUX_KEYBOARD_DEVICE`, then a scan).
Over SSH it keeps reading the terminal; `OPENCARD_INPUT=evdev|tty`,
`OPENCARD_FBDEV` and `OPENCARD_KEYDEV` override the choices.

The GUI has an in-memory backend, so every screen is testable without hardware.
[`PLAN.md`](PLAN.md) explains the design and constraints, and
[`AGENTS.md`](AGENTS.md) has the rules for contributors (and coding agents).

## License

[MIT](LICENSE)
