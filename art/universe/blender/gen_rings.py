"""A flat ring of dust or ice around a planet. NOT RUN."""
import math

import bmesh

from common import material, new_object, style


def make_ring(name, radius, inner=1.45, outer=2.1, segments=96):
    s = style(name)
    bm = bmesh.new()
    # Build the annulus from two circles of vertices.
    outer_verts = []
    inner_verts = []
    for i in range(segments):
        a = math.tau * i / segments
        outer_verts.append(bm.verts.new((math.cos(a) * radius * outer, math.sin(a) * radius * outer, 0)))
        inner_verts.append(bm.verts.new((math.cos(a) * radius * inner, math.sin(a) * radius * inner, 0)))
    for i in range(segments):
        j = (i + 1) % segments
        bm.faces.new((inner_verts[i], outer_verts[i], outer_verts[j], inner_verts[j]))
    obj = new_object(f"Ring_{name}", bm)
    obj.rotation_euler = (0.35, 0.0, 0.0)
    obj.data.materials.append(material(f"{name}_ring", s["ring"], "ring"))
    return obj
