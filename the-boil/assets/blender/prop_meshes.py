"""
Sculpted coastal environment prop Blender .glb builders:
Driftwood, Coastal Rock, Eggshell Cup, Boardwalk Lantern Post, Seaweed Clump, Coastal Beach Mine.
"""

import math
import bmesh
from mesh_utils import (
    build_lofted_tube,
    clear_scene,
    col4,
    create_mesh_object,
    export_glb,
    make_pbr_material,
    merge_part_data,
    organic_noise,
)


def build_driftwood():
    print("Building Weathered Driftwood Log (driftwood.glb)...")
    clear_scene()
    mat = make_pbr_material("DriftwoodMat", roughness=0.90, metallic=0.0, use_vertex_color=True)
    parts = []

    def trunk_r(u, v):
        x = -0.5 + u
        bend_z = math.sin(u * math.pi * 1.4) * 0.08
        bend_y = math.sin(u * math.pi) * 0.10
        rad = 0.85 + 0.35 * ((1.0 - u) ** 2.2) - 0.18 * (u ** 1.8)
        ang = v * 2.0 * math.pi
        flute = 0.12 * math.sin(ang * 5.0 + u * 4.5) + 0.07 * math.cos(ang * 9.0 - u * 7.0)
        knot = 0.14 * math.exp(-(((u - 0.34) / 0.08) ** 2 + ((ang - 1.1) / 0.6) ** 2))
        r = rad * (1.0 + flute + knot)
        return (x, bend_y + math.sin(ang) * r, bend_z + math.cos(ang) * r)

    def wood_col(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        n = organic_noise(p[0] * 8.0, p[1] * 2.0, p[2] * 2.0)
        bleach = 0.56 + max(0.0, sa) * 0.22 + n * 0.06
        return col4(bleach * 0.72, bleach * 0.67, bleach * 0.59)

    parts.append(build_lofted_tube(trunk_r, 20, 16, uv_scale=(2.5, 1.5), color_fn=wood_col))

    for bx, bz_dir, by_dir, b_rad in ((-0.16, 0.22, 1.35, 0.38), (0.24, -0.24, 1.15, 0.30)):
        def stub_r(u, v, bx=bx, bzd=bz_dir, byd=by_dir, br=b_rad):
            x = bx + u * 0.18 * (1.0 if bx > 0 else -1.0)
            y = 0.2 + u * byd
            z = u * bzd * 4.5
            r = br * max(0.22, 1.0 - u * 0.72)
            ang = v * 2.0 * math.pi
            return (x + math.cos(ang) * r * 0.18, y + math.sin(ang) * r * 0.7, z + math.cos(ang) * r)

        parts.append(build_lofted_tube(stub_r, 6, 8, uv_scale=(1.0, 1.0), color_fn=wood_col))

    obj = create_mesh_object("Driftwood", *merge_part_data(parts), material=mat, pivot_three=(0.0, 0.0, 0.0))
    export_glb("driftwood.glb", [obj])


def build_rock():
    print("Building Eroded Coastal Rock (rock_coastal.glb)...")
    clear_scene()
    mat = make_pbr_material("RockMat", roughness=0.86, metallic=0.04, use_vertex_color=True)

    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.0)
    verts_t, uv0, vcols = [], [], []
    for v in bm.verts:
        x, y, z = v.co.x, v.co.y, v.co.z
        if y < -0.25:
            y = -0.25 + (y + 0.25) * 0.45
        strata = 0.08 * math.sin(y * 7.5 + organic_noise(x * 2.0, y * 2.0, z * 2.0) * 1.4)
        crag = 0.22 * organic_noise(x * 1.6, y * 1.6, z * 1.6) + 0.11 * abs(organic_noise(x * 3.8, y * 3.2, z * 3.8))
        scale = 0.88 + crag + strata
        rx, ry, rz = x * scale, y * scale, z * scale
        verts_t.append((rx, ry, rz))
        u_coord = 0.5 + math.atan2(rz, rx) / (2.0 * math.pi)
        v_coord = 0.5 - math.asin(max(-1.0, min(1.0, ry / max(0.01, math.hypot(rx, ry, rz))))) / math.pi
        uv0.append((u_coord * 2.0, v_coord * 2.0))
        wet_base = max(0.0, min(1.0, (ry + 0.45) / 1.15))
        tone = 0.28 + wet_base * 0.24 + crag * 0.25
        vcols.append(col4(tone * 1.03, tone * 1.00, tone * 0.96))

    faces = [tuple(v.index for v in f.verts) for f in bm.faces]
    bm.free()

    obj = create_mesh_object("CoastalRock", verts_t, faces, uv0=uv0, vcolors=vcols, material=mat, pivot_three=(0.0, 0.0, 0.0))
    export_glb("rock_coastal.glb", [obj])


