#!/usr/bin/env bash
# Idempotent installer for OpenCard on Debian / Raspberry Pi OS (aarch64).
# Remote-first by default; M3 local-server + zram setup is opt-in and guarded.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

PREFIX="${PREFIX:-/usr/local}"
BIN_DIR="${PREFIX}/bin"
CONFIG_DIR="${CONFIG_DIR:-/etc/opencard}"
SYSTEMD_DIR="${SYSTEMD_DIR:-/etc/systemd/system}"
ZRAM_CONF="${ZRAM_CONF:-/etc/systemd/zram-generator.conf}"
SYSCTL_ZRAM_CONF="${SYSCTL_ZRAM_CONF:-/etc/sysctl.d/99-opencard-zram.conf}"

PROFILE_NAME=""
PROFILE_EXPLICIT=0
BINARY_PATH=""
WITH_ZRAM=0
WITH_LOCAL_SERVER=0
ENABLE_SERVICE=1
START_SERVICE=0
ASSUME_YES=0

log() {
  printf '[opencard-install] %s\n' "$*"
}

warn() {
  printf '[opencard-install] WARNING: %s\n' "$*" >&2
}

die() {
  printf '[opencard-install] ERROR: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: deploy/install.sh [OPTIONS]

Idempotent installer for OpenCard on Debian / RPi OS (aarch64, CardputerZero).

Options:
  --profile <name>       Optional auto-connect profile for opencard.service
                         (default: unset so first boot opens login/profile GUI)
  --binary <path>        Path to compiled opencard binary
  --zram                 Configure zram swap (recommended if RAM is 512 MB)
  --with-local-server    Guarded M3 local mode: configures zram + local
                         opencode-local.service (warns on 512 MB RAM ceiling)
  --no-enable            Do not enable systemd service(s)
  --start                Start/restart opencard.service after installation
  -y, --yes              Skip interactive confirmation for --with-local-server
  -h, --help             Show this help message

Environment overrides (useful for staged installs):
  PREFIX       Install prefix for bin/opencard (default: /usr/local)
  CONFIG_DIR   Config directory (default: /etc/opencard)
  SYSTEMD_DIR  Systemd unit directory (default: /etc/systemd/system)
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --profile)
        [[ $# -ge 2 ]] || die "--profile requires a value"
        PROFILE_NAME="$2"
        PROFILE_EXPLICIT=1
        shift 2
        ;;
      --binary)
        [[ $# -ge 2 ]] || die "--binary requires a value"
        BINARY_PATH="$2"
        shift 2
        ;;
      --zram)
        WITH_ZRAM=1
        shift
        ;;
      --with-local-server)
        WITH_LOCAL_SERVER=1
        shift
        ;;
      --no-enable)
        ENABLE_SERVICE=0
        shift
        ;;
      --start)
        START_SERVICE=1
        shift
        ;;
      -y|--yes)
        ASSUME_YES=1
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        die "Unknown option: $1 (use --help for usage)"
        ;;
    esac
  done
}

check_arch_and_ram() {
  local arch
  arch="$(uname -m)"
  if [[ "$arch" != "aarch64" && "$arch" != "arm64" ]]; then
    warn "Host architecture is '${arch}', expected aarch64/arm64 for CardputerZero."
  fi

  if [[ -r /proc/meminfo ]]; then
    local mem_kb mem_mb
    mem_kb="$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo)"
    if [[ -n "$mem_kb" ]]; then
      mem_mb=$((mem_kb / 1024))
      log "Detected system RAM: ${mem_mb} MB"
      if [[ "$mem_kb" -le 600000 && "$WITH_LOCAL_SERVER" -eq 1 ]]; then
        warn "512 MB RAM ceiling detected (${mem_mb} MB). M3 local mode may OOM."
      fi
    fi
  fi
}

