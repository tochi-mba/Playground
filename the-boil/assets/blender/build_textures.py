"""
Procedural seamless PBR texture generator for THE BOIL.
Runs inside Blender 5.3 headless Python (NumPy 2.x + Blender PNG writer):
  blender --background --factory-startup --python assets/blender/build_textures.py

Outputs deterministic, tileable PBR maps into client/public/textures/:
  - sand_albedo.png, sand_normal.png, sand_roughness.png (1024x1024)
  - turtle_normal.png, turtle_roughness.png (512x512)
  - foam_lace.png (512x512)
  - driftwood_albedo.png, driftwood_normal.png, driftwood_roughness.png (512x512)
  - rock_albedo.png, rock_normal.png, rock_roughness.png (512x512)
  - eggshell_albedo.png, eggshell_normal.png, eggshell_transmittance.png (512x512)
  - particle_sand.png (128x128), particle_mist.png (128x128), shadow_gull.png (256x256)
"""

import os
import math
import numpy as np
import bpy

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, "..", "..", "client", "public", "textures"))
os.makedirs(OUT_DIR, exist_ok=True)


def save_png(filepath, arr, is_data=False):
    """Save HxWx3 or HxWx4 float32 [0..1] array cleanly as PNG via Blender."""
    h, w = arr.shape[:2]
    if arr.ndim == 2:
        rgba = np.stack([arr, arr, arr, np.ones_like(arr)], axis=-1)
    elif arr.shape[2] == 3:
        rgba = np.concatenate([arr, np.ones((h, w, 1), dtype=np.float32)], axis=-1)
    else:
        rgba = arr.astype(np.float32)

    rgba = np.clip(rgba, 0.0, 1.0)
    # Flip vertically because Blender image pixels start bottom-left
    flipped = np.ascontiguousarray(rgba[::-1, :, :], dtype=np.float32)

    img = bpy.data.images.new(os.path.basename(filepath), width=w, height=h, alpha=(arr.ndim == 3 and arr.shape[2] == 4))
    if is_data:
        img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(flipped.ravel())
    img.filepath_raw = filepath
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)
    print(f"  wrote {os.path.basename(filepath)} ({w}x{h})")


def periodic_value_noise(size, freq_x, freq_y, seed):
    """Smooth periodic 2D value noise via bilinear quintic interpolation."""
    rng = np.random.default_rng(seed)
    grid = rng.random((freq_y, freq_x), dtype=np.float32)

    y = np.linspace(0.0, freq_y, size, endpoint=False, dtype=np.float32)
    x = np.linspace(0.0, freq_x, size, endpoint=False, dtype=np.float32)
    ix = np.floor(x).astype(np.int32)
    iy = np.floor(y).astype(np.int32)
    fx = x - ix
    fy = y - iy
    # Quintic smoothstep
    ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0)

    ix0 = ix % freq_x
    ix1 = (ix + 1) % freq_x
    iy0 = iy % freq_y
    iy1 = (iy + 1) % freq_y

    c00 = grid[iy0[:, None], ix0[None, :]]
    c10 = grid[iy0[:, None], ix1[None, :]]
    c01 = grid[iy1[:, None], ix0[None, :]]
    c11 = grid[iy1[:, None], ix1[None, :]]

    nx0 = c00 + (c10 - c00) * ux[None, :]
    nx1 = c01 + (c11 - c01) * ux[None, :]
    return nx0 + (nx1 - nx0) * uy[:, None]


def periodic_fbm(size, base_freq, octaves, seed, persistence=0.52, aspect_x=1.0, aspect_y=1.0):
    acc = np.zeros((size, size), dtype=np.float32)
    amp = 1.0
    norm = 0.0
    for o in range(octaves):
        fx = max(2, int(round(base_freq * (2 ** o) * aspect_x)))
        fy = max(2, int(round(base_freq * (2 ** o) * aspect_y)))
        acc += periodic_value_noise(size, fx, fy, seed + o * 97) * amp
        norm += amp
        amp *= persistence
    return acc / norm