def build_eggshell_half():
    print("Building Torn Leathery Eggshell Cup (eggshell_half.glb)...")
    clear_scene()
    mat = make_pbr_material("EggshellMat", roughness=0.76, metallic=0.0, use_vertex_color=True)

    n_u, n_v = 10, 20
    verts, faces, uv0, vcols = [], [], [], []
    for iu in range(n_u + 1):
        u = iu / n_u
        for iv in range(n_v):
            v = iv / n_v
            ang = v * 2.0 * math.pi
            jag = 0.14 * math.sin(ang * 5.0 + 0.4) + 0.09 * math.cos(ang * 9.0 - 0.8) + 0.06 * math.sin(ang * 13.0)
            max_phi = math.pi * (0.58 + jag)
            phi = u * max_phi
            r = 2.25 * (1.0 + 0.05 * math.sin(ang * 3.0 + u * 4.0) - 0.06 * (u ** 2))
            x = math.sin(phi) * math.cos(ang) * r
            z = math.sin(phi) * math.sin(ang) * r
            y = (1.0 - math.cos(phi)) * r * 0.82
            verts.append((x, y, z))
            uv0.append((v * 2.0, u))
            sand_dust = max(0.0, 1.0 - u * 1.5) * 0.10
            vcols.append(col4(0.88 - sand_dust, 0.83 - sand_dust, 0.72 - sand_dust * 1.1))

    for iu in range(n_u):
        r0, r1 = iu * n_v, (iu + 1) * n_v
        for iv in range(n_v):
            iv2 = (iv + 1) % n_v
            faces.append((r0 + iv, r1 + iv, r1 + iv2, r0 + iv2))

    obj = create_mesh_object("EggshellHalf", verts, faces, uv0=uv0, vcolors=vcols, material=mat, pivot_three=(0.0, 0.0, 0.0))
    export_glb("eggshell_half.glb", [obj])