require_privileges_if_system_paths() {
  if [[ "$PREFIX" == "/usr/local" || "$CONFIG_DIR" == "/etc/opencard" || "$SYSTEMD_DIR" == "/etc/systemd/system" ]]; then
    if [[ "${EUID}" -ne 0 ]]; then
      die "Run as root (sudo deploy/install.sh) to install into system directories."
    fi
  fi
}

systemd_live() {
  [[ "${EUID}" -eq 0 ]] && [[ "$SYSTEMD_DIR" == "/etc/systemd/system" ]] && command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]
}

install_binary() {
  install -d -m 0755 "${BIN_DIR}"
  local target_bin="${BIN_DIR}/opencard"

  if [[ -n "$BINARY_PATH" ]]; then
    [[ -f "$BINARY_PATH" ]] || die "Specified binary not found: ${BINARY_PATH}"
    install -m 0755 "$BINARY_PATH" "$target_bin"
    log "Installed opencard binary from ${BINARY_PATH} -> ${target_bin}"
  elif [[ -f "${REPO_ROOT}/opencard" ]]; then
    install -m 0755 "${REPO_ROOT}/opencard" "$target_bin"
    log "Installed opencard binary from ${REPO_ROOT}/opencard -> ${target_bin}"
  elif command -v bun >/dev/null 2>&1 && [[ -f "${REPO_ROOT}/src/main.ts" ]]; then
    local tmp_bin
    tmp_bin="$(mktemp)"
    log "Building single binary with bun..."
    bun build --compile --outfile "$tmp_bin" "${REPO_ROOT}/src/main.ts"
    install -m 0755 "$tmp_bin" "$target_bin"
    rm -f "$tmp_bin"
    log "Built and installed ${target_bin}"
  elif [[ -x "$target_bin" ]]; then
    log "Verified existing binary at ${target_bin}"
  else
    die "No opencard binary found. Build with 'bun build --compile --outfile opencard src/main.ts' or pass --binary <path>."
  fi

  [[ -x "$target_bin" ]] || die "Binary is not executable: ${target_bin}"
}

install_config() {
  install -d -m 0700 "${CONFIG_DIR}"

  local tokens_dir="${CONFIG_DIR}/tokens"
  install -d -m 0700 "${tokens_dir}"
  local token_file
  for token_file in "${tokens_dir}/"*.token; do
    [[ -e "$token_file" ]] && chmod 0600 "$token_file"
  done
  log "Ensured ${tokens_dir} (mode 0700)"

  local profiles_dest="${CONFIG_DIR}/profiles.json"
  local example_src="${REPO_ROOT}/profiles.example.json"

  if [[ -f "$profiles_dest" ]]; then
    chmod 0600 "$profiles_dest"
    log "Preserved existing ${profiles_dest} (enforced mode 0600)"
  else
    [[ -f "$example_src" ]] || die "Missing template ${example_src}"
    install -m 0600 "$example_src" "$profiles_dest"
    log "Installed ${profiles_dest} from profiles.example.json (mode 0600)"
  fi

  local env_dest="${CONFIG_DIR}/opencard.env"
  if [[ ! -f "$env_dest" ]]; then
    local tmp_env profile_line profile_msg
    tmp_env="$(mktemp)"
    if [[ "$PROFILE_EXPLICIT" -eq 1 ]]; then
      profile_line="OPENCARD_PROFILE=${PROFILE_NAME}"
      profile_msg="profile=${PROFILE_NAME}"
    else
      profile_line="# OPENCARD_PROFILE=local"
      profile_msg="profile=prompt-on-boot"
    fi
    cat >"$tmp_env" <<EOF
# OpenCard systemd environment overrides (keep mode 0600; never commit secrets)
# Leave OPENCARD_PROFILE unset to open the GUI login/profile screen on boot:
${profile_line}
OPENCARD_PROFILES=${profiles_dest}
OPENCARD_DISPLAY=auto
# OPENCARD_FBDEV=/dev/fb0
TERM=linux
# Set token/password references here when profiles.json references env vars:
# OPENCODE_TOKEN=
# OPENCODE_PASSWORD=
EOF
    install -m 0600 "$tmp_env" "$env_dest"
    rm -f "$tmp_env"
    log "Created ${env_dest} (mode 0600, ${profile_msg})"
  else
    chmod 0600 "$env_dest"
    if [[ "$PROFILE_EXPLICIT" -eq 1 ]]; then
      local tmp_env
      tmp_env="$(mktemp)"
      if grep -q '^OPENCARD_PROFILE=' "$env_dest"; then
        awk -v prof="$PROFILE_NAME" '
          /^OPENCARD_PROFILE=/ { print "OPENCARD_PROFILE=" prof; next }
          { print }
        ' "$env_dest" >"$tmp_env"
      else
        cat "$env_dest" >"$tmp_env"
        printf 'OPENCARD_PROFILE=%s\n' "$PROFILE_NAME" >>"$tmp_env"
      fi
      install -m 0600 "$tmp_env" "$env_dest"
      rm -f "$tmp_env"
      log "Updated OPENCARD_PROFILE=${PROFILE_NAME} in ${env_dest}"
    else
      log "Preserved existing ${env_dest} (enforced mode 0600)"
    fi
  fi
}

