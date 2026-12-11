"""Claude's world: a believable dry industrial planet in terracotta, amber and cream, with a canyon belt across the equator,
industrial light corridors on the night side, a thin dust-cirrus cloud layer and a ring of orbital crane platforms.

  blender -b --factory-startup -t 2 -P art/universe/blender/real/real_planet_claude.py -- --out art/universe/export/real --render art/universe/renders/real
Run at BelowNormal priority with the GPU quiet (see docs/UNIVERSE-ASSETS.md, ASSET REGISTRY).
"""
import math
import os
import random
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from real_lib import Builder, MaterialLibrary, empty, fbm, make_surface_textures, ramp, ridged, smoothstep, lin
from real_planet_base import build_planet


def _canyon(x, y, z, lat):
    """0 on plateau, 1 in the canyon floor. A warped, narrow valley network confined to a belt about the equator."""
    wx, wy, wz = fbm(x * 2.2 + 3.1, y * 2.2, z * 2.2, 71, 3), fbm(x * 2.2, y * 2.2 + 5.7, z * 2.2, 72, 3), fbm(x * 2.2, y * 2.2, z * 2.2 + 8.3, 73, 3)
    n = fbm(x * 4.6 + wx * 0.9, y * 4.6 + wy * 0.9, z * 4.6 + wz * 0.9, 74, 5)
    valley = 1.0 - smoothstep(0.0, 0.085, np.abs(n))
    band = np.exp(-((lat - 0.04) ** 2) / (2 * 0.2 ** 2))
    return valley * band


def height(x, y, z, lat, lon):
    wx, wy, wz = fbm(x * 1.4 + 9, y * 1.4, z * 1.4, 11, 3), fbm(x * 1.4, y * 1.4 + 4, z * 1.4, 12, 3), fbm(x * 1.4, y * 1.4, z * 1.4 + 2, 13, 3)
    cont = fbm(x * 1.7 + wx * 0.6, y * 1.7 + wy * 0.6, z * 1.7 + wz * 0.6, 14, 6)
    mesa = ridged(x * 3.2 + 1, y * 3.2, z * 3.2, 15, 5)
    h = 0.5 + 0.30 * cont + 0.07 * (mesa - 0.45)
    h = np.where(h > 0.64, 0.64 + (h - 0.64) * 0.5, h)  # flat-topped mesas
    c = _canyon(x, y, z, lat)
    h = h - 0.34 * c
    craters = np.clip(1.0 - smoothstep(0.0, 0.3, np.abs(fbm(x * 9.0, y * 9.0 + 3, z * 9.0, 16, 2)) * 2.0), 0, 1) * smoothstep(0.35, 0.8, fbm(x * 3, y * 3, z * 3, 17, 2) + 0.5)
    h = h - 0.05 * craters
    return np.clip(h, 0.0, 1.0)


def albedo(c):
    h, lat, x, y, z = c["h"], c["lat"], c["x"], c["y"], c["z"]
    base = ramp(h, [(0.00, (0.22, 0.085, 0.05)), (0.30, (0.45, 0.20, 0.11)), (0.48, (0.66, 0.33, 0.19)),
                    (0.62, (0.78, 0.46, 0.25)), (0.78, (0.86, 0.64, 0.38)), (1.00, (0.95, 0.88, 0.74))])
    mottle = 0.5 + 0.5 * fbm(x * 2.5 + 4, y * 2.5, z * 2.5, 31, 6)
    fine = 0.5 + 0.5 * fbm(x * 55, y * 55 + 2, z * 55, 32, 4)
    base = base * (0.82 + 0.30 * mottle[..., None]) * (0.92 + 0.16 * fine[..., None])
    canyon = _canyon(x, y, z, lat)
    base = base * (1.0 - 0.45 * canyon[..., None]) + np.array([0.20, 0.06, 0.04], np.float32) * 0.15 * canyon[..., None]
    # Pale salt flats in the lowest basins and cream dust at the poles.
    salt = smoothstep(0.30, 0.22, h) * smoothstep(0.1, 0.4, fbm(x * 4, y * 4, z * 4 + 6, 33, 3) + 0.2) * (1 - canyon)
    base = base * (1 - 0.6 * salt[..., None]) + np.array([0.86, 0.78, 0.64], np.float32) * 0.6 * salt[..., None]
    pole = smoothstep(1.12, 1.38, np.abs(lat) + 0.08 * fbm(x * 8, y * 8, z * 8, 34, 3))
    base = base * (1 - pole[..., None]) + np.array([0.93, 0.88, 0.78], np.float32) * pole[..., None]
    # A light hill-shade baked in for relief at distance (the shader's normal map does the close work).
    shade = 1.0 + (c["dh_e"] * 0.7 - c["dh_n"] * 0.7) * 40.0
    base = base * np.clip(shade, 0.65, 1.3)[..., None]
    return np.clip(base, 0.0, 1.0)


def rough(c):
    h = c["h"]
    return np.clip(0.93 - 0.18 * smoothstep(0.55, 0.95, h) + 0.05 * fbm(c["x"] * 30, c["y"] * 30, c["z"] * 30, 41, 2), 0.55, 0.98)