def build_lantern_post():
    print("Building Coastal Boardwalk Lantern Post (lantern_post.glb)...")
    clear_scene()
    wood_mat = make_pbr_material("LanternWoodMat", roughness=0.90, metallic=0.0, use_vertex_color=True)
    iron_mat = make_pbr_material("LanternIronMat", roughness=0.45, metallic=0.72, use_vertex_color=True)

    def post_r(u, v):
        y = u * 94.0
        r = 3.5 - u * 0.8 + 0.14 * math.sin(u * 18.0 + v * 12.0)
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * r, y, math.sin(ang) * r)

    def arm_r(u, v):
        z = u * 16.0
        y = 86.0 + math.sin(u * math.pi * 0.5) * 4.5
        r = 1.65 * (1.0 - u * 0.30)
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * r, y + math.sin(ang) * r, z)

    timber = create_mesh_object(
        "TimberPost",
        *merge_part_data([
            build_lofted_tube(post_r, 12, 8, color_fn=lambda u, v, p: col4(0.32 + u * 0.06, 0.27 + u * 0.05, 0.22 + u * 0.04)),
            build_lofted_tube(arm_r, 6, 8, color_fn=lambda u, v, p: col4(0.30, 0.25, 0.20)),
        ]),
        material=wood_mat,
        pivot_three=(0.0, 0.0, 0.0),
    )

    hood_parts = []

    def hood_r(u, v):
        y = 90.0 - u * 6.0
        r = 1.2 + math.pow(u, 0.72) * 8.2
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * r, y, 14.0 + math.sin(ang) * r)
    hood_parts.append(build_lofted_tube(hood_r, 6, 12, color_fn=lambda u, v, p: col4(0.16, 0.14, 0.12)))

    def base_ring(u, v):
        y = 75.5 + u * 2.2
        r = 5.4 - u * 0.6
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * r, y, 14.0 + math.sin(ang) * r)
    hood_parts.append(build_lofted_tube(base_ring, 3, 12, color_fn=lambda u, v, p: col4(0.14, 0.13, 0.12)))

    fixture = create_mesh_object("LanternFixture", *merge_part_data(hood_parts), material=iron_mat, pivot_three=(0.0, 0.0, 0.0))
    export_glb("lantern_post.glb", [timber, fixture])


def build_seaweed_clump():
    print("Building Organic Tangled Coastal Wrack / Seaweed Bed (seaweed_clump.glb)...")
    clear_scene()
    mat = make_pbr_material("SeaweedMat", roughness=0.72, metallic=0.0, use_vertex_color=True, coat=0.08)
    parts = []

    for k in range(26):
        seed_a = k * 2.39996
        root_r = 0.12 + 0.52 * math.sqrt((k + 0.5) / 26.0)
        rx0 = math.cos(seed_a) * root_r * 0.72
        rz0 = math.sin(seed_a) * root_r * 0.72
        dir_a = seed_a + 0.85 + 0.65 * math.sin(k * 1.9)
        length = 0.42 + (k % 5) * 0.11
        curl = (1.0 if k % 2 == 0 else -1.0) * (0.65 + (k % 4) * 0.32)
        ribbon_w = 0.042 + (k % 3) * 0.016
        lift = 0.055 + (k % 4) * 0.028

        def frond_r(u, v, x0=rx0, z0=rz0, ba=dir_a, L=length, cr=curl, rw=ribbon_w, lf=lift, idx=k):
            dist = u * L
            a = ba + cr * (u ** 1.25) + 0.25 * math.sin(u * 7.0 + idx)
            cx = x0 + math.cos(a) * dist
            cz = z0 + math.sin(a) * dist
            rad = math.hypot(cx, cz)
            if rad > 1.02:
                cx *= 1.02 / rad
                cz *= 1.02 / rad
            cy = 0.025 + math.sin(u * math.pi) * lf + 0.018 * math.sin(u * 12.0 + idx * 1.7)
            w = rw * (0.35 + 0.85 * math.sin(max(0.05, min(0.96, u)) * math.pi))
            t = 0.016
            twist = u * 1.9 + idx * 0.6
            ang = v * 2.0 * math.pi + twist
            ca, sa = math.cos(ang), math.sin(ang)
            nx, nz = -math.sin(a), math.cos(a)
            ruffle = 0.012 * math.sin(u * 16.0 + idx) * ca
            return (cx + nx * ca * w, max(0.01, cy + sa * t + ruffle), cz + nz * ca * w)

        hue_shift = (k % 5) * 0.014
        parts.append(build_lofted_tube(
            frond_r, 8, 5,
            color_fn=lambda u, v, p, hs=hue_shift: col4(0.11 + hs + u * 0.04, 0.15 + hs * 1.1 + u * 0.05, 0.07 + u * 0.02),
        ))

    for b in range(16):
        ba = b * 2.39996 + 0.5
        br = 0.14 + 0.68 * math.sqrt((b + 0.3) / 16.0)
        bx = math.cos(ba) * br
        bz = math.sin(ba) * br
        by = 0.065 + (b % 3) * 0.022
        bs = 0.032 + (b % 3) * 0.008

        def bladder_r(u, v, cx=bx, cy=by, cz=bz, rad=bs):
            phi = (u - 0.5) * math.pi
            rr = math.cos(phi) * rad
            ang = v * 2.0 * math.pi
            return (cx + math.cos(ang) * rr, cy + math.sin(phi) * rad * 0.88, cz + math.sin(ang) * rr)

        parts.append(build_lofted_tube(bladder_r, 4, 6, color_fn=lambda u, v, p: col4(0.24, 0.21, 0.09)))

    obj = create_mesh_object("SeaweedClump", *merge_part_data(parts), material=mat, pivot_three=(0.0, 0.0, 0.0))
    export_glb("seaweed_clump.glb", [obj])


