"""
Anatomical Sea Turtle Hatchling sculpted meshes (Hero articulated + Swarm instanced).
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


def _scute_relief(xn, zn):
    ax = abs(xn)
    central_keel = math.exp(-((ax / 0.14) ** 2)) * 0.11 * max(0.0, 1.0 - zn * zn * 0.85)
    lateral_keel = math.exp(-(((ax - 0.44) / 0.14) ** 2)) * 0.075 * max(0.0, 1.0 - zn * zn * 0.9)

    z_groove = 0.0
    for zs in (-0.64, -0.32, 0.0, 0.34, 0.66):
        z_curve = zs - ax * 0.10
        d = abs(zn - z_curve)
        z_groove = max(z_groove, math.exp(-((d / 0.042) ** 2)))

    zig = 0.045 * math.sin(zn * math.pi * 5.0)
    x_groove = math.exp(-(((ax - (0.27 + zig)) / 0.036) ** 2))
    r_ell = math.hypot(xn, zn)
    rim_groove = math.exp(-(((r_ell - 0.80) / 0.045) ** 2))

    suture = min(1.0, z_groove * 0.85 + x_groove * 0.9 + rim_groove * 0.95)
    pillow = (1.0 - suture) * 0.065 * max(0.0, 1.0 - r_ell * 0.85)
    rim_factor = max(0.0, min(1.0, (r_ell - 0.78) / 0.22))

    serration = 0.0
    if r_ell > 0.78 and zn < 0.4:
        ang = math.atan2(xn, zn)
        serration = 0.035 * max(0.0, math.sin(ang * 12.0)) * rim_factor

    relief = central_keel + lateral_keel + pillow - suture * 0.065 + serration
    return relief, suture, rim_factor


def _build_hatchling_carapace(n_u, n_v):
    def ring_fn(u, v):
        zn = -1.0 + 2.0 * u
        s = math.sqrt(max(0.0, 1.0 - zn * zn))
        teardrop = 0.88 + 0.20 * math.sin((zn + 0.25) * 1.45) - 0.10 * max(0.0, -zn)
        half_w = 1.38 * s * max(0.28, teardrop)
        z = zn * 1.72 - 0.08
        if zn > 0.78:
            z -= 0.09 * ((zn - 0.78) / 0.22) ** 2

        ang = v * 2.0 * math.pi
        ca = math.cos(ang)
        sa = math.sin(ang)
        x = ca * half_w
        xn = x / 1.42

        if sa >= 0.0:
            dome = math.pow(sa, 0.74) * 1.02 * math.pow(max(0.02, 1.0 - zn * zn * 0.88), 0.45)
            relief, _, rim_f = _scute_relief(xn, zn)
            flare = rim_f * 0.06 * (1.0 - sa)
            y = 0.44 + dome + relief * (0.45 + 0.55 * sa) + flare
            x *= 1.0 + rim_f * 0.07 * (1.0 - sa)
        else:
            belly_depth = math.pow(-sa, 0.72) * 0.28 * s
            p_ridge = math.exp(-(((abs(xn) - 0.34) / 0.14) ** 2)) * 0.03 * (-sa)
            y = 0.44 - belly_depth - p_ridge
            x *= 0.84 + 0.16 * (1.0 + sa)

        return (x, y, z)

    def color_fn(u, v, p):
        zn = -1.0 + 2.0 * u
        sa = math.sin(v * 2.0 * math.pi)
        xn = p[0] / 1.42
        plastron_mask = max(0.0, min(1.0, (-sa - 0.36) / 0.36)) * max(0.0, min(1.0, (zn + 0.72) / 0.28))
        if plastron_mask > 0.02:
            t = plastron_mask
            mottle = organic_noise(p[0] * 1.4, p[1] * 2.0, p[2] * 1.4) * 0.04
            r = 0.50 * t + 0.25 * (1.0 - t) + mottle
            g = 0.45 * t + 0.25 * (1.0 - t) + mottle
            b = 0.33 * t + 0.19 * (1.0 - t) + mottle * 0.8
            return col4(max(0.08, r), max(0.08, g), max(0.06, b))

        _, suture, rim_f = _scute_relief(xn, zn)
        n = organic_noise(p[0] * 1.8, p[1] * 2.5, p[2] * 1.8)
        r = 0.26 + n * 0.045 - suture * 0.09 + rim_f * 0.12
        g = 0.27 + n * 0.040 - suture * 0.08 + rim_f * 0.11
        b = 0.21 + n * 0.030 - suture * 0.06 + rim_f * 0.08
        keel = math.exp(-((abs(xn) / 0.13) ** 2)) + 0.55 * math.exp(-(((abs(xn) - 0.44) / 0.13) ** 2))
        r += keel * 0.075
        g += keel * 0.070
        b += keel * 0.048
        return col4(min(0.85, max(0.06, r)), min(0.85, max(0.06, g)), min(0.80, max(0.05, b)))

    return build_lofted_tube(
        ring_fn, n_u, n_v,
        uv_scale=(2.2, 2.2),
        uv1_fn=lambda u, v, p: (0.0 / 6.0, 0.0),
        color_fn=color_fn,
    )


def _build_hatchling_head(n_u, n_v, include_eyes=True):
    parts = []

    def ring_fn(u, v):
        z = 1.18 + u * 1.58
        ang = v * 2.0 * math.pi
        ca = math.cos(ang)
        sa = math.sin(ang)

        if u < 0.30:
            t = u / 0.30
            rx = 0.56 - 0.06 * math.sin(t * math.pi)
            ry = 0.44 - 0.04 * math.sin(t * math.pi)
            cy = 0.68 + 0.08 * t
        elif u < 0.68:
            t = (u - 0.30) / 0.38
            bulge = math.sin(t * math.pi)
            rx = 0.56 + 0.14 * bulge
            ry = 0.45 + 0.15 * bulge
            cy = 0.76 + 0.10 * math.sin(t * math.pi * 0.85)
        else:
            t = (u - 0.68) / 0.32
            taper = max(0.06, math.pow(1.0 - t, 0.68))
            rx = 0.54 * taper
            ry = 0.42 * taper
            cy = 0.80 - 0.18 * (t ** 1.6)

        brow = math.exp(-(((u - 0.63) / 0.12) ** 2)) * max(0.0, sa) * math.exp(-(((abs(ca) - 0.65) / 0.30) ** 2)) * 0.08
        wrinkle = math.sin(u * 26.0) * 0.022 * max(0.0, 1.0 - u * 2.4)

        x = ca * (rx + wrinkle + brow * 0.6)
        y = cy + sa * (ry + wrinkle + brow)
        if sa < 0.0:
            y += (-sa) * 0.06
        return (x, y, z)

    def color_fn(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        n = organic_noise(p[0] * 3.0, p[1] * 3.0, p[2] * 3.0) * 0.04
        throat = max(0.0, -sa) * 0.75
        r = 0.29 + throat * 0.28 + n
        g = 0.30 + throat * 0.24 + n
        b = 0.23 + throat * 0.16 + n
        return col4(min(0.85, max(0.08, r)), min(0.85, max(0.08, g)), min(0.80, max(0.06, b)))

    parts.append(build_lofted_tube(
        ring_fn, n_u, n_v,
        uv_scale=(1.5, 1.5),
        uv1_fn=lambda u, v, p: (1.0 / 6.0, min(1.0, max(0.0, u))),
        color_fn=color_fn,
    ))

    if include_eyes:
        for side in (-1.0, 1.0):
            ex, ey, ez, er = side * 0.47, 0.90, 2.22, 0.17

            def eye_ring(u, v, ex=ex, ey=ey, ez=ez, er=er):
                phi = (u - 0.5) * math.pi
                th = v * 2.0 * math.pi
                cp = math.cos(phi)
                return (ex + cp * math.cos(th) * er * 0.85, ey + math.sin(phi) * er, ez + cp * math.sin(th) * er)

            parts.append(build_lofted_tube(
                eye_ring, 5, 8,
                uv_scale=(0.5, 0.5),
                uv1_fn=lambda u, v, p: (1.0 / 6.0, 0.72),
                color_fn=lambda u, v, p: col4(0.04, 0.045, 0.05),
            ))

    return merge_part_data(parts)


def _build_hatchling_front_flipper(side, n_u, n_v):
    region_id = 2.0 if side < 0 else 3.0

    def ring_fn(u, v):
        out_x = side * (0.94 + math.pow(u, 0.82) * 1.58)
        fwd_z = 0.90 + math.sin(u * math.pi * 0.88) * 0.42 - math.pow(u, 1.75) * 1.18
        arc_y = 0.56 - math.pow(u, 1.25) * 0.28 + math.sin(u * math.pi) * 0.06

        chord = 0.54 * (0.72 + 0.55 * math.sin(u * math.pi * 0.85)) * math.pow(max(0.04, 1.0 - u * 0.94), 0.52)
        thick = 0.22 * math.pow(max(0.08, 1.0 - u * 0.84), 0.85)

        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        foil_t = thick * (0.75 + 0.35 * ca)
        scallop = (0.04 * math.sin(u * 22.0)) if ca < -0.3 else 0.0

        twist = -0.18 * u
        ct, st = math.cos(twist), math.sin(twist)
        dz = ca * chord + scallop
        dy = sa * foil_t
        return (out_x, arc_y + dz * st + dy * ct, fwd_z + dz * ct - dy * st)

    def color_fn(u, v, p):
        ang = v * 2.0 * math.pi
        sa, ca = math.sin(ang), math.cos(ang)
        pale_edge = max(0.0, -ca - 0.35) * 1.25 + max(0.0, -sa) * 0.65
        n = organic_noise(p[0] * 2.6, p[1] * 3.0, p[2] * 2.6) * 0.035
        r = 0.23 + pale_edge * 0.24 + n
        g = 0.25 + pale_edge * 0.21 + n
        b = 0.20 + pale_edge * 0.16 + n
        return col4(min(0.82, max(0.06, r)), min(0.82, max(0.06, g)), min(0.76, max(0.05, b)))

    return build_lofted_tube(
        ring_fn, n_u, n_v,
        uv_scale=(1.8, 1.2),
        uv1_fn=lambda u, v, p: (region_id / 6.0, u),
        color_fn=color_fn,
    )


def _build_hatchling_rear_flipper(side, n_u, n_v):
    region_id = 4.0 if side < 0 else 5.0

    def ring_fn(u, v):
        out_x = side * (0.64 + math.pow(u, 0.85) * 0.82)
        back_z = -1.20 - math.pow(u, 0.92) * 0.88
        arc_y = 0.46 - u * 0.16
        chord = 0.42 * (0.65 + 0.55 * math.sin(u * math.pi * 0.82)) * math.pow(max(0.08, 1.0 - u * 0.88), 0.45)
        thick = 0.15 * (1.0 - u * 0.68)

        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        return (out_x + ca * chord * 0.42 * side, arc_y + sa * thick, back_z + ca * chord * 0.90)

    def color_fn(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        pale = max(0.0, -sa) * 0.55 + (u ** 2) * 0.12
        return col4(0.24 + pale * 0.22, 0.26 + pale * 0.19, 0.20 + pale * 0.14)

    return build_lofted_tube(
        ring_fn, n_u, n_v,
        uv_scale=(1.2, 1.0),
        uv1_fn=lambda u, v, p: (region_id / 6.0, u),
        color_fn=color_fn,
    )


def _build_hatchling_tail(n_u, n_v):
    def ring_fn(u, v):
        z = -1.58 - u * 0.44
        r = 0.18 * max(0.08, 1.0 - u * 0.90)
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * r, 0.44 - u * 0.08 + math.sin(ang) * r * 0.8, z)

    return build_lofted_tube(
        ring_fn, n_u, n_v,
        uv_scale=(0.5, 0.5),
        uv1_fn=lambda u, v, p: (0.0, 0.0),
        color_fn=lambda u, v, p: col4(0.25, 0.26, 0.21),
    )


def build_hatchlings():
    print("Building Sculpted Sea Turtle Hatchlings (Hero + Swarm)...")
    clear_scene()
    mat = make_pbr_material("TurtleHatchlingMat", roughness=0.42, metallic=0.04, use_vertex_color=True, coat=0.35)

    carapace = create_mesh_object("Carapace", *_build_hatchling_carapace(24, 24), material=mat, pivot_three=(0.0, 0.0, 0.0))
    head = create_mesh_object("Head", *_build_hatchling_head(14, 14, True), material=mat, pivot_three=(0.0, 0.72, 1.38))
    fl = create_mesh_object("FlipperFL", *_build_hatchling_front_flipper(-1.0, 14, 12), material=mat, pivot_three=(-1.00, 0.54, 0.86))
    fr = create_mesh_object("FlipperFR", *_build_hatchling_front_flipper(1.0, 14, 12), material=mat, pivot_three=(1.00, 0.54, 0.86))
    rl = create_mesh_object("FlipperRL", *_build_hatchling_rear_flipper(-1.0, 10, 10), material=mat, pivot_three=(-0.68, 0.44, -1.24))
    rr = create_mesh_object("FlipperRR", *_build_hatchling_rear_flipper(1.0, 10, 10), material=mat, pivot_three=(0.68, 0.44, -1.24))
    tail = create_mesh_object("Tail", *_build_hatchling_tail(5, 8), material=mat, pivot_three=(0.0, 0.44, -1.58))

    export_glb("hatchling_hero.glb", [carapace, head, fl, fr, rl, rr, tail])

    clear_scene()
    mat_s = make_pbr_material("TurtleSwarmMat", roughness=0.44, metallic=0.04, use_vertex_color=True, coat=0.30)
    merged = merge_part_data([
        _build_hatchling_carapace(14, 14),
        _build_hatchling_head(8, 10, True),
        _build_hatchling_front_flipper(-1.0, 8, 8),
        _build_hatchling_front_flipper(1.0, 8, 8),
        _build_hatchling_rear_flipper(-1.0, 6, 6),
        _build_hatchling_rear_flipper(1.0, 6, 6),
        _build_hatchling_tail(3, 6),
    ])
    swarm_obj = create_mesh_object("HatchlingSwarm", *merged, material=mat_s, pivot_three=(0.0, 0.0, 0.0))
    export_glb("hatchling_swarm.glb", [swarm_obj])