def periodic_voronoi(size, cells_x, cells_y, seed, jitter=0.82):
    """Fast vectorized periodic Worley/Voronoi returning (F1, F2, cell_id)."""
    rng = np.random.default_rng(seed)
    pts_x = (np.arange(cells_x, dtype=np.float32)[None, :] + 0.5 + (rng.random((cells_y, cells_x), dtype=np.float32) - 0.5) * jitter)
    pts_y = (np.arange(cells_y, dtype=np.float32)[:, None] + 0.5 + (rng.random((cells_y, cells_x), dtype=np.float32) - 0.5) * jitter)
    cell_val = rng.random((cells_y, cells_x), dtype=np.float32)

    gy = np.linspace(0.0, cells_y, size, endpoint=False, dtype=np.float32)[:, None]
    gx = np.linspace(0.0, cells_x, size, endpoint=False, dtype=np.float32)[None, :]
    ix = np.floor(gx).astype(np.int32)
    iy = np.floor(gy).astype(np.int32)

    f1 = np.full((size, size), 1e9, dtype=np.float32)
    f2 = np.full((size, size), 1e9, dtype=np.float32)
    cid = np.zeros((size, size), dtype=np.float32)

    for dy in (-1, 0, 1):
        ny = (iy + dy) % cells_y
        off_y = (iy + dy - ny).astype(np.float32)
        for dx in (-1, 0, 1):
            nx = (ix + dx) % cells_x
            off_x = (ix + dx - nx).astype(np.float32)
            px = pts_x[ny, nx] + off_x
            py = pts_y[ny, nx] + off_y
            d = np.hypot(gx - px, gy - py)

            closer1 = d < f1
            f2 = np.where(closer1, f1, np.minimum(f2, d))
            f1 = np.where(closer1, d, f1)
            cid = np.where(closer1, cell_val[ny, nx], cid)

    return f1, f2, cid


def height_to_normal(h, strength=4.0):
    """Convert periodic heightfield [0..1] to OpenGL tangent-space normal map [0..1]."""
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 0.5 * strength
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * 0.5 * strength
    # In image coords row increases downward; OpenGL tangent +Y points upward -> +dy
    nx = -dx
    ny = dy
    nz = np.ones_like(h, dtype=np.float32)
    inv = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    n = np.stack([nx * inv * 0.5 + 0.5, ny * inv * 0.5 + 0.5, nz * inv * 0.5 + 0.5], axis=-1)
    return np.clip(n, 0.0, 1.0)


