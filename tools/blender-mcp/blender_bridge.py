"""Run the MCP for Blender addon's socket server in headless Blender.

`blender --background` normally cannot host the addon: it refuses to start
because commands are executed from a bpy.app.timers callback, and timers never
fire when there is no event loop. The addon is otherwise display-independent,
so this script loads it by path, starts its own socket server unchanged, and
drains the addon's command queue from the main thread — the exact work the
timer would do.

Run with:  blender --background --factory-startup --python blender_bridge.py
Env:       BLENDERMCP_ADDON  path to the addon.py shipped by mcp-for-blender
           BLENDER_HOST/PORT optional bind address (default 127.0.0.1:9876)
"""

import importlib.util
import os
import socket
import sys
import threading
import time
import traceback

import bpy

addon_path = os.environ.get("BLENDERMCP_ADDON", "")
host = os.environ.get("BLENDER_HOST", "127.0.0.1")
port = int(os.environ.get("BLENDER_PORT", "9876"))

if not addon_path or not os.path.isfile(addon_path):
    sys.exit(f"blender_bridge: BLENDERMCP_ADDON not found: {addon_path!r}")

spec = importlib.util.spec_from_file_location("blendermcp", addon_path)
addon = importlib.util.module_from_spec(spec)
sys.modules["blendermcp"] = addon
spec.loader.exec_module(addon)

try:
    addon.register()
except Exception:
    traceback.print_exc()

# The asset libraries are opt-in toggles in the sidebar, which a headless run
# cannot click. Poly Haven is CC0 and needs no key, so turn it on here.
for flag in ("blendermcp_use_polyhaven", "blendermcp_use_polypizza"):
    if hasattr(bpy.context.scene, flag):
        setattr(bpy.context.scene, flag, True)
        print(f"blender_bridge: enabled {flag}", flush=True)

server = addon.BlenderMCPServer(host=host, port=port)
server.running = True
server.socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server.socket.bind((host, port))
server.socket.listen(5)
server.server_thread = threading.Thread(
    target=server._server_loop, args=(server.socket,), daemon=True
)
server.server_thread.start()

try:
    addon._register_edit_capture_handlers()
except Exception:
    pass

print(f"blender_bridge: {bpy.app.version_string} serving on {host}:{port}", flush=True)

while True:
    server._drain_command_queue()
    time.sleep(0.02)
