"""A neutral, generic, believable world for any project: muted blue-grey seas, olive and sand land, pale ice caps, white
cloud bands and sparse night-side towns. It carries no brand colour, so the renderer can tint its atmosphere per state.

  blender -b --factory-startup -t 2 -P art/universe/blender/real/real_planet_project.py -- --out art/universe/export/real --render art/universe/renders/real
"""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from real_lib import fbm, ramp, ridged, smoothstep  # noqa: E402
from real_planet_base import build_planet  # noqa: E402

SEA = 0.47


def height(x, y, z, lat, lon):
    wx, wy, wz = fbm(x * 1.3 + 2, y * 1.3, z * 1.3, 101, 3), fbm(x * 1.3, y * 1.3 + 3, z * 1.3, 102, 3), fbm(x * 1.3, y * 1.3, z * 1.3 + 5, 103, 3)
    cont = fbm(x * 1.5 + wx * 0.7, y * 1.5 + wy * 0.7, z * 1.5 + wz * 0.7, 104, 6)
    ridge = ridged(x * 3.0, y * 3.0 + 1, z * 3.0, 105, 5)
    land = smoothstep(0.0, 0.25, cont)
    h = 0.5 + 0.34 * cont + 0.22 * (ridge - 0.45) * land
    return np.clip(h, 0.0, 1.0)


def albedo(c):
    h, lat, x, y, z = c["h"], c["lat"], c["x"], c["y"], c["z"]
    deep = ramp(h, [(0.0, (0.020, 0.055, 0.095)), (SEA - 0.08, (0.045, 0.115, 0.175)), (SEA, (0.10, 0.22, 0.27))])
    wet = smoothstep(SEA - 0.012, SEA + 0.012, h)
    # Land: coastal sand, olive lowland, grey-brown upland, bare rock, snow line.
    land = ramp(h, [(SEA, (0.46, 0.43, 0.32)), (SEA + 0.04, (0.30, 0.34, 0.20)), (SEA + 0.14, (0.33, 0.33, 0.22)), (0.72, (0.46, 0.41, 0.33)), (0.84, (0.55, 0.53, 0.50)), (1.0, (0.88, 0.89, 0.90))])
    dry = smoothstep(0.1, 0.5, fbm(x * 2.2 + 7, y * 2.2, z * 2.2, 111, 4) + 0.1) * (1 - np.abs(lat) / 1.5)
    land = land * (1 - 0.35 * dry[..., None]) + np.array([0.55, 0.45, 0.30], np.float32) * 0.35 * dry[..., None]
    mottle = 0.5 + 0.5 * fbm(x * 18, y * 18, z * 18, 112, 5)
    land = land * (0.8 + 0.4 * mottle[..., None])
    base = deep * (1 - wet[..., None]) + land * wet[..., None]
    ice = smoothstep(1.14, 1.36, np.abs(lat) + 0.1 * fbm(x * 7, y * 7, z * 7, 113, 4))
    base = base * (1 - ice[..., None]) + np.array([0.90, 0.93, 0.95], np.float32) * ice[..., None]
    shade = 1.0 + (c["dh_e"] * 0.7 - c["dh_n"] * 0.7) * 35.0 * wet
    return np.clip(base * np.clip(shade, 0.7, 1.25)[..., None], 0, 1)


def rough(c):
    h = c["h"]
    sea = h < SEA
    return np.where(sea, 0.10 + 0.05 * (0.5 + 0.5 * fbm(c["x"] * 30, c["y"] * 30, c["z"] * 30, 121, 2)), 0.86).astype(np.float32)


def lights(c):
    h, x, y, z, lat = c["h"], c["x"], c["y"], c["z"], c["lat"]
    land = smoothstep(SEA + 0.015, SEA + 0.05, h) * smoothstep(0.7, 0.58, h)
    settle = smoothstep(0.2, 0.4, fbm(x * 3.0 + 9, y * 3.0, z * 3.0, 131, 4))
    dots = smoothstep(0.66, 0.82, 0.5 + 0.5 * fbm(x * 140, y * 140, z * 140, 132, 2))
    m = land * settle * dots * (1 - smoothstep(1.0, 1.25, np.abs(lat)))
    return np.clip(np.stack([m * 1.0, m * 0.82, m * 0.52], axis=-1), 0, 1)


def clouds(c):
    x, y, z = c["x"], c["y"], c["z"]
    wx, wy = fbm(x * 2 + 1, y * 2, z * 2, 141, 3), fbm(x * 2, y * 2 + 2, z * 2, 142, 3)
    n = fbm(x * 2.4 + wx * 1.1, y * 2.4 + wy * 1.1, z * 5.5, 143, 6)
    a = smoothstep(0.02, 0.5, n + 0.05) * 0.92
    out = np.zeros(a.shape + (4,), np.float32)
    out[..., 0], out[..., 1], out[..., 2], out[..., 3] = 0.97, 0.98, 1.0, a
    return out


SPEC = dict(id="project", height=height, albedo=albedo, rough=rough, lights=lights, clouds=clouds, normal_strength=9.0,
            displace=0.01, sea=SEA, rim=0x7FB8FF, rim_strength=0.8, sun=4.2, sun_from=(-0.75, -0.55, 0.3), cam_distance=3.4, cloud_height=0.009)

if __name__ == "__main__":
    build_planet(SPEC)
