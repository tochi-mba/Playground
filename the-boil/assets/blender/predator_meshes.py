"""
Sculpted articulated coastal predator & sea lion Blender .glb builders:
Laughing Gull, Ghost Crab (+ Soft Crab), Coastal Raccoon, Blacktip Reef Shark, Galápagos Sea Lion.
"""

import math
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


def build_gull():
    print("Building Sculpted Laughing Gull (predator_gull.glb)...")
    clear_scene()
    mat = make_pbr_material("GullMat", roughness=0.66, metallic=0.02, use_vertex_color=True)

    def body_ring(u, v):
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        if u < 0.58:
            t = u / 0.58
            z = -7.2 + t * 11.6
            s = math.sin(t * math.pi)
            rx = 0.45 + 3.05 * math.pow(s, 0.68) + 1.10 * (t ** 3)
            ry = 0.42 + 2.55 * math.pow(s, 0.68) + 1.03 * (t ** 3)
            cy = 0.25 + 0.85 * math.sin(t * math.pi * 0.65) + 0.55 * (t ** 2)
        elif u < 0.83:
            t = (u - 0.58) / 0.25
            z = 4.4 + t * 4.2
            swell = math.sin(t * math.pi)
            end_taper = 1.0 - 0.42 * (t ** 2.4)
            rx = (1.55 + 0.68 * swell) * end_taper
            ry = (1.45 + 0.65 * swell) * end_taper
            cy = 1.55 + 0.72 * math.sin(t * math.pi * 0.72) + 0.28 * t
        else:
            t = (u - 0.83) / 0.17
            z = 8.6 + t * 3.5
            taper = max(0.06, 1.0 - t * 0.94)
            gonys = 0.18 * math.exp(-(((t - 0.55) / 0.22) ** 2)) if sa < -0.2 else 0.0
            rx = 0.88 * taper
            ry = 0.72 * taper + gonys
            cy = 1.88 - 0.78 * (t ** 1.65)
        return (ca * rx, cy + sa * ry, z)

    def body_col(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        if u > 0.83:
            return col4(0.78, 0.20, 0.14)
        if u > 0.63:
            return col4(0.09, 0.11, 0.14)
        if sa > 0.14:
            return col4(0.56, 0.60, 0.66)
        return col4(0.92, 0.93, 0.95)

    body_parts = [build_lofted_tube(body_ring, 30, 18, color_fn=body_col)]

    for side in (-1.0, 1.0):
        def eye_r(u, v, side=side):
            phi = (u - 0.5) * math.pi
            th = v * 2.0 * math.pi
            return (
                side * 1.98 + math.cos(phi) * math.cos(th) * 0.34,
                2.28 + math.sin(phi) * 0.34,
                7.25 + math.cos(phi) * math.sin(th) * 0.34,
            )
        body_parts.append(build_lofted_tube(eye_r, 6, 8, color_fn=lambda u, v, p: col4(0.02, 0.025, 0.03)))

        for arc_y in (-0.42, 0.42):
            def arc_r(u, v, side=side, ay=arc_y):
                t = (u - 0.5) * 1.15
                ang = v * 2.0 * math.pi
                r = 0.13 * math.sin(max(0.08, min(0.92, u)) * math.pi)
                return (
                    side * 1.96 + math.cos(ang) * r,
                    2.28 + ay * (1.0 - t * t * 0.35) + math.sin(ang) * r,
                    7.25 + t * 0.68,
                )
            body_parts.append(build_lofted_tube(arc_r, 6, 6, color_fn=lambda u, v, p: col4(0.96, 0.96, 0.97)))

    leg_parts = []
    for side in (-1.0, 1.0):
        def leg_r(u, v, side=side):
            z = -1.8 - u * 4.2
            y = -1.6 - math.sin(u * math.pi * 0.5) * 0.7
            r = 0.28 * (1.0 - u * 0.25) + (0.45 if u > 0.78 else 0.0)
            ang = v * 2.0 * math.pi
            return (side * 1.15 + math.cos(ang) * r * (1.5 if u > 0.78 else 0.8), y + math.sin(ang) * r * 0.45, z)
        leg_parts.append(build_lofted_tube(leg_r, 7, 6, color_fn=lambda u, v, p: col4(0.42, 0.14, 0.13)))

    body_obj = create_mesh_object("Body", *merge_part_data(body_parts), material=mat, pivot_three=(0.0, 0.0, 0.0))
    legs_obj = create_mesh_object("Legs", *merge_part_data(leg_parts), material=mat, pivot_three=(0.0, -1.5, -1.8))

    def tail_ring(u, v):
        z = -6.2 - u * 5.2
        w = 1.2 + u * 2.9
        t = 0.25 * (1.0 - u * 0.65)
        ang = v * 2.0 * math.pi
        scallop = 0.18 * math.sin(ang * 6.0) if u > 0.75 else 0.0
        return (math.cos(ang) * w, 0.4 + math.sin(ang) * t - u * 0.2, z + scallop)

    tail_obj = create_mesh_object(
        "Tail",
        *build_lofted_tube(tail_ring, 7, 12, color_fn=lambda u, v, p: col4(0.93, 0.94, 0.95)),
        material=mat,
        pivot_three=(0.0, 0.4, -6.2),
    )

    def make_wing(side, is_outer):
        x0 = 2.4 if not is_outer else 11.4
        span = 9.2 if not is_outer else 10.8
        pivot = (side * x0, 1.35 if not is_outer else 1.85, 0.8 if not is_outer else 1.5)

        def w_ring(u, v):
            x = side * (x0 + u * span)
            if not is_outer:
                z_mid = 0.8 + u * 0.75
                y_mid = 1.35 + math.sin(u * math.pi * 0.5) * 0.55
                chord = 3.25 - u * 0.45
                thick = 0.52 * (1.0 - u * 0.35)
            else:
                z_mid = 1.55 - math.pow(u, 1.25) * 4.9
                y_mid = 1.90 - math.pow(u, 1.35) * 1.15
                chord = 2.80 * max(0.08, math.pow(1.0 - u * 0.92, 0.65))
                thick = 0.34 * max(0.12, 1.0 - u * 0.80)

            ang = v * 2.0 * math.pi
            ca, sa = math.cos(ang), math.sin(ang)
            camber = 0.22 * (1.0 - ca * ca) * (thick / 0.4)
            # Separate the trailing edges of the flight feathers, tapering into the wing.
            vane = math.sin(math.pi * u * (9 if is_outer else 12)) ** 2
            scallop = -vane * max(0.0, -ca) ** 5 * (0.68 if is_outer else 0.38)
            return (x, y_mid + sa * thick * (0.7 + 0.3 * ca) + camber, z_mid + ca * chord + scallop)

        def w_col(u, v, p):
            ca = math.cos(v * 2.0 * math.pi)
            sa = math.sin(v * 2.0 * math.pi)
            vane = math.sin(math.pi * u * (9 if is_outer else 12)) ** 2
            if is_outer and u > 0.46 and ca < -0.87:
                return col4(0.82, 0.86, 0.88)
            if is_outer and u > 0.36:
                return col4(0.08, 0.10, 0.13)
            if not is_outer and ca < -0.62:
                return col4(0.95, 0.96, 0.97)
            if sa > 0.0:
                shade = vane * max(0.0, -ca) * 0.16
                return col4(0.48 + shade, 0.53 + shade, 0.59 + shade)
            return col4(0.90, 0.92, 0.94)

        name = f"Wing{'L' if side < 0 else 'R'}_{'Outer' if is_outer else 'Inner'}"
        return create_mesh_object(name, *build_lofted_tube(w_ring, 48, 14, color_fn=w_col), material=mat, pivot_three=pivot)

    wl_in = make_wing(-1.0, False)
    wl_out = make_wing(-1.0, True)
    wr_in = make_wing(1.0, False)
    wr_out = make_wing(1.0, True)

    export_glb("predator_gull.glb", [body_obj, legs_obj, tail_obj, wl_in, wl_out, wr_in, wr_out])


def build_crab(soft_mode=False):
    fname = "predator_crab_soft.glb" if soft_mode else "predator_crab.glb"
    print(f"Building Sculpted Ghost Crab ({fname})...")
    clear_scene()
    mat = make_pbr_material("CrabMat", roughness=0.58 if soft_mode else 0.52, metallic=0.04, use_vertex_color=True, coat=0.0 if soft_mode else 0.14)

    def cara_ring(u, v):
        zn = -1.0 + 2.0 * u
        s = math.sqrt(max(0.0, 1.0 - zn * zn))
        quad = 0.88 + 0.22 * zn
        half_w = 6.8 * math.pow(s, 0.62) * max(0.35, quad)
        z = zn * 5.0
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        x = ca * half_w
        h_scale = 3.0 if soft_mode else 2.50
        h_groove = math.exp(-((abs(x) - 1.6) ** 2) / 1.4 - (z ** 2) / 3.5) * 0.35 if (sa > 0 and not soft_mode) else 0.0
        y = 2.8 + sa * h_scale * math.pow(s, 0.5) - h_groove
        return (x, y, z)

    def cara_col(u, v, p):
        n = organic_noise(p[0] * 0.45, p[1] * 0.6, p[2] * 0.45)
        if soft_mode:
            return col4(0.84 + n * 0.04, 0.72 + n * 0.04, 0.56 + n * 0.04)
        mottling = organic_noise(abs(p[0]) * 2.4, p[1], p[2] * 2.4)
        saddle = math.exp(-((abs(p[0]) - 2.1) ** 2 + (p[2] + 0.4) ** 2) / 3.6)
        shade = 0.16 * n + 0.18 * mottling - 0.24 * saddle
        return col4(0.72 + shade, 0.60 + shade, 0.41 + shade * 0.8)

    cara_parts = [build_lofted_tube(cara_ring, 36, 32, color_fn=cara_col)]

    for side in (-1.0, 1.0):
        sh = 2.2 if soft_mode else 3.8

        def stalk_r(u, v, side=side, sh=sh):
            r = 0.46 if soft_mode else (0.34 + 0.14 * u)
            ang = v * 2.0 * math.pi
            return (side * (2.2 + u * 0.35) + math.cos(ang) * r, 4.6 + u * sh, 3.0 + math.sin(ang) * r)
        cara_parts.append(build_lofted_tube(stalk_r, 6, 8, color_fn=lambda u, v, p: col4(0.78, 0.72, 0.60)))

        def eye_r(u, v, side=side, sh=sh):
            phi = (u - 0.5) * math.pi
            th = v * 2.0 * math.pi
            er = 0.76 if soft_mode else 0.64
            return (side * 2.55 + math.cos(phi) * math.cos(th) * er * 0.85, 4.7 + sh + math.sin(phi) * er * 1.25, 3.1 + math.cos(phi) * math.sin(th) * er)
        cara_parts.append(build_lofted_tube(eye_r, 6, 8, color_fn=lambda u, v, p: col4(0.03, 0.035, 0.045)))

    objs = [create_mesh_object("Carapace", *merge_part_data(cara_parts), material=mat, pivot_three=(0.0, 0.0, 0.0))]

    for side, scale in ((-1.0, 1.15), (1.0, 0.90)):
        pivot = (side * 4.8, 2.2, 3.4)
        claw_parts = []

        def palm_r(u, v, side=side, sc=scale):
            x = side * (4.8 + math.sin(u * math.pi * 0.75) * 3.0 * sc - u * 0.8 * sc)
            z = 3.4 + u * 5.2 * sc
            y = 2.2 + math.sin(u * math.pi) * 0.7 * sc - u * 0.3
            rx = (0.95 + 1.35 * math.sin(u * math.pi * 0.85)) * sc * max(0.18, 1.0 - u * 0.75)
            ry = (0.85 + 1.05 * math.sin(u * math.pi * 0.85)) * sc * max(0.16, 1.0 - u * 0.78)
            ang = v * 2.0 * math.pi
            return (x + math.cos(ang) * rx, y + math.sin(ang) * ry, z)
        claw_parts.append(build_lofted_tube(palm_r, 10, 10, color_fn=lambda u, v, p: col4(0.84 - u * 0.06, 0.76 - u * 0.07, 0.62 - u * 0.08)))

        if not soft_mode:
            def dactyl_r(u, v, side=side, sc=scale):
                px0, py0, pz0 = side * 4.8, 2.2, 3.4
                x = px0 + side * ((1.5 - u * 1.8) * sc)
                z = pz0 + (2.3 + u * 3.1) * sc
                y = py0 + (0.95 + math.sin(u * math.pi) * 0.52 - u * 0.85) * sc
                r = 0.52 * sc * max(0.14, 1.0 - u * 0.84)
                ang = v * 2.0 * math.pi
                return (x + math.cos(ang) * r, y + math.sin(ang) * r, z)
            claw_parts.append(build_lofted_tube(dactyl_r, 6, 8, color_fn=lambda u, v, p: col4(0.88, 0.82, 0.70)))

        objs.append(create_mesh_object(f"Claw{'L' if side < 0 else 'R'}", *merge_part_data(claw_parts), material=mat, pivot_three=pivot))

    leg_count = 3 if soft_mode else 4
    for side in (-1.0, 1.0):
        for i in range(leg_count):
            z_base = (1.6 - i * 1.9) if soft_mode else (1.8 - i * 1.8)
            z_splay = (1.0 - i) * 1.2 if soft_mode else (1.5 - i) * 1.4
            pivot = (side * 5.6, 2.2, z_base)

            def leg_r(u, v, side=side, zb=z_base, zs=z_splay, sm=soft_mode):
                if sm:
                    x = side * (5.2 + u * 3.2)
                    y = 2.0 - math.pow(u, 1.25) * 1.95
                    z = zb + u * zs * 0.5
                    rad = 0.92 * math.sin(max(0.12, min(0.96, u)) * math.pi * 0.88)
                    ang = v * 2.0 * math.pi
                    return (x, y + math.sin(ang) * rad, z + math.cos(ang) * rad)
                if u < 0.42:
                    t = u / 0.42
                    cx = side * (5.6 + t * 4.4)
                    cy = 2.2 + math.sin(t * math.pi * 0.6) * 1.65
                    cz = zb + t * zs * 0.45
                    rad = 0.56 - t * 0.12
                    tx, ty = side * 0.92, 0.38 * (1.0 - t)
                else:
                    t = (u - 0.42) / 0.58
                    cx = side * (10.0 + t * 3.2)
                    cy = 3.6 - math.pow(t, 1.15) * 3.58
                    cz = zb + zs * (0.45 + t * 0.55)
                    rad = 0.44 * max(0.16, 1.0 - t * 0.80)
                    tx, ty = side * 0.60, -0.80
                tl = math.hypot(tx, ty) or 1.0
                nx, ny = -ty / tl, tx / tl
                ang = v * 2.0 * math.pi
                ca, sa = math.cos(ang), math.sin(ang)
                return (cx + nx * ca * rad, cy + ny * ca * rad, cz + sa * rad)

            objs.append(create_mesh_object(
                f"Leg{'L' if side < 0 else 'R'}{i}",
                *build_lofted_tube(leg_r, 10, 8, color_fn=lambda u, v, p: col4(0.76 - u * 0.14, 0.68 - u * 0.14, 0.52 - u * 0.14)),
                material=mat,
                pivot_three=pivot,
            ))

    export_glb(fname, objs)


def build_raccoon():
    print("Building Sculpted Coastal Raccoon (predator_raccoon.glb)...")
    clear_scene()
    mat = make_pbr_material("RaccoonMat", roughness=0.82, metallic=0.0, use_vertex_color=True)

    def body_r(u, v):
        z = -9.5 + u * 18.0
        s = math.sin(u * math.pi)
        arch = 5.8 + 1.8 * math.sin(u * math.pi * 0.85) + 0.9 * math.exp(-(((u - 0.35) / 0.28) ** 2))
        rx = 1.4 + 5.0 * math.pow(s, 0.60) + 1.4 * (u ** 3)
        ry = 1.2 + 4.2 * math.pow(s, 0.60) + 1.2 * (u ** 3)
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        fur = organic_noise(ca * 3.0 + u * 5.0, sa * 3.0, z * 0.4) * 0.26
        return (ca * (rx + fur), arch + sa * (ry + fur), z)

    def body_col(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        n = organic_noise(p[0] * 0.5, p[1] * 0.5, p[2] * 0.5)
        spine = max(0.0, sa - 0.35) * 0.16
        guard_hair = organic_noise(p[0] * 4, p[1] * 4, p[2] * 0.55)
        val = 0.34 + n * 0.14 + guard_hair * 0.13 - spine
        return col4(val * 1.04, val * 0.99, val * 0.93)

    body_obj = create_mesh_object("Body", *build_lofted_tube(body_r, 48, 48, color_fn=body_col), material=mat, pivot_three=(0.0, 0.0, 0.0))

    head_parts = []

    def head_r(u, v):
        z = 6.4 + u * 9.4
        cheek = math.exp(-(((u - 0.44) / 0.26) ** 2))
        taper = max(0.12, math.pow(max(0.0, 1.0 - max(0.0, (u - 0.42) / 0.58)), 0.82))
        rx = (2.85 + 1.85 * cheek) * taper
        ry = (2.70 + 1.15 * cheek) * taper
        cy = 7.35 + 0.85 * math.sin(u * math.pi * 0.72) - 1.35 * (max(0.0, (u - 0.45) / 0.55) ** 1.35)
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * rx, cy + math.sin(ang) * ry, z)

    def head_col(u, v, p):
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        if u > 0.90:
            return col4(0.04, 0.04, 0.05)
        if 0.38 < u < 0.88 and sa > 0.58 and abs(ca) < 0.22:
            return col4(0.09, 0.09, 0.10)
        if 0.42 < u < 0.72 and abs(ca) > 0.22 and -0.32 < sa < 0.56:
            return col4(0.06, 0.06, 0.07)
        if (u > 0.72 and sa < 0.58) or (0.36 < u < 0.76 and sa > 0.48 and abs(ca) < 0.65):
            return col4(0.80, 0.78, 0.74)
        return col4(0.42, 0.40, 0.37)

    head_parts.append(build_lofted_tube(head_r, 24, 20, color_fn=head_col))

    for side in (-1.0, 1.0):
        def eye_r(u, v, side=side):
            phi = (u - 0.5) * math.pi
            th = v * 2.0 * math.pi
            return (
                side * 2.25 + math.cos(phi) * math.cos(th) * 0.48,
                8.35 + math.sin(phi) * 0.48,
                11.85 + math.cos(phi) * math.sin(th) * 0.48,
            )
        head_parts.append(build_lofted_tube(
            eye_r, 6, 8,
            color_fn=lambda u, v, p: col4(0.32, 0.22, 0.08) if u > 0.65 and p[2] > 12.1 else col4(0.02, 0.02, 0.03),
        ))

    for side in (-1.0, 1.0):
        def ear_r(u, v, side=side):
            r = 1.55 * max(0.18, 1.0 - math.pow(u, 1.35) * 0.82)
            ang = v * 2.0 * math.pi
            return (side * (2.5 + u * 0.85) + math.cos(ang) * r * 0.90, 10.2 + u * 2.9, 9.4 + math.sin(ang) * r * 0.52)
        head_parts.append(build_lofted_tube(ear_r, 7, 10, color_fn=lambda u, v, p: col4(0.82, 0.80, 0.76) if u > 0.68 else col4(0.14, 0.13, 0.13)))

    head_obj = create_mesh_object("Head", *merge_part_data(head_parts), material=mat, pivot_three=(0.0, 7.6, 7.2))

    def tail_r(u, v):
        z = -8.5 - u * 14.5
        y = 6.2 + math.sin(u * math.pi * 0.85) * 1.4 - u * 1.6
        taper = math.pow(max(0.05, 1.0 - math.pow(u, 2.2) * 0.95), 0.72)
        r = (1.5 + 1.45 * math.sin(u * math.pi * 0.85)) * taper
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * r, y + math.sin(ang) * r, z)

    def tail_col(u, v, p):
        band = math.sin(u * math.pi * 11.0)
        if band > 0.05 or u > 0.86:
            return col4(0.07, 0.07, 0.08)
        return col4(0.58, 0.55, 0.50)

    tail_obj = create_mesh_object("Tail", *build_lofted_tube(tail_r, 28, 12, color_fn=tail_col), material=mat, pivot_three=(0.0, 6.2, -8.5))

    leg_objs = []
    leg_specs = [("LegFL", -3.4, 5.2, 5.4), ("LegFR", 3.4, 5.2, 5.4), ("LegRL", -3.8, 5.8, -5.6), ("LegRR", 3.8, 5.8, -5.6)]
    for name, lx, ly, lz in leg_specs:
        is_rear = lz < 0

        def leg_r(u, v, lx=lx, ly=ly, lz=lz, is_rear=is_rear):
            y = ly * (1.0 - u)
            knee_z = (-1.1 if is_rear else 0.7) * math.sin(u * math.pi)
            paw_z = 1.4 * max(0.0, (u - 0.78) / 0.22)
            r = (1.65 if is_rear else 1.35) * (1.0 - u * 0.42) + (0.45 if u > 0.82 else 0.0)
            ang = v * 2.0 * math.pi
            return (lx + math.cos(ang) * r * 0.92, max(0.0, y), lz + knee_z + paw_z + math.sin(ang) * r)

        leg_objs.append(create_mesh_object(
            name,
            *build_lofted_tube(leg_r, 10, 8, color_fn=lambda u, v, p: col4(0.09, 0.09, 0.10) if u > 0.72 else col4(0.36, 0.34, 0.32)),
            material=mat,
            pivot_three=(lx, ly, lz),
        ))

    export_glb("predator_raccoon.glb", [body_obj, head_obj, tail_obj, *leg_objs])


