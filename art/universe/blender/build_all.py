"""Builds every Universe asset and exports one GLB per world, with LODs. NOT RUN, NOT RENDERED.

Run it with Blender 4.x in the background, from the repository root:

    blender --background --python art/universe/blender/build_all.py -- --out art/universe/export

Optional: --only claude chatgpt   builds just those worlds.
Nothing here is wired into the app. The app draws its worlds in code (src/components/mission/universe/universe-3d.tsx).
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import bpy  # noqa: E402

from art_direction import EXPORT, LOD, MOONS, PLANETS, STATIONS  # noqa: E402
from common import add_decimate_lod, clear_scene  # noqa: E402
from gen_planet import make_planet  # noqa: E402
from gen_station import make_station  # noqa: E402


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out, only = EXPORT["output_dir"], []
    i = 0
    while i < len(argv):
        if argv[i] == "--out":
            out = argv[i + 1]
            i += 2
        elif argv[i] == "--only":
            only = argv[i + 1:]
            break
        else:
            i += 1
    return out, only


def export_selected(objects, path):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.export_scene.gltf(
        filepath=path, export_format=EXPORT["format"], use_selection=True,
        export_apply=EXPORT["apply_modifiers"], export_yup=EXPORT["yup"], export_draco_mesh_compression_enable=EXPORT["draco"],
    )


def main():
    out, only = parse_args()
    os.makedirs(out, exist_ok=True)
    jobs = [("planet", n) for n in PLANETS] + [("planet", n) for n in MOONS] + [("station", n) for n in STATIONS]
    for kind, name in jobs:
        if only and name not in only:
            continue
        clear_scene()
        if kind == "station":
            parts = make_station(name)
        else:
            parts = make_planet(name, lod="LOD0")
        lods = list(parts)
        # LOD1 and LOD2 are decimated copies of the surface and a thinner landmark set (landmarks are re-scattered per LOD
        # by make_planet when it is run with that LOD; here the cheap route is to decimate the LOD0 meshes).
        for suffix in ("LOD1", "LOD2"):
            ratio = LOD[suffix]["decimate_ratio"]
            for part in parts:
                lods.append(add_decimate_lod(part, ratio, suffix))
        path = os.path.join(out, f"{kind}_{name}.glb")
        export_selected(lods, path)
        print(f"exported {path}")


main()