def build_beach_mine():
    print("Building Half-Buried Coastal Beach Mine (beach_mine.glb)...")
    clear_scene()
    iron_mat = make_pbr_material("MineIronMat", roughness=0.58, metallic=0.68, use_vertex_color=True)
    parts = []

    def dome_r(u, v):
        phi = -0.25 + u * (math.pi * 0.5 + 0.25)
        r = 4.2 + 0.18 * math.exp(-(((u - 0.30) / 0.06) ** 2))
        rr = math.cos(phi) * r
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * rr, math.sin(phi) * r * 0.78, math.sin(ang) * rr)

    def dome_col(u, v, p):
        n = organic_noise(p[0] * 0.8, p[1] * 0.8, p[2] * 0.8)
        rust = max(0.0, n) * 0.14
        if 0.72 < u < 0.84:
            return col4(0.58, 0.14, 0.10)
        return col4(0.18 + rust, 0.18 + rust * 0.45, 0.19)

    parts.append(build_lofted_tube(dome_r, 14, 18, color_fn=dome_col))

    horn_dirs = [(0.0, 1.0, 0.0)]
    for k in range(4):
        ha = k * math.pi * 0.5 + 0.4
        horn_dirs.append((math.cos(ha) * 0.72, 0.69, math.sin(ha) * 0.72))

    for hx, hy, hz in horn_dirs:
        up_ref = (1.0, 0.0, 0.0) if abs(hy) > 0.9 else (0.0, 1.0, 0.0)
        tx = up_ref[1] * hz - up_ref[2] * hy
        ty = up_ref[2] * hx - up_ref[0] * hz
        tz = up_ref[0] * hy - up_ref[1] * hx
        tl = math.hypot(tx, ty, tz) or 1.0
        tx, ty, tz = tx / tl, ty / tl, tz / tl
        bx = hy * tz - hz * ty
        by = hz * tx - hx * tz
        bz = hx * ty - hy * tx

        def horn_r(u, v, dx=hx, dy=hy, dz=hz, u1=(tx, ty, tz), u2=(bx, by, bz)):
            dist = 3.0 + u * 2.15
            rad = 0.56 * (1.0 - u * 0.35) + (0.12 if u > 0.8 else 0.0)
            ang = v * 2.0 * math.pi
            ca, sa = math.cos(ang), math.sin(ang)
            cx, cy, cz = dx * dist, dy * dist * 0.82, dz * dist
            return (
                cx + (u1[0] * ca + u2[0] * sa) * rad,
                cy + (u1[1] * ca + u2[1] * sa) * rad,
                cz + (u1[2] * ca + u2[2] * sa) * rad,
            )

        parts.append(build_lofted_tube(
            horn_r, 6, 8,
            color_fn=lambda u, v, p: col4(0.76, 0.20, 0.12) if u > 0.75 else col4(0.42, 0.36, 0.24),
        ))

    mine_obj = create_mesh_object("BeachMine", *merge_part_data(parts), material=iron_mat, pivot_three=(0.0, 0.0, 0.0))
    export_glb("beach_mine.glb", [mine_obj])
