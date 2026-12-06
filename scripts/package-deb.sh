#!/usr/bin/env bash
# Build the CardputerZero launcher package: dist/opencard_<version>-<rev>_arm64.deb
# Needs Bun (or Node's npx), tar and ar; no dpkg-deb, so it runs on any Linux or macOS host.
#
#   scripts/package-deb.sh                  # cross-compile for arm64 and package
#   BINARY=./opencard scripts/package-deb.sh  # package a binary you already built
#   REVISION=2 MAINTAINER="Name <you@example.com>" scripts/package-deb.sh

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PACKAGE=opencard
ARCH=arm64
VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' app-builder.json | head -n1)"
REVISION="${REVISION:-1}"
DEB_VERSION="${VERSION}-${REVISION}"
[[ -n "$VERSION" ]] || { echo "package-deb: no version in app-builder.json" >&2; exit 1; }

# The Store reads the maintainer from the package; default to your git identity.
if [[ -z "${MAINTAINER:-}" ]]; then
  GIT_NAME="$(git config user.name || true)"
  GIT_EMAIL="$(git config user.email || true)"
  if [[ -n "$GIT_NAME" && -n "$GIT_EMAIL" ]]; then
    MAINTAINER="$GIT_NAME <$GIT_EMAIL>"
  else
    MAINTAINER="OpenCard Maintainers <noreply@github.com>"
  fi
fi

BUILD="$ROOT/build/deb"
STAGE="$BUILD/root"
OUT="$ROOT/dist/${PACKAGE}_${DEB_VERSION}_${ARCH}.deb"
rm -rf "$BUILD"
mkdir -p "$STAGE/DEBIAN" "$STAGE/usr/bin" "$STAGE/usr/share/APPLaunch/applications" \
  "$STAGE/usr/share/APPLaunch/share/images" "$STAGE/usr/share/doc/$PACKAGE" "$ROOT/dist"

if [[ -n "${BINARY:-}" ]]; then
  install -m 0755 "$BINARY" "$STAGE/usr/bin/$PACKAGE"
else
  # No global Bun needed: fall back to a pinned one via npx.
  if command -v bun >/dev/null 2>&1; then
    BUN=(bun)
  elif command -v npx >/dev/null 2>&1; then
    BUN=(npx --yes bun@1.3.14)
  else
    echo "package-deb: needs Bun (curl -fsSL https://bun.sh/install | bash) or Node's npx" >&2
    exit 1
  fi
  [[ -d node_modules/@opencode/client ]] || "${BUN[@]}" install
  "${BUN[@]}" build --compile --target=bun-linux-arm64 --outfile "$STAGE/usr/bin/$PACKAGE" src/main.ts
  chmod 0755 "$STAGE/usr/bin/$PACKAGE"
fi

install -m 0644 deploy/applaunch/opencard.desktop "$STAGE/usr/share/APPLaunch/applications/$PACKAGE.desktop"
install -m 0644 deploy/applaunch/images/opencard.png deploy/applaunch/images/opencard_100.png \
  deploy/applaunch/images/opencard_80.png "$STAGE/usr/share/APPLaunch/share/images/"
install -m 0644 README.md profiles.example.json "$STAGE/usr/share/doc/$PACKAGE/"
install -m 0644 LICENSE "$STAGE/usr/share/doc/$PACKAGE/copyright"

INSTALLED_KB="$(du -sk --exclude=DEBIAN "$STAGE" | cut -f1)"
cat > "$STAGE/DEBIAN/control" <<EOF
Package: $PACKAGE
Version: $DEB_VERSION
Architecture: $ARCH
Maintainer: $MAINTAINER
Installed-Size: $INSTALLED_KB
Section: devel
Priority: optional
Description: Pocket client for OpenCode coding agents
 OpenCard draws a keyboard-driven 320x170 UI on the CardputerZero and drives
 an OpenCode server over HTTP: projects, sessions, streaming chat, and
 permission prompts. The agent runs on the server, not on the device.
EOF

cat > "$STAGE/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
# A copy left running in the background (Gh0st OS) would keep serving the old version.
pkill -TERM -x opencard 2>/dev/null || true
echo "OpenCard installed. If it is not on the home screen yet: systemctl --user restart APPLaunch.service"
exit 0
EOF
chmod 0755 "$STAGE/DEBIAN/postinst"

(cd "$STAGE" && find usr -type f -print0 | sort -z | xargs -0 md5sum > DEBIAN/md5sums)

TAR_OPTS=(--owner=0 --group=0 --numeric-owner --sort=name --mtime=@0)
tar "${TAR_OPTS[@]}" -czf "$BUILD/control.tar.gz" -C "$STAGE/DEBIAN" .
tar "${TAR_OPTS[@]}" -czf "$BUILD/data.tar.gz" -C "$STAGE" --exclude=./DEBIAN .
printf '2.0\n' > "$BUILD/debian-binary"

# Member order matters: debian-binary, control, data.
rm -f "$OUT"
(cd "$BUILD" && ar rcD "$OUT" debian-binary control.tar.gz data.tar.gz)
echo "$OUT"
