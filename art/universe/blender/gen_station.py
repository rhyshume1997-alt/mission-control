"""Stations: Ozo's illuminated central station (ring habitat and beacon) and Sys's fortified radar station. Ran under Blender 5.3.1."""
import math

import bmesh
from mathutils import Matrix

from common import material, new_object, style
from landmarks import ball, beam, box, cyl, dish, torus


def lighter(hex_value, amount=0.3):
    r, g, b = (hex_value >> 16) & 255, (hex_value >> 8) & 255, hex_value & 255
    return (int(r + (255 - r) * amount) << 16) | (int(g + (255 - g) * amount) << 8) | int(b + (255 - b) * amount)


def make_station(name):
    s = style(name)
    body, glow = bmesh.new(), bmesh.new()
    if name == "ozo":
        ball(body, 0.7, 0, 0, 0, 24)                                  # core
        torus(body, 1.5, 0.09, 0, 0, 0, 56, 10, "XY")                 # ring habitat
        torus(glow, 1.5, 0.035, 0, 0, 0.1, 56, 6, "XY")               # lit promenade
        for k in range(6):                                            # spokes
            a = math.tau * k / 6
            beam(body, (0, 0, 0), (math.cos(a) * 1.5, math.sin(a) * 1.5, 0), 0.05)
            ball(glow, 0.07, math.cos(a) * 1.5, math.sin(a) * 1.5, 0.12, 8)
        for k in range(12):                                           # habitat windows
            a = math.tau * (k + 0.5) / 12
            box(glow, 0.1, 0.03, 0.05, math.cos(a) * 1.5, math.sin(a) * 1.5, 0.0, a)
        cyl(body, 0.12, 0.05, 1.5, 0, 0, 0.55, 10)                    # beacon mast
        ball(glow, 0.14, 0, 0, 2.1, 10)                               # beacon
        cyl(body, 0.12, 0.05, 1.0, 0, 0, -1.5, 10)                    # lower mast
    else:
        box(body, 1.5, 1.5, 0.4, 0, 0, -0.2)                          # fortified plinth
        for sx in (-1, 1):
            for sy in (-1, 1):
                cyl(body, 0.2, 0.16, 1.1, sx * 0.75, sy * 0.75, 0.2, 8)     # corner towers
                ball(glow, 0.06, sx * 0.75, sy * 0.75, 1.35, 6)
        for k in range(4):                                            # shield panels
            a = math.tau * k / 4
            beam(body, (math.cos(a) * 1.15, math.sin(a) * 1.15, 0.0), (math.cos(a) * 1.65, math.sin(a) * 1.65, 0.9), 0.07)
            box(glow, 0.5, 0.03, 0.5, math.cos(a) * 1.5, math.sin(a) * 1.5, 0.35, a + math.pi / 2)
        dish(body, 0.6, 0, 0, 0.2, 0.55)                              # radar dishes
        dish(body, 0.38, -0.4, 0.3, 0.2, 0.7)
        box(glow, 0.9, 0.03, 0.05, 0, -0.76, 0.1)                     # gate lights
    objects = []
    hull = new_object(f"Station_{name}_LOD0", body)
    hull.data.materials.append(material(f"{name}_hull", lighter(s["base"]), "metal"))
    objects.append(hull)
    lamp = new_object(f"Glow_{name}", glow)
    lamp.data.materials.append(material(f"{name}_glow", s["glow"], "emissive_window", emission_hex=s["glow"]))
    objects.append(lamp)
    return objects
