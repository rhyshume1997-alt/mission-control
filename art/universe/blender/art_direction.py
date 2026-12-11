"""Shared art direction for the Ozo Universe Blender pipeline.

Ran under Blender 5.3.1 (see docs/UNIVERSE-ASSETS.md for the command and what was produced).

The palette below mirrors src/lib/mission/universe/art.ts (a unit test checks the colours match). Change both together.
Colours are 0xRRGGBB. The scripts convert them to linear RGB for Blender.
"""

PALETTE = {
    "ozo": {"base": 0x1f2a44, "accent": 0xffd479, "glow": 0xffe2a8, "ring": 0xffd479, "landmarks": ["pylon", "dome"], "roughness": 0.05, "landmark_count": 10},
    "claude": {"base": 0xc4693d, "accent": 0xf2b05e, "glow": 0xffa860, "ring": None, "landmarks": ["workshop", "tower"], "roughness": 0.45, "landmark_count": 26},
    "chatgpt": {"base": 0x1c8f6b, "accent": 0xf2f7f4, "glow": 0x5cf0b8, "ring": 0xdff7ec, "landmarks": ["prism", "block"], "roughness": 0.2, "landmark_count": 24},
    "codex": {"base": 0x8aa59a, "accent": 0x38d49a, "glow": 0x7af0c4, "ring": None, "landmarks": ["block", "pylon"], "roughness": 0.55, "landmark_count": 8},
    "gemini": {"base": 0x4a63e8, "accent": 0xb48cff, "glow": 0x8fb4ff, "ring": 0xb48cff, "landmarks": ["crystal", "spire"], "roughness": 0.35, "landmark_count": 22},
    "grok": {"base": 0x2b2f36, "accent": 0xc9ced6, "glow": 0x9aa3b0, "ring": None, "landmarks": ["tower", "dish"], "roughness": 0.5, "landmark_count": 22},
    "qwen": {"base": 0x5a2fbf, "accent": 0x2ec8ff, "glow": 0x6fa8ff, "ring": 0x2ec8ff, "landmarks": ["block", "pylon"], "roughness": 0.3, "landmark_count": 22},
    "meta": {"base": 0x2f7fe0, "accent": 0xcfe6ff, "glow": 0x7fc0ff, "ring": None, "landmarks": ["dome", "spire"], "roughness": 0.3, "landmark_count": 16},
    "sys": {"base": 0x39424d, "accent": 0xff6a4a, "glow": 0xff8a6a, "ring": 0x6c7b8a, "landmarks": ["dish", "block"], "roughness": 0.2, "landmark_count": 10},
    "machine": {"base": 0x3b4a5c, "accent": 0x5fd6ff, "glow": 0x7fe0ff, "ring": None, "landmarks": ["block", "pylon"], "roughness": 0.3, "landmark_count": 14},
    "cloud": {"base": 0x7d94b8, "accent": 0xe6efff, "glow": 0xbcd2ff, "ring": 0xe6efff, "landmarks": ["dome"], "roughness": 0.15, "landmark_count": 8},
    "network": {"base": 0x2a5a66, "accent": 0x6af0d0, "glow": 0x6af0d0, "ring": 0x6af0d0, "landmarks": ["pylon", "dish"], "roughness": 0.25, "landmark_count": 14},
    "energy": {"base": 0xd8b13a, "accent": 0xfff2a8, "glow": 0xffe27a, "ring": None, "landmarks": ["block", "pylon"], "roughness": 0.2, "landmark_count": 16},
    "home": {"base": 0xb8774f, "accent": 0xffd9a0, "glow": 0xffc27a, "ring": None, "landmarks": ["workshop", "dome"], "roughness": 0.3, "landmark_count": 16},
    "automation": {"base": 0xd9533f, "accent": 0xffb199, "glow": 0xff8a6e, "ring": 0xffb199, "landmarks": ["block", "pylon"], "roughness": 0.35, "landmark_count": 16},
    "media": {"base": 0x5a3a7a, "accent": 0xe4b8ff, "glow": 0xc58cff, "ring": None, "landmarks": ["dome", "spire"], "roughness": 0.25, "landmark_count": 10},
    "security": {"base": 0x2d4a6a, "accent": 0xff6a4a, "glow": 0x7fb0ff, "ring": 0x6c7b8a, "landmarks": ["dish", "tower"], "roughness": 0.3, "landmark_count": 12},
    "knowledge": {"base": 0xcdbf9a, "accent": 0xfff6dc, "glow": 0xffefb8, "ring": None, "landmarks": ["prism", "block"], "roughness": 0.2, "landmark_count": 14},
    "notifications": {"base": 0x7a6a9a, "accent": 0xffe08a, "glow": 0xffe08a, "ring": None, "landmarks": ["spire"], "roughness": 0.2, "landmark_count": 8},
    "business": {"base": 0x3a6f6a, "accent": 0xe8d5a0, "glow": 0x9fe0d0, "ring": 0xe8d5a0, "landmarks": ["block", "dome"], "roughness": 0.2, "landmark_count": 12},
    "project": {"base": 0x6b6f7a, "accent": 0xd8dce6, "glow": 0xaab4c8, "ring": None, "landmarks": ["block"], "roughness": 0.4, "landmark_count": 5},
    "service": {"base": 0x55606f, "accent": 0xaee0ff, "glow": 0x8fc8ff, "ring": None, "landmarks": ["pylon"], "roughness": 0.35, "landmark_count": 4},
    "planned": {"base": 0x39414f, "accent": 0x6b7686, "glow": 0x6b7686, "ring": None, "landmarks": [], "roughness": 0.1, "landmark_count": 0},
}