install_systemd_unit() {
  local unit_src="${SCRIPT_DIR}/opencard.service"
  local unit_dest="${SYSTEMD_DIR}/opencard.service"
  [[ -f "$unit_src" ]] || die "Missing unit file: ${unit_src}"

  install -d -m 0755 "${SYSTEMD_DIR}"
  install -m 0644 "$unit_src" "$unit_dest"
  log "Installed systemd unit -> ${unit_dest}"

  if systemd_live; then
    systemctl daemon-reload
    if [[ "$ENABLE_SERVICE" -eq 1 ]]; then
      systemctl enable opencard.service
      log "Enabled opencard.service"
    fi
    if [[ "$START_SERVICE" -eq 1 ]]; then
      systemctl restart opencard.service
      log "Started opencard.service"
    fi
  else
    log "Skipping systemctl activation (requires root + live systemd); run 'systemctl daemon-reload && systemctl enable --now opencard.service' on target."
  fi
}

setup_zram() {
  log "Configuring zram swap for 512 MB RAM target..."
  local zram_dir sysctl_dir
  zram_dir="$(dirname "$ZRAM_CONF")"
  sysctl_dir="$(dirname "$SYSCTL_ZRAM_CONF")"
  install -d -m 0755 "$zram_dir" "$sysctl_dir"

  local tmp_zram
  tmp_zram="$(mktemp)"
  cat >"$tmp_zram" <<'EOF'
# OpenCard zram configuration for 512 MB CardputerZero (PLAN.md M3)
[zram0]
zram-size = ram
compression-algorithm = zstd
swap-priority = 100
EOF
  install -m 0644 "$tmp_zram" "$ZRAM_CONF"
  rm -f "$tmp_zram"
  log "Wrote ${ZRAM_CONF}"

  local tmp_sysctl
  tmp_sysctl="$(mktemp)"
  cat >"$tmp_sysctl" <<'EOF'
# Prefer compressed zram swap over early OOM on 512 MB devices
vm.swappiness = 100
EOF
  install -m 0644 "$tmp_sysctl" "$SYSCTL_ZRAM_CONF"
  rm -f "$tmp_sysctl"
  log "Wrote ${SYSCTL_ZRAM_CONF}"

  if [[ "${EUID}" -eq 0 ]] && [[ ! -x /usr/lib/systemd/system-generators/systemd-zram-generator ]]; then
    if command -v apt-get >/dev/null 2>&1; then
      log "Installing systemd-zram-generator via apt-get..."
      DEBIAN_FRONTEND=noninteractive apt-get update -qq
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd-zram-generator
    else
      warn "systemd-zram-generator not found and apt-get unavailable; install systemd-zram-generator manually."
    fi
  fi

  if systemd_live; then
    sysctl -p "$SYSCTL_ZRAM_CONF" >/dev/null 2>&1 || warn "Could not apply sysctl ${SYSCTL_ZRAM_CONF}"
    systemctl daemon-reload
    if systemctl list-unit-files 'systemd-zram-setup@*' >/dev/null 2>&1; then
      systemctl start systemd-zram-setup@zram0.service || warn "Failed to start systemd-zram-setup@zram0.service"
    fi
  fi
}