def build_shark():
    print("Building Sculpted Blacktip Reef Shark (predator_shark.glb)...")
    clear_scene()
    mat = make_pbr_material("SharkMat", roughness=0.22, metallic=0.10, use_vertex_color=True, coat=0.65)
    parts = []

    def spine_w(p):
        return (max(0.0, min(1.0, (18.0 - p[2]) / 46.5)), 0.0)

    def body_r(u, v):
        z = 18.0 - u * 38.0
        if u < 0.28:
            t = u / 0.28
            rx = 4.6 * math.pow(math.sin(t * math.pi * 0.5), 0.72)
            ry = 4.4 * math.pow(math.sin(t * math.pi * 0.5), 0.75)
        else:
            t = (u - 0.28) / 0.72
            rx = 4.6 * max(0.14, math.pow(1.0 - t * 0.86, 1.35))
            ry = 4.4 * max(0.18, math.pow(1.0 - t * 0.82, 1.25))
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        gill = 0.0
        if 0.19 < u < 0.29 and abs(ca) > 0.65 and abs(sa) < 0.42:
            gill = -0.26 * max(0.0, math.sin((u - 0.19) * 5.0 * math.pi / 0.10))
        y = sa * ry
        if 0.08 < u < 0.18 and sa < -0.35 and abs(ca) < 0.68:
            y += 0.52 * math.sin(((u - 0.08) / 0.10) * math.pi)
        elif u < 0.22 and sa < 0.0:
            y *= 0.68
        return (ca * (rx + gill), y, z)

    def body_col(u, v, p):
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        if 0.19 < u < 0.29 and abs(ca) > 0.68 and abs(sa) < 0.38:
            if math.sin((u - 0.19) * 5.0 * math.pi / 0.10) > 0.35:
                return col4(0.08, 0.09, 0.11)
        if 0.085 < u < 0.175 and sa < -0.40 and abs(ca) < 0.64:
            if u < 0.105 or u > 0.155:
                return col4(0.94, 0.94, 0.92)
            return col4(0.24, 0.08, 0.10)
        if sa < -0.15:
            return col4(0.80, 0.83, 0.86)
        t = min(1.0, (sa + 0.15) / 0.45)
        return col4(0.80 * (1.0 - t) + 0.26 * t, 0.83 * (1.0 - t) + 0.31 * t, 0.86 * (1.0 - t) + 0.35 * t)

    parts.append(build_lofted_tube(body_r, 40, 18, uv1_fn=lambda u, v, p: spine_w(p), color_fn=body_col))

    for side in (-1.0, 1.0):
        def eye_r(u, v, side=side):
            phi = (u - 0.5) * math.pi
            th = v * 2.0 * math.pi
            return (
                side * 2.85 + math.cos(phi) * math.cos(th) * 0.48,
                0.55 + math.sin(phi) * 0.46,
                13.2 + math.cos(phi) * math.sin(th) * 0.48,
            )
        parts.append(build_lofted_tube(
            eye_r, 6, 8,
            uv1_fn=lambda u, v, p: spine_w(p),
            color_fn=lambda u, v, p: col4(0.76, 0.58, 0.16) if abs(u - 0.5) > 0.22 else col4(0.02, 0.02, 0.03),
        ))

    def dorsal_r(u, v):
        y = 3.0 + u * 8.6
        z_mid = 3.2 - math.pow(u, 1.35) * 6.8
        chord = 4.2 * max(0.10, math.pow(1.0 - u * 0.88, 0.72))
        thick = 0.65 * (1.0 - u * 0.75)
        ang = v * 2.0 * math.pi
        return (math.sin(ang) * thick, y, z_mid + math.cos(ang) * chord)

    def dorsal_col(u, v, p):
        if u > 0.60:
            return col4(0.04, 0.05, 0.06)
        if u > 0.44:
            return col4(0.92, 0.94, 0.96)
        return col4(0.28, 0.33, 0.37)

    parts.append(build_lofted_tube(dorsal_r, 14, 10, uv1_fn=lambda u, v, p: spine_w(p), color_fn=dorsal_col))

    def dorsal2_r(u, v):
        y = 1.6 + u * 3.1
        z_mid = -11.5 - u * 2.6
        chord = 1.8 * max(0.12, 1.0 - u * 0.85)
        thick = 0.30 * (1.0 - u * 0.7)
        ang = v * 2.0 * math.pi
        return (math.sin(ang) * thick, y, z_mid + math.cos(ang) * chord)
    parts.append(build_lofted_tube(dorsal2_r, 6, 8, uv1_fn=lambda u, v, p: spine_w(p), color_fn=lambda u, v, p: col4(0.04, 0.05, 0.06) if u > 0.45 else col4(0.28, 0.33, 0.37)))

    def anal_r(u, v):
        y = -1.5 - u * 2.5
        z_mid = -12.0 - u * 2.2
        chord = 1.5 * max(0.12, 1.0 - u * 0.84)
        thick = 0.26 * (1.0 - u * 0.7)
        ang = v * 2.0 * math.pi
        return (math.sin(ang) * thick, y, z_mid + math.cos(ang) * chord)
    parts.append(build_lofted_tube(anal_r, 6, 8, uv1_fn=lambda u, v, p: spine_w(p), color_fn=lambda u, v, p: col4(0.05, 0.06, 0.07) if u > 0.5 else col4(0.66, 0.70, 0.74)))

    for side in (-1.0, 1.0):
        def pec_r(u, v, side=side):
            x = side * (3.2 + u * 8.6)
            y = -1.8 - u * 2.1
            z_mid = 6.2 - math.pow(u, 1.15) * 7.8
            chord = 3.4 * max(0.12, math.pow(1.0 - u * 0.86, 0.68))
            thick = 0.48 * (1.0 - u * 0.72)
            ang = v * 2.0 * math.pi
            return (x, y + math.sin(ang) * thick, z_mid + math.cos(ang) * chord)
        parts.append(build_lofted_tube(pec_r, 10, 8, uv1_fn=lambda u, v, p: spine_w(p), color_fn=lambda u, v, p: col4(0.04, 0.05, 0.06) if u > 0.60 else col4(0.29, 0.34, 0.38)))

        def pelv_r(u, v, side=side):
            x = side * (1.8 + u * 3.4)
            y = -2.2 - u * 0.9
            z_mid = -5.5 - u * 3.0
            chord = 1.7 * max(0.15, 1.0 - u * 0.82)
            thick = 0.28 * (1.0 - u * 0.7)
            ang = v * 2.0 * math.pi
            return (x, y + math.sin(ang) * thick, z_mid + math.cos(ang) * chord)
        parts.append(build_lofted_tube(pelv_r, 6, 8, uv1_fn=lambda u, v, p: spine_w(p), color_fn=lambda u, v, p: col4(0.06, 0.07, 0.08) if u > 0.58 else col4(0.55, 0.60, 0.64)))

    def tail_upper(u, v):
        y = 0.3 + u * 8.6
        z_mid = -18.5 - math.pow(u, 1.1) * 9.5
        chord = 2.8 * max(0.10, math.pow(1.0 - u * 0.88, 0.65))
        thick = 0.42 * (1.0 - u * 0.72)
        ang = v * 2.0 * math.pi
        return (math.sin(ang) * thick, y, z_mid + math.cos(ang) * chord)

    def tail_lower(u, v):
        y = -0.3 - u * 4.2
        z_mid = -18.5 - math.pow(u, 1.15) * 4.6
        chord = 2.1 * max(0.12, 1.0 - u * 0.86)
        thick = 0.36 * (1.0 - u * 0.72)
        ang = v * 2.0 * math.pi
        return (math.sin(ang) * thick, y, z_mid + math.cos(ang) * chord)

    parts.append(build_lofted_tube(
        tail_upper, 10, 8,
        uv1_fn=lambda u, v, p: spine_w(p),
        color_fn=lambda u, v, p: col4(0.04, 0.05, 0.06) if (u > 0.52 or math.cos(v * 2.0 * math.pi) < -0.45) else col4(0.27, 0.32, 0.36),
    ))
    parts.append(build_lofted_tube(
        tail_lower, 6, 8,
        uv1_fn=lambda u, v, p: spine_w(p),
        color_fn=lambda u, v, p: col4(0.05, 0.06, 0.07) if u > 0.50 else col4(0.32, 0.36, 0.40),
    ))

    shark_obj = create_mesh_object("Shark", *merge_part_data(parts), material=mat, pivot_three=(0.0, 0.0, 0.0))
    export_glb("predator_shark.glb", [shark_obj])