def generate_sand_pack():
    print("Generating Coastal Sand PBR pack (1024x1024)...")
    S = 1024
    rng = np.random.default_rng(4201)

    u = np.linspace(0.0, 1.0, S, endpoint=False, dtype=np.float32)[None, :]
    v = np.linspace(0.0, 1.0, S, endpoint=False, dtype=np.float32)[:, None]

    # 1) Organic asymmetric wind-blown aeolian ripples with natural bifurcation
    warp1 = periodic_fbm(S, 3, 4, 101, 0.55)
    warp2 = periodic_fbm(S, 6, 3, 202, 0.50)
    # 7 primary ripples across tile, organically warped so they weave & fork
    phase_a = (v * 7.0 + (warp1 - 0.5) * 1.45 + np.sin(u * 2.0 * math.pi * 2.0) * 0.22) * 2.0 * math.pi
    # Asymmetric profile: gentler windward rise, sharper leeward drop
    rip_a = 0.5 + 0.38 * np.sin(phase_a) + 0.12 * np.sin(2.0 * phase_a - 0.75)

    # Secondary subtle cross-ripple interference (breaks uniform zebra pattern!)
    phase_b = (v * 11.0 + u * 2.0 + (warp2 - 0.5) * 2.1) * 2.0 * math.pi
    rip_b = 0.5 + 0.42 * np.sin(phase_b) + 0.08 * np.sin(2.0 * phase_b - 0.5)
    blend_mask = np.clip(periodic_fbm(S, 2, 3, 303, 0.55) * 1.4 - 0.2, 0.0, 1.0)
    ripples = rip_a * (1.0 - blend_mask * 0.45) + rip_b * (blend_mask * 0.45)

    # 2) Multi-scale real coastal sand grains (quartz crystals + fine feldspar + shell grit)
    fine_grain = rng.random((S, S), dtype=np.float32)
    med_grain = periodic_value_noise(S, 256, 256, 404)
    coarse_grit = periodic_value_noise(S, 128, 128, 505)
    # Occasional tiny crushed shell / pebble flecks
    f1_peb, _, cid_peb = periodic_voronoi(S, 42, 42, 606, jitter=0.92)
    pebble_mask = np.clip((0.18 - f1_peb) / 0.18, 0.0, 1.0) * (cid_peb > 0.72).astype(np.float32)

    macro_tone = periodic_fbm(S, 4, 4, 707, 0.52)

    # Combined heightfield for tangent-space normal map
    height = (
        ripples * 0.46
        + macro_tone * 0.14
        + coarse_grit * 0.12
        + med_grain * 0.15
        + fine_grain * 0.13
        + pebble_mask * 0.22
    )
    normal = height_to_normal(height, strength=7.5)

    # Neutral warm-ivory coastal sand albedo (tinted cleanly per biome in shader!)
    # Base around ~0.82 luminance so biome color multiply behaves accurately
    base = np.zeros((S, S, 3), dtype=np.float32)
    # Slight warm/cool mineral variation across individual grains
    mineral_warm = (med_grain - 0.5) * 0.11 + (fine_grain - 0.5) * 0.10
    dark_specks = (rng.random((S, S), dtype=np.float32) > 0.962).astype(np.float32) * 0.24
    shell_ivory = pebble_mask * 0.16
    # Subtle cavity AO in ripple troughs
    ripple_ao = 0.90 + ripples * 0.14

    base[..., 0] = (0.85 + mineral_warm + (macro_tone - 0.5) * 0.08 + shell_ivory - dark_specks) * ripple_ao
    base[..., 1] = (0.82 + mineral_warm * 0.92 + (macro_tone - 0.5) * 0.07 + shell_ivory * 0.95 - dark_specks) * ripple_ao
    base[..., 2] = (0.76 + mineral_warm * 0.78 + (macro_tone - 0.5) * 0.05 + shell_ivory * 0.85 - dark_specks * 0.9) * ripple_ao

    # Matte powdery dry sand roughness (0.80..0.96), with tiny sharper quartz facets (~0.52)
    quartz_facets = (fine_grain > 0.955).astype(np.float32)
    rough = 0.88 - (med_grain - 0.5) * 0.10 - ripples * 0.04 - quartz_facets * 0.34 - pebble_mask * 0.12
    rough = np.clip(rough, 0.48, 0.97)

    save_png(os.path.join(OUT_DIR, "sand_albedo.png"), base, is_data=False)
    save_png(os.path.join(OUT_DIR, "sand_normal.png"), normal, is_data=True)
    save_png(os.path.join(OUT_DIR, "sand_roughness.png"), rough, is_data=True)


def generate_turtle_detail_pack():
    print("Generating Turtle Keratin & Reptile Scale PBR pack (512x512)...")
    S = 512
    # Multi-scale Voronoi reptile scales + keratin growth striation micro-bumps
    f1_a, f2_a, cid_a = periodic_voronoi(S, 36, 36, 1101, jitter=0.80)
    f1_b, f2_b, _ = periodic_voronoi(S, 76, 76, 1102, jitter=0.85)

    edge_a = np.clip((f2_a - f1_a) * 5.2, 0.0, 1.0)
    edge_b = np.clip((f2_b - f1_b) * 4.5, 0.0, 1.0)
    dome_a = np.sqrt(np.clip(1.0 - np.clip(f1_a * 1.35, 0.0, 1.0) ** 2, 0.0, 1.0)) * edge_a
    dome_b = np.sqrt(np.clip(1.0 - np.clip(f1_b * 1.4, 0.0, 1.0) ** 2, 0.0, 1.0)) * edge_b

    fine = periodic_fbm(S, 16, 4, 1103, 0.55)
    # Subtle concentric keratin growth rings inside scales
    rings = 0.5 + 0.5 * np.sin(f1_a * 28.0 + fine * 3.0)

    h = dome_a * 0.52 + dome_b * 0.24 + rings * 0.08 * edge_a + fine * 0.16
    normal = height_to_normal(h, strength=5.8)

    # Suture grooves are matte (0.82), raised keratin scale crowns are smoother leathery (0.44..0.58)
    rough = 0.80 - dome_a * 0.28 - dome_b * 0.10 + (cid_a - 0.5) * 0.08
    rough = np.clip(rough, 0.38, 0.88)

    save_png(os.path.join(OUT_DIR, "turtle_normal.png"), normal, is_data=True)
    save_png(os.path.join(OUT_DIR, "turtle_roughness.png"), rough, is_data=True)