def lights(c):
    h, lat, x, y, z = c["h"], c["lat"], c["x"], c["y"], c["z"]
    low = smoothstep(0.24, 0.32, h) * smoothstep(0.62, 0.5, h)
    settle = smoothstep(0.16, 0.36, fbm(x * 3.4 + 2, y * 3.4, z * 3.4, 51, 4))
    dots = smoothstep(0.62, 0.8, 0.5 + 0.5 * fbm(x * 150, y * 150, z * 150, 52, 2))
    city = low * settle * dots
    canyon = _canyon(x, y, z, lat)
    rim = smoothstep(0.12, 0.35, canyon) * smoothstep(0.85, 0.55, canyon)  # edges of the canyon floor
    corridor = rim * smoothstep(0.55, 0.75, 0.5 + 0.5 * fbm(x * 120, y * 120, z * 120, 53, 2))
    pole = smoothstep(1.1, 1.3, np.abs(lat))
    m = np.clip(city * 0.95 + corridor * 1.15, 0, 1) * (1 - pole)
    colour = np.stack([m * 1.0, m * 0.62, m * 0.30], axis=-1)
    colour = colour + (np.stack([m * 0, m * 0.12, m * 0.25], axis=-1) * corridor[..., None])  # corridors read slightly whiter
    return np.clip(colour, 0, 1)


def clouds(c):
    x, y, z = c["x"], c["y"], c["z"]
    # Streaks drawn out along latitude lines: a high, dry dust cirrus, not a cloud-covered world.
    n = fbm(x * 2.0 + 3, y * 2.0, z * 9.0, 61, 5)
    n2 = fbm(x * 5 + 1, y * 5 + 2, z * 14 + 3, 62, 3)
    a = smoothstep(0.08, 0.62, n * 0.8 + n2 * 0.3 + 0.12) * 0.62
    out = np.zeros(a.shape + (4,), np.float32)
    out[..., 0], out[..., 1], out[..., 2], out[..., 3] = 0.98, 0.93, 0.86, a
    return out


SPEC = dict(id="claude", height=height, albedo=albedo, rough=rough, lights=lights, clouds=clouds, normal_strength=15.0,
            displace=0.014, rim=0xFFB070, rim_strength=0.8, sun=4.2, cam_distance=3.7, sea=0.0)


def platforms(opts):
    """A ring of orbital crane platforms: each a slab with a crane mast, a boom, a hanging load and amber work lights, joined
    by a thin truss ring. Radius 1.2 planet radii, tilted about 11 degrees, so it reads as a belt from far away."""
    tex = make_surface_textures(opts["out"] + "/tex", "claude_platform", size=512, seed=21)
    lib = MaterialLibrary(tex)
    mats = {
        "Platform_Paint": lib.painted_metal("Platform_Paint", 0xC4693D),
        "Platform_Cream": lib.painted_metal("Platform_Cream", 0xF1E3C8),
        "Platform_Dark": lib.dark_metal("Platform_Dark", 0x2a2220),
        "Platform_Lights": lib.emissive("Platform_Lights", 0xFFA860, 1.0, 0x201008),
    }
    b = Builder("Platforms", mats)
    rng = random.Random(7)
    ring_r, n = 1.22, 20
    root = empty("Platforms", loc=(0, 0, 0), rot=(math.radians(11), 0, math.radians(8)))
    allobjs = [root]
    tris = 0
    for i in range(n):
        a = 2 * math.pi * i / n + rng.uniform(-0.03, 0.03)
        g = Builder(f"P{i}", mats)
        s = rng.uniform(0.85, 1.2)
        # local frame: +X is "up" from the planet (radial), +Y along the ring, +Z is the ring's normal
        g.box("Platform_Cream", (0, 0, 0), (0.012 * s, 0.07 * s, 0.045 * s), panel=0.002)
        g.box("Platform_Paint", (0.010 * s, 0, 0), (0.008 * s, 0.05 * s, 0.03 * s), panel=0.002)
        g.cyl("Platform_Dark", (0.007 * s, 0, 0), (0.05 * s, 0, 0), 0.0045 * s, 0.0035 * s, 8)
        boom_len = 0.075 * s
        ang = rng.uniform(-0.6, 0.6)
        tip = (0.05 * s, math.sin(ang) * boom_len, math.cos(ang) * boom_len * 0.2 + 0.0)
        g.cyl("Platform_Paint", (0.05 * s, 0, 0), tip, 0.003 * s, 0.002 * s, 6)
        g.cyl("Platform_Dark", tip, (tip[0] - 0.02 * s, tip[1], tip[2]), 0.0008, 0.0008, 4)
        g.box("Platform_Dark", (tip[0] - 0.024 * s, tip[1], tip[2]), (0.008 * s, 0.01 * s, 0.01 * s), bevel=0.0004)
        for k, yy in enumerate((-0.03, 0.03)):
            g.box("Platform_Lights", (0.0125 * s, yy * s, 0.021 * s), (0.002, 0.004, 0.002))
            g.box("Platform_Lights", (0.0125 * s, yy * s, -0.021 * s), (0.002, 0.004, 0.002))
        g.box("Platform_Dark", (-0.012 * s, 0, 0), (0.008 * s, 0.03 * s, 0.03 * s), bevel=0.0008)
        pivot = empty(f"Platform_{i}", parent=root, loc=(ring_r * math.cos(a), ring_r * math.sin(a), 0), rot=(0, 0, a))
        objs, t = g.build(parent=pivot, uv_scale=6.0)
        allobjs += [pivot] + objs
        tris += t
    # Truss ring: a thin tube round the whole belt.
    g = Builder("Truss", mats)
    g.torus("Platform_Dark", (0, 0, 0), ring_r - 0.004, 0.0016, major_seg=160, minor_seg=5)
    g.torus("Platform_Cream", (0, 0, 0), ring_r + 0.004, 0.0012, major_seg=160, minor_seg=5)
    objs, t = g.build(parent=root, uv_scale=6.0)
    allobjs += objs
    tris += t
    return allobjs, tris


if __name__ == "__main__":
    build_planet(SPEC, platforms)