def build_sealion():
    print("Building Sculpted Galápagos Sea Lion (sealion.glb)...")
    clear_scene()
    mat = make_pbr_material("SeaLionMat", roughness=0.30, metallic=0.06, use_vertex_color=True, coat=0.55)

    def body_r(u, v):
        z = -24.0 + u * 42.0
        s = math.sin(u * math.pi)
        rx = 2.0 + 11.2 * math.pow(s, 0.65) * (0.75 + 0.35 * u)
        ry = 1.6 + 8.4 * math.pow(s, 0.65)
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        y = 7.4 + sa * ry * (0.68 if sa < 0 else 1.0)
        return (ca * rx, max(0.8, y), z)

    body_obj = create_mesh_object(
        "Body",
        *build_lofted_tube(body_r, 18, 16, color_fn=lambda u, v, p: col4(0.28, 0.24, 0.20)),
        material=mat,
        pivot_three=(0.0, 0.0, 0.0),
    )

    neck_parts = []

    def neck_r(u, v):
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        if u < 0.66:
            t = u / 0.66
            z = 11.0 + t * 11.0
            cy = 7.6 + t * 6.0
            rx = 7.8 - t * 3.0
            ry = 6.6 - t * 2.2
        else:
            t = (u - 0.66) / 0.34
            z = 22.0 + t * 6.5
            cy = 13.6 - t * 1.4
            rx = 4.6 * max(0.22, 1.0 - t * 0.72)
            ry = 4.2 * max(0.22, 1.0 - t * 0.72)
        return (ca * rx, cy + sa * ry, z)

    neck_parts.append(build_lofted_tube(
        neck_r, 14, 14,
        color_fn=lambda u, v, p: col4(0.06, 0.05, 0.05) if u > 0.92 else col4(0.30, 0.25, 0.21),
    ))
    neck_obj = create_mesh_object("NeckHead", *merge_part_data(neck_parts), material=mat, pivot_three=(0.0, 7.6, 12.0))

    flip_objs = []
    for side in (-1.0, 1.0):
        pivot = (side * 9.5, 4.2, 8.5)

        def fl_r(u, v, side=side):
            x = side * (9.5 + u * 10.5)
            z_mid = 8.5 - math.pow(u, 1.2) * 8.5
            y = 4.2 - u * 3.2
            chord = 4.6 * max(0.15, 1.0 - u * 0.75)
            thick = 1.15 * (1.0 - u * 0.68)
            ang = v * 2.0 * math.pi
            return (x, max(0.3, y + math.sin(ang) * thick), z_mid + math.cos(ang) * chord)

        flip_objs.append(create_mesh_object(
            f"Flipper{'L' if side < 0 else 'R'}",
            *build_lofted_tube(fl_r, 8, 10, color_fn=lambda u, v, p: col4(0.20, 0.17, 0.15)),
            material=mat,
            pivot_three=pivot,
        ))

    export_glb("sealion.glb", [body_obj, neck_obj, *flip_objs])
