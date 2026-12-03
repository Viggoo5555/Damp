#!/usr/bin/env bash
# Run a Blender (bpy) script headlessly.
#
# The bpy wheel needs a couple of X/GL libraries this image does not ship, so
# they are extracted into .libs/ (see tools/blender/README). Usage:
#
#   tools/blender/run.sh tools/blender/build_forest.py
set -euo pipefail
cd "$(dirname "$0")/../.."
export LD_LIBRARY_PATH="$PWD/.libs/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
exec .venv-blender/bin/python "$@"
