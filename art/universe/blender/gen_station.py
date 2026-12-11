"""Stations: Ozo's illuminated command station and Sys's fortified radar station. NOT RUN."""
import math

import bmesh
from mathutils import Matrix

from common import material, new_object, style


def make_station(name):
    s = style(name)
    bm = bmesh.new()
    if name == "ozo":
        bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=12, radius=1.0)
        for k in range(8):
            a = math.tau * k / 8
            bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=0.08, radius2=0.05, depth=1.2,
                                  matrix=Matrix.Translation((math.cos(a) * 1.5, math.sin(a) * 1.5, 0)) @ Matrix.Rotation(math.pi / 2, 4, "Y") @ Matrix.Rotation(a, 4, "X"))
        bmesh.ops.create_cone(bm, cap_ends=True, segments=32, radius1=1.9, radius2=1.9, depth=0.08)
    else:
        bmesh.ops.create_cube(bm, size=1.4)
        bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=0.9, radius2=0.1, depth=0.3,
                              matrix=Matrix.Translation((0, 0, 1.2)))
        bmesh.ops.create_cone(bm, cap_ends=True, segments=12, radius1=1.7, radius2=1.7, depth=0.06)
    obj = new_object(f"Station_{name}_LOD0", bm)
    obj.data.materials.append(material(f"{name}_hull", s["base"], "metal", emission_hex=s["glow"]))
    return [obj]
