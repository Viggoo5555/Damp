"""Fetch the Poly Haven source assets used to build the offroad forest.

Downloads land in tools/polyhaven/cache/ (gitignored). Run this before
tools/blender/build_forest.py:

    python3 tools/polyhaven/fetch_assets.py

All assets are CC0.
"""

import json
import os
import subprocess
import sys

API = "https://api.polyhaven.com/files/"
UA = "Mozilla/5.0 (damp-games build)"
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "cache")

# Models get imported, stripped down and re-exported by Blender.
MODELS = [
    "fern_02",
    "dead_tree_trunk_02",
]

# Textures are baked straight into the generated trees and the dirt road.
# (asset id, list of files, resolution)
TEXTURES = [
    ("pine_tree_01", ["bark_diff", "bark_nor_gl", "bark_arm"], "1k"),
    ("pine_tree_01", ["twig_diff", "twig_alpha", "twig_nor_gl", "twig_arm"], "1k"),
    ("dirt", ["diff", "nor_gl", "rough"], "4k"),
    # Ground cover and trail detail.
    ("forest_floor", ["diff", "nor_gl"], "2k"),
    ("aerial_grass_rock", ["diff", "nor_gl"], "2k"),
    ("gravel_floor", ["diff", "nor_gl"], "2k"),
]

# Image-based lighting for the car paint and wet ground reflections.
HDRIS = [
    ("forest_slope", "2k"),
]


def curl(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return dest
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + ".part"
    subprocess.run(
        ["curl", "-sfL", "-A", UA, "-m", "180", "-o", tmp, url],
        check=True,
    )
    os.replace(tmp, dest)
    return dest


def api(path):
    out = subprocess.run(
        ["curl", "-sfL", "-A", UA, "-m", "60", API + path],
        capture_output=True,
        text=True,
    )
    if out.returncode != 0:
        raise SystemExit("Poly Haven API failed for %s" % path)
    return json.loads(out.stdout)


def fetch_model(model_id):
    data = api(model_id)
    gltf = data["gltf"]["1k"]["gltf"]
    root = os.path.join(CACHE, model_id)
    curl(gltf["url"], os.path.join(root, os.path.basename(gltf["url"])))
    for rel, info in gltf.get("include", {}).items():
        curl(info["url"], os.path.join(root, rel))
    return os.path.join(root, os.path.basename(gltf["url"]))


def fetch_texture(asset_id, names, res):
    data = api(asset_id)
    # Model textures live under the model's own asset listing.
    if asset_id not in ("dirt", "forest_floor", "aerial_grass_rock", "gravel_floor"):
        section = "gltf"
        files = data[section][res]["gltf"].get("include", {})
        urls = {}
        for rel, info in files.items():
            urls[os.path.basename(rel)] = info["url"]
        out = []
        for name in names:
            key = "%s_%s_%s.jpg" % (asset_id, name, res)
            if key in urls:
                out.append(curl(urls[key], os.path.join(CACHE, "textures", key)))
                continue
            # Masks such as twig_alpha are published at the top level of the
            # asset, not inside the glTF bundle.
            top = data.get(name, {}).get(res, {})
            for fmt in ("png", "jpg"):
                if fmt in top:
                    path = os.path.join(CACHE, "textures", "%s_%s_%s.%s" % (asset_id, name, res, fmt))
                    out.append(curl(top[fmt]["url"], path))
                    break
            else:
                raise SystemExit("missing %s in %s listing" % (key, asset_id))
        return out

    out = []
    for name in names:
        entry = data.get({"diff": "Diffuse", "nor_gl": "nor_gl", "rough": "Rough"}[name])
        url = entry[res]["jpg"]["url"]
        out.append(curl(url, os.path.join(CACHE, "textures", os.path.basename(url))))
    return out


def fetch_hdri(asset_id, res):
    data = api(asset_id)
    url = data["hdri"][res]["hdr"]["url"]
    return curl(url, os.path.join(CACHE, "hdri", os.path.basename(url)))


def main():
    os.makedirs(CACHE, exist_ok=True)
    for model in MODELS:
        print("model", model, fetch_model(model))
    for asset_id, res in HDRIS:
        print("hdri", fetch_hdri(asset_id, res))
    for asset, names, res in TEXTURES:
        for path in fetch_texture(asset, names, res):
            print("texture", path)
    print("done ->", CACHE)


if __name__ == "__main__":
    sys.exit(main())
