#!/usr/bin/env bash
# Headless Blender for the "blender" server in .agents/mcp.json.
#
# The MCP server (uvx mcp-for-blender) drives Blender over a socket on
# 127.0.0.1:9876, and the addon refuses to serve under `blender --background`
# because its commands are executed from a bpy.app.timers callback. This
# installs a portable Blender into a prefix you own, plus the X/GL libraries a
# slim image lacks, and serves it through blender_bridge.py — which pumps the
# addon's own queue from the main thread, so no display is needed.
#
#   tools/blender-mcp/setup.sh start    install if needed, then serve on :9876
#   tools/blender-mcp/setup.sh stop
#   tools/blender-mcp/setup.sh status
#
# Everything lands in $PREFIX (default ~/.local/share/blender-mcp), outside the
# repo, so a sandbox restore only needs this script re-run.
set -euo pipefail

BLENDER_VERSION="${BLENDER_VERSION:-4.5.9}"
PREFIX="${PREFIX:-$HOME/.local/share/blender-mcp}"
PORT="${BLENDER_PORT:-9876}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BLENDER="$PREFIX/blender/blender"
ADDON="$PREFIX/addon/addon.py"
LIBS="$PREFIX/libs"
LOG="$PREFIX/blender.log"
PIDFILE="$PREFIX/blender.pid"

# Blender's shared-library closure on a minimal Ubuntu image: X11, GL, ICE/SM
# and xkbcommon. apt skips anything its dpkg database calls installed, so these
# are downloaded by name and unpacked into $PREFIX rather than installed.
PKGS="libx11-6 libxcb1 libxau6 libxdmcp6 libbsd0 libmd0 libxfixes3 libxi6
      libxext6 libxrender1 libgl1 libglvnd0 libglx0 libice6 libsm6 libxkbcommon0"

APT_OPTS=(
  -o "Dir::State=$PREFIX/apt/state" -o "Dir::Cache=$PREFIX/apt/cache"
  -o Dir::Etc::sourceparts=/etc/apt/sources.list.d -o Dir::Etc::sourcelist=/dev/null
  -o Debug::NoLocking=1 -o Acquire::Languages=none -o APT::Get::List-Cleanup=0
)

say() { printf '[blender-mcp] %s\n' "$*"; }

port_open() {
  python3 - "$PORT" <<'PY'
import socket, sys
s = socket.socket(); s.settimeout(1)
sys.exit(0 if s.connect_ex(("127.0.0.1", int(sys.argv[1]))) == 0 else 1)
PY
}

install_blender() {
  [ -x "$BLENDER" ] && return 0
  local tarball="$PREFIX/blender-$BLENDER_VERSION-linux-x64.tar.xz"
  mkdir -p "$PREFIX"
  say "downloading Blender $BLENDER_VERSION"
  [ -f "$tarball" ] || curl -fsSL --retry 2 -o "$tarball" \
    "https://download.blender.org/release/Blender${BLENDER_VERSION%.*}/blender-$BLENDER_VERSION-linux-x64.tar.xz"
  mkdir -p "$PREFIX/blender"
  tar -xf "$tarball" -C "$PREFIX/blender" --strip-components=1
  rm -f "$tarball"
}

install_libs() {
  [ -e "$LIBS/libxkbcommon.so.0" ] && return 0
  say "unpacking Blender's X/GL libraries"
  mkdir -p "$LIBS" "$PREFIX/debs" \
    "$PREFIX/apt/state/lists/partial" "$PREFIX/apt/cache/archives/partial"
  if ! compgen -G "$PREFIX/apt/state/lists/*_Packages" >/dev/null; then
    say "fetching package lists"
    apt-get "${APT_OPTS[@]}" update >/dev/null
  fi
  ( cd "$PREFIX/debs" && apt-get "${APT_OPTS[@]}" download $PKGS >/dev/null )
  local deb
  for deb in "$PREFIX"/debs/*.deb; do dpkg -x "$deb" "$PREFIX/root"; done
  cp -a "$PREFIX/root/usr/lib/x86_64-linux-gnu/." "$LIBS/"

  local missing
  missing="$(LD_LIBRARY_PATH="$LIBS" ldd "$BLENDER" 2>/dev/null | sed -n 's/.*=> not found/&/p' | sort -u)"
  [ -z "$missing" ] || { say "Blender still needs: $missing" >&2; exit 1; }
}

install_addon() {
  [ -f "$ADDON" ] && return 0
  say "fetching the addon from mcp-for-blender"
  local src="$PREFIX/addon-src"
  mkdir -p "$src" "$PREFIX/addon"
  python3 -m pip download --no-deps --no-binary :all: mcp-for-blender -d "$src" >/dev/null
  tar -xzf "$src"/mcp_for_blender-*.tar.gz -C "$src"
  cp "$src"/mcp_for_blender-*/addon.py "$ADDON"
}

start() {
  if port_open; then say "already serving on :$PORT"; return 0; fi
  install_blender
  install_libs
  install_addon
  say "starting Blender (headless, no display needed)"
  LD_LIBRARY_PATH="$LIBS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
  BLENDERMCP_ADDON="$ADDON" BLENDER_HOST=127.0.0.1 BLENDER_PORT="$PORT" \
    setsid nohup "$BLENDER" --background --factory-startup \
      --python "$HERE/blender_bridge.py" >"$LOG" 2>&1 </dev/null &
  echo $! >"$PIDFILE"
  for _ in $(seq 1 60); do
    if port_open; then say "serving on 127.0.0.1:$PORT (log: $LOG)"; return 0; fi
    sleep 1
  done
  say "failed to open port $PORT; last log lines:"
  tail -15 "$LOG"
  return 1
}

stop() {
  if [ -f "$PIDFILE" ] && kill "$(cat "$PIDFILE")" 2>/dev/null; then
    say "stopped"; rm -f "$PIDFILE"; return 0
  fi
  say "no pid file (or process already gone)"
}

case "${1:-start}" in
  start) start ;;
  stop) stop ;;
  status) if port_open; then say "serving on :$PORT"; else say "not serving"; fi ;;
  *) echo "usage: $0 {start|stop|status}" >&2; exit 2 ;;
esac