def generate_foam_lace():
    print("Generating Cellular Surf Foam Lace (512x512)...")
    S = 512
    f1_l, f2_l, _ = periodic_voronoi(S, 14, 14, 2101, jitter=0.88)
    f1_m, f2_m, _ = periodic_voronoi(S, 30, 30, 2102, jitter=0.88)
    f1_s, f2_s, _ = periodic_voronoi(S, 64, 64, 2103, jitter=0.90)
    warp = periodic_fbm(S, 8, 4, 2104, 0.55)

    # Sharp thin foam bubble web along cell borders (f2 - f1 near 0)
    web_l = np.exp(-((f2_l - f1_l) * 9.5) ** 1.6)
    web_m = np.exp(-((f2_m - f1_m) * 8.0) ** 1.5)
    web_s = np.exp(-((f2_s - f1_s) * 7.5) ** 1.4)

    # Combine with foamy density patches
    foam = np.clip(web_l * 0.72 + web_m * 0.52 + web_s * 0.28, 0.0, 1.0)
    foam = np.clip(foam * (0.55 + warp * 0.65) + np.maximum(0.0, warp - 0.68) * 1.2, 0.0, 1.0)
    # R: main lace mask, G: fine froth, B: large cell web
    out = np.stack([foam, np.clip(web_m * 0.7 + web_s * 0.5, 0, 1), web_l], axis=-1)
    save_png(os.path.join(OUT_DIR, "foam_lace.png"), out, is_data=True)


def generate_driftwood_pack():
    print("Generating Weathered Driftwood PBR pack (512x512)...")
    S = 512
    u = np.linspace(0.0, 1.0, S, endpoint=False, dtype=np.float32)[None, :]
    v = np.linspace(0.0, 1.0, S, endpoint=False, dtype=np.float32)[:, None]

    # Anisotropic twisted woodgrain fibers along U
    twist = periodic_fbm(S, 4, 3, 3101, 0.55, aspect_x=0.5, aspect_y=2.0)
    fibers = periodic_fbm(S, 4, 5, 3102, 0.58, aspect_x=0.5, aspect_y=6.0)
    fine_str = periodic_fbm(S, 12, 4, 3103, 0.55, aspect_x=1.0, aspect_y=12.0)

    ring_wave = 0.5 + 0.5 * np.sin((v * 14.0 + (twist - 0.5) * 2.4 + fibers * 1.8) * 2.0 * math.pi)
    # Deep longitudinal sun-cracks
    cracks = np.clip((0.16 - np.abs(fibers - 0.5)) / 0.16, 0.0, 1.0) ** 3.0 * (ring_wave < 0.38)

    h = fibers * 0.45 + ring_wave * 0.25 + fine_str * 0.30 - cracks * 0.55
    normal = height_to_normal(h, strength=8.5)

    # Sun-bleached silver-taupe coastal driftwood (NOT pitch black!)
    col = np.zeros((S, S, 3), dtype=np.float32)
    bleach = np.clip(0.55 + ring_wave * 0.28 + (fine_str - 0.5) * 0.20 - cracks * 0.45, 0.15, 0.92)
    col[..., 0] = bleach * 0.62
    col[..., 1] = bleach * 0.57
    col[..., 2] = bleach * 0.50

    rough = np.clip(0.84 + cracks * 0.13 + (1.0 - ring_wave) * 0.08, 0.78, 0.98)

    save_png(os.path.join(OUT_DIR, "driftwood_albedo.png"), col, is_data=False)
    save_png(os.path.join(OUT_DIR, "driftwood_normal.png"), normal, is_data=True)
    save_png(os.path.join(OUT_DIR, "driftwood_roughness.png"), rough, is_data=True)