# Surface materials. Stylised, matte, vertex-colour driven so the glTF stays small and needs no textures.
MATERIALS = {
    "surface": {"metallic": 0.0, "roughness": 0.85},
    "building": {"metallic": 0.1, "roughness": 0.6},
    "emissive_window": {"emission_strength": 3.0},
    "metal": {"metallic": 0.3, "roughness": 0.45},
    "ring": {"metallic": 0.0, "roughness": 0.9, "alpha": 0.7},
    "atmosphere": {"alpha": 0.25, "emission_strength": 1.2},
}

# Soft key and rim light, as used in the renders and mirrored by the three.js scene.
LIGHTING_RIG = {
    "key": {"type": "SUN", "energy": 3.5, "colour": 0xFFF0D8, "rotation_deg": (55.0, 0.0, -35.0)},
    "rim": {"type": "SUN", "energy": 1.6, "colour": 0x7FB0FF, "rotation_deg": (-20.0, 180.0, 0.0)},
    "fill": {"type": "WORLD", "colour": 0x05070F, "strength": 0.9},
}

# Camera presets for hero renders and thumbnails. Distances are in multiples of the planet radius.
CAMERA_PRESETS = {
    "hero": {"lens_mm": 50.0, "distance": 4.6, "elevation_deg": 18.0, "azimuth_deg": 35.0},
    "thumbnail": {"lens_mm": 50.0, "distance": 4.2, "elevation_deg": 12.0, "azimuth_deg": 20.0},
    "system": {"lens_mm": 35.0, "distance": 60.0, "elevation_deg": 55.0, "azimuth_deg": 0.0},
}

# Level of detail. Ratios are the Decimate modifier's collapse ratio; faces are rough targets for the Unit-radius planet.
LOD = {
    "LOD0": {"ico_subdivisions": 5, "decimate_ratio": 1.0, "max_landmarks_factor": 1.0},
    "LOD1": {"ico_subdivisions": 5, "decimate_ratio": 0.4, "max_landmarks_factor": 0.5},
    "LOD2": {"ico_subdivisions": 5, "decimate_ratio": 0.12, "max_landmarks_factor": 0.0},
}

EXPORT = {
    "format": "GLB",
    "output_dir": "art/universe/export",
    "draco": False,  # keep plain so three.js needs no decoder
    "apply_modifiers": True,
    "yup": True,
}

# Which worlds get which generator. Matches the scene graph's styles.
PLANETS = ["claude", "chatgpt", "gemini", "grok", "qwen", "meta", "machine", "cloud", "network", "energy", "home", "automation", "media", "security", "knowledge", "notifications", "business"]
MOONS = ["codex"]
STATIONS = ["ozo", "sys"]

# Agent spacecraft (gen_ships.py). One original silhouette per agent. Colours are 0xRRGGBB. Mirrored in
# src/lib/mission/universe/art.ts (SHIP_STYLES); a test keeps the two in step. `scale` is the size in the scene relative to
# the default ship; `home` is the node the ship docks at.
SHIPS = {
    "ozo": {"label": "Ozo", "home": "agent:ozo", "hull": 0x2a52c8, "trim": 0xf4f7fc, "accent": 0xffd479, "dark": 0x1a2238, "glow": 0xffe2a8, "scale": 1.0},
    "claude": {"label": "Claude", "home": "agent:claude", "hull": 0xc4693d, "trim": 0xf1e3c8, "accent": 0xf2b05e, "dark": 0x3a2a22, "glow": 0xffa860, "scale": 1.1},
    "chatgpt": {"label": "ChatGPT", "home": "agent:chatgpt", "hull": 0x1c8f6b, "trim": 0xf2f7f4, "accent": 0x5cf0b8, "dark": 0x2a2f33, "glow": 0x5cf0b8, "scale": 1.0},
    "codex": {"label": "Codex", "home": "moon:codex", "hull": 0x8aa59a, "trim": 0xe6eeea, "accent": 0x38d49a, "dark": 0x2a2f33, "glow": 0x7af0c4, "scale": 0.7},
    "gemini": {"label": "Gemini", "home": "agent:gemini", "hull": 0x4a63e8, "trim": 0xdfe8ff, "accent": 0xb48cff, "dark": 0x1c2350, "glow": 0x8fb4ff, "scale": 1.05},
    "grok": {"label": "Grok", "home": "agent:grok", "hull": 0x15171b, "trim": 0xf2f4f7, "accent": 0xc9ced6, "dark": 0x08090b, "glow": 0x9aa3b0, "scale": 1.05},
    "qwen": {"label": "Qwen", "home": "agent:qwen", "hull": 0x5a2fbf, "trim": 0xd9d4f2, "accent": 0x2ec8ff, "dark": 0x1a1530, "glow": 0x6fa8ff, "scale": 1.1},
    "meta": {"label": "Meta", "home": "agent:meta", "hull": 0x2f7fe0, "trim": 0xcfe6ff, "accent": 0x2fd6c4, "dark": 0x16294a, "glow": 0x7fc0ff, "scale": 1.0},
    "sys": {"label": "Sys", "home": "agent:sys", "hull": 0x24402f, "trim": 0xc2cad2, "accent": 0xff6a4a, "dark": 0x161c1a, "glow": 0xff8a6a, "scale": 1.0},
}
SHIP_TRIS = {"LOD0": 3000, "LOD1": 800}