setup_local_server() {
  cat >&2 <<'EOF'
========================================================================
WARNING: M3 LOCAL MODE ON 512 MB RAM (EXPERIMENTAL / GUARDED)
========================================================================
Per PLAN.md (M3) and AGENTS.md:
  - CardputerZero has only 512 MB RAM. Running `opencode serve` locally
    on-device is memory-constrained and MAY OOM under normal usage.
  - Remote-first is the supported default (SSH tunnel / Tailscale /
    reverse proxy / OpenTunnel).
  - If you continue, only use a remote provider model (never local LLM
    weights) and keep to a single active session.
========================================================================
EOF

  if [[ "$ASSUME_YES" -ne 1 ]]; then
    if [[ -t 0 ]]; then
      local reply
      read -r -p "Proceed with guarded M3 local server setup? [y/N] " reply
      case "$reply" in
        y|Y|yes|YES) ;;
        *)
          log "Aborted guarded local server setup; remote client install remains intact."
          return 0
          ;;
      esac
    else
      die "--with-local-server requires interactive confirmation or --yes"
    fi
  fi

  local opencode_bin=""
  if [[ "$WITH_ZRAM" -eq 0 ]]; then
    setup_zram
  fi

  if command -v opencode >/dev/null 2>&1; then
    opencode_bin="$(command -v opencode)"
  else
    opencode_bin="/usr/local/bin/opencode"
    warn "opencode CLI not found in PATH. Install OpenCode v2 before starting opencode-local.service."
  fi

  local local_unit="${SYSTEMD_DIR}/opencode-local.service"
  local tmp_unit
  tmp_unit="$(mktemp)"
  cat >"$tmp_unit" <<EOF
# Guarded M3 local OpenCode server unit (127.0.0.1:4096).
# 512 MB RAM ceiling: keep to one session with a remote provider model.
# Disable this service and use a remote profile if the device OOMs.

[Unit]
Description=OpenCode Local Server (Guarded M3, 127.0.0.1:4096)
Documentation=https://opencode.ai/docs/
After=network-online.target systemd-zram-setup@zram0.service
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=-${CONFIG_DIR}/opencard.env
ExecStart=${opencode_bin} serve --hostname 127.0.0.1 --port 4096
Restart=on-failure
RestartSec=5
MemoryHigh=320M
MemoryMax=400M

[Install]
WantedBy=multi-user.target
EOF
  install -m 0644 "$tmp_unit" "$local_unit"
  rm -f "$tmp_unit"
  log "Installed guarded local server unit -> ${local_unit}"
  warn "Set OPENCODE_PASSWORD in ${CONFIG_DIR}/opencard.env before enabling opencode-local.service."

  if systemd_live; then
    systemctl daemon-reload
    if [[ "$ENABLE_SERVICE" -eq 1 ]]; then
      systemctl enable opencode-local.service
      log "Enabled opencode-local.service"
    fi
  fi
}

main() {
  parse_args "$@"
  check_arch_and_ram
  require_privileges_if_system_paths
  install_binary
  install_config
  install_systemd_unit

  if [[ "$WITH_ZRAM" -eq 1 ]]; then
    setup_zram
  fi
  if [[ "$WITH_LOCAL_SERVER" -eq 1 ]]; then
    setup_local_server
  fi

  log "Done. Config: ${CONFIG_DIR}/profiles.json | Tokens: ${CONFIG_DIR}/tokens | Env: ${CONFIG_DIR}/opencard.env | Service: ${SYSTEMD_DIR}/opencard.service"
}

main "$@"