def generate_rock_pack():
    print("Generating Coastal Rock PBR pack (512x512)...")
    S = 512
    f1, f2, cid = periodic_voronoi(S, 10, 10, 4101, jitter=0.85)
    fbm_l = periodic_fbm(S, 6, 5, 4102, 0.56)
    fbm_s = periodic_fbm(S, 24, 4, 4103, 0.55)
    # Marine erosion pits
    f1_pit, _, _ = periodic_voronoi(S, 38, 38, 4104, jitter=0.92)
    pits = np.clip((0.18 - f1_pit) / 0.18, 0.0, 1.0) ** 2.0

    strata = np.clip((f2 - f1) * 3.5, 0.0, 1.0)
    h = fbm_l * 0.52 + strata * 0.25 + fbm_s * 0.23 - pits * 0.28
    normal = height_to_normal(h, strength=9.5)

    # Neutral weathered coastal limestone/basalt (biome-tinted in shader/material)
    val = 0.42 + fbm_l * 0.26 + (cid - 0.5) * 0.10 - pits * 0.18 + strata * 0.08
    # Occasional pale salt/barnacle flecks
    barnacles = (f1_pit < 0.08).astype(np.float32) * (fbm_l > 0.52).astype(np.float32) * 0.24
    col = np.stack([
        np.clip(val * 1.03 + barnacles, 0.12, 0.92),
        np.clip(val * 1.00 + barnacles * 0.98, 0.12, 0.92),
        np.clip(val * 0.96 + barnacles * 0.92, 0.12, 0.92),
    ], axis=-1)
    rough = np.clip(0.82 + pits * 0.14 - strata * 0.08 + (fbm_s - 0.5) * 0.12, 0.68, 0.97)

    save_png(os.path.join(OUT_DIR, "rock_albedo.png"), col, is_data=False)
    save_png(os.path.join(OUT_DIR, "rock_normal.png"), normal, is_data=True)
    save_png(os.path.join(OUT_DIR, "rock_roughness.png"), rough, is_data=True)


def generate_eggshell_pack():
    print("Generating Leathery Turtle Eggshell PBR pack (512x512)...")
    S = 512
    # Soft leathery sea-turtle eggshell: subtle dimples, parchment creases, fibrous veins & clinging sand grains
    creases = periodic_fbm(S, 5, 4, 5101, 0.56)
    dimples = periodic_fbm(S, 14, 4, 5102, 0.52)
    f1_v, f2_v, _ = periodic_voronoi(S, 9, 9, 5103, jitter=0.90)
    veins = np.exp(-((f2_v - f1_v) * 14.0) ** 1.4)
    # Fine clinging nest sand flecks
    rng = np.random.default_rng(5104)
    sand_clump_mask = np.clip((periodic_fbm(S, 6, 3, 5105, 0.55) - 0.45) * 2.4, 0.0, 1.0)
    sand_flecks = (rng.random((S, S), dtype=np.float32) > 0.84).astype(np.float32) * sand_clump_mask

    h = creases * 0.45 + dimples * 0.35 - veins * 0.08 + sand_flecks * 0.25
    normal = height_to_normal(h, strength=5.5)

    # Warm translucent ivory-parchment with sandy smudges
    col = np.zeros((S, S, 3), dtype=np.float32)
    col[..., 0] = 0.88 - creases * 0.12 - veins * 0.06 - sand_flecks * 0.14
    col[..., 1] = 0.83 - creases * 0.13 - veins * 0.09 - sand_flecks * 0.16
    col[..., 2] = 0.72 - creases * 0.14 - veins * 0.12 - sand_flecks * 0.20

    # Transmittance: thinner glowing membrane areas vs opaque sand clumps & thick creases
    trans = np.clip(0.72 + (1.0 - creases) * 0.22 + veins * 0.18 - sand_flecks * 0.55 - sand_clump_mask * 0.25, 0.12, 1.0)

    save_png(os.path.join(OUT_DIR, "eggshell_albedo.png"), col, is_data=False)
    save_png(os.path.join(OUT_DIR, "eggshell_normal.png"), normal, is_data=True)
    save_png(os.path.join(OUT_DIR, "eggshell_transmittance.png"), trans, is_data=True)


def generate_sprites():
    print("Generating Soft Particle Sprites & Gull Shadow Decal...")
    # 1) Soft irregular sand-clump sprite (128x128 RGBA)
    S = 128
    y, x = np.mgrid[-1:1:complex(S), -1:1:complex(S)].astype(np.float32)
    r = np.hypot(x, y)
    ang = np.arctan2(y, x)
    wobble = 0.78 + 0.14 * np.sin(ang * 3.0 + 0.6) + 0.08 * np.cos(ang * 5.0 - 0.4)
    grain_alpha = np.clip(1.0 - (r / wobble) ** 2.2, 0.0, 1.0)
    grain_shade = 0.78 + 0.22 * np.clip(1.0 - np.hypot(x + 0.22, y + 0.25), 0.0, 1.0)
    sand_sprite = np.stack([grain_shade, grain_shade * 0.96, grain_shade * 0.88, grain_alpha], axis=-1)
    save_png(os.path.join(OUT_DIR, "particle_sand.png"), sand_sprite, is_data=False)

    # 2) Wispy Gaussian sea-spray mist puff (128x128 RGBA)
    mist_n = periodic_fbm(S, 4, 3, 6101, 0.55)
    mist_a = np.exp(-(r * r) * 3.8) * np.clip(0.55 + mist_n * 0.65, 0.0, 1.0)
    mist_a = np.where(r > 0.96, 0.0, mist_a)
    mist_sprite = np.stack([np.ones_like(mist_a), np.ones_like(mist_a), np.ones_like(mist_a), np.clip(mist_a, 0, 1)], axis=-1)
    save_png(os.path.join(OUT_DIR, "particle_mist.png"), mist_sprite, is_data=False)

    # 3) Soft feathered gull-silhouette shadow decal (256x256 RGBA, head at +Z / gy=+1 so shadow flies HEAD-FIRST!)
    G = 256
    gy_raw, gx = np.mgrid[-1:1:complex(G), -1:1:complex(G)].astype(np.float32)
    gy = -gy_raw  # flip so head points along Three.js +Z when mapped onto PlaneGeometry.rotateX(-PI/2)!
    # Body oval (along gy = forward/back)
    body = np.exp(-((gx / 0.13) ** 2 + ((gy + 0.04) / 0.40) ** 2) * 2.2)
    # Swept gull wings curving slightly back toward tips
    ax = np.abs(gx)
    wing_center_y = -0.08 + 0.24 * (ax ** 1.35) - 0.14 * np.exp(-((ax - 0.22) / 0.18) ** 2)
    wing_chord = np.clip(0.18 * (1.0 - ax * 0.72), 0.03, 0.20)
    wings = np.exp(-(((gy - wing_center_y) / wing_chord) ** 2) * 2.6) * np.clip((0.92 - ax) / 0.14, 0.0, 1.0)
    # Fanned tail wedge
    tail = np.exp(-((gx / (0.12 + np.maximum(0.0, gy - 0.22) * 0.42)) ** 2 + ((gy - 0.42) / 0.18) ** 2) * 2.5)
    sil = np.clip(np.maximum.reduce([body, wings, tail]), 0.0, 1.0)
    # Soft penumbra blur via simple separable box passes
    for _ in range(4):
        sil = (np.roll(sil, 1, 0) + sil + np.roll(sil, -1, 0)) / 3.0
        sil = (np.roll(sil, 1, 1) + sil + np.roll(sil, -1, 1)) / 3.0
    sil = np.where((np.abs(gx) > 0.96) | (np.abs(gy) > 0.96), 0.0, sil)
    gull_tex = np.stack([np.zeros_like(sil), np.zeros_like(sil), np.zeros_like(sil), np.clip(sil * 0.85, 0, 1)], axis=-1)
    save_png(os.path.join(OUT_DIR, "shadow_gull.png"), gull_tex, is_data=False)


def main():
    print(f"Writing textures to {OUT_DIR}")
    generate_sand_pack()
    generate_turtle_detail_pack()
    generate_foam_lace()
    generate_driftwood_pack()
    generate_rock_pack()
    generate_eggshell_pack()
    generate_sprites()
    print("All PBR textures generated successfully.")


if __name__ == "__main__":
    main()
