"""
Blender 5.3 headless sculpted PBR .glb asset builder for THE BOIL.
Run with:
  blender --background --factory-startup --python assets/blender/build_assets.py

Coordinate convention:
  All geometry is authored in Three.js world space (+X right/left, +Y up, +Z forward)
  and converted to Blender via to_bl(x, y, z) = (x, -z, y) so glTF export (export_yup=True)
  outputs exact (+Y up, +Z forward) meshes with true anatomical joint pivots.

Exports into client/public/models/:
  - hatchling_hero.glb      (Articulated hero sea turtle: Carapace, Head, FlipperFL/FR/RL/RR, Tail)
  - hatchling_swarm.glb     (Matching-silhouette single indexed mesh with UVAnim joint weights)
  - predator_gull.glb       (Articulated Laughing Gull: Body, WingL/R Inner+Outer, Tail)
  - predator_crab.glb       (Articulated Ghost Crab: Carapace, ClawL/R, LegL0..3, LegR0..3)
  - predator_crab_soft.glb  (Accessibility Soft Crab plush variant)
  - predator_raccoon.glb    (Articulated Raccoon: Body, Head, Tail, LegFL/FR/RL/RR)
  - predator_shark.glb      (Streamlined Blacktip Reef Shark with UVAnim spine swim weights)
  - sealion.glb             (Galapagos Sea Lion: Body, NeckHead, FlipperL/R)
  - driftwood.glb           (Gnarled twisted weathered driftwood log with branch stubs)
  - rock_coastal.glb        (Eroded coastal rock boulder)
  - eggshell_half.glb       (Collapsed torn leathery eggshell cup)
  - lantern_post.glb        (Weathered boardwalk piling + caged coastal lantern)
  - seaweed_clump.glb       (Organic curved kelp fronds & bladders)
"""

import os
import math
import bpy
import bmesh
from mathutils import Vector, Matrix

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, "..", "..", "client", "public", "models"))
os.makedirs(OUT_DIR, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def to_bl(x, y, z):
    """Three.js (x, y_up, z_fwd) -> Blender (x, -z, y) for glTF export_yup=True."""
    return Vector((x, -z, y))


def srgb_to_linear(c):
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def col4(r, g, b, a=1.0):
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), a)


def smooth_hash(x, y, z):
    s = math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453
    return s - math.floor(s)


def organic_noise(x, y, z):
    return (
        math.sin(x * 1.7 + y * 2.3) * math.cos(z * 1.9 - x * 1.1) * 0.5
        + math.sin(y * 3.9 - z * 3.1 + x * 2.1) * 0.3
        + math.cos(x * 6.7 + z * 5.3 - y * 4.2) * 0.2
    )


def make_pbr_material(name, base_color=(1.0, 1.0, 1.0), roughness=0.55, metallic=0.0, use_vertex_color=True, coat=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Coat Weight" in bsdf.inputs and coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = 0.25

    if use_vertex_color:
        vc = nt.nodes.new("ShaderNodeVertexColor")
        vc.layer_name = "Color"
        nt.links.new(vc.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        bsdf.inputs["Base Color"].default_value = col4(*base_color)

    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def create_mesh_object(name, verts_three, faces, uv0=None, uv1=None, vcolors=None, material=None, pivot_three=(0.0, 0.0, 0.0)):
    """
    Create a smooth-shaded Blender mesh object whose origin sits at pivot_three
    and vertices are stored relative to that pivot (so runtime rotations pivot around exact joints!).
    """
    px, py, pz = pivot_three
    mesh = bpy.data.meshes.new(name + "_Mesh")
    bl_verts = [to_bl(v[0] - px, v[1] - py, v[2] - pz) for v in verts_three]
    mesh.from_pydata(bl_verts, [], faces)

    # Ensure consistent outward winding
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    # Smooth shading across all polygons
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))

    # UV0 (surface PBR mapping)
    if uv0 is not None:
        uv_layer = mesh.uv_layers.new(name="UVMap")
        uv_data = uv_layer.data
        for poly in mesh.polygons:
            for li in poly.loop_indices:
                vi = mesh.loops[li].vertex_index
                uv_data[li].uv = uv0[vi]

    # UV1 (custom GPU animation weights: regionId & normalized joint distance)
    if uv1 is not None:
        uv_anim = mesh.uv_layers.new(name="UVAnim")
        uv_data = uv_anim.data
        for poly in mesh.polygons:
            for li in poly.loop_indices:
                vi = mesh.loops[li].vertex_index
                uv_data[li].uv = uv1[vi]

    # Vertex Colors (COLOR_0)
    if vcolors is not None:
        ca = mesh.color_attributes.new(name="Color", type='FLOAT_COLOR', domain='CORNER')
        for poly in mesh.polygons:
            for li in poly.loop_indices:
                vi = mesh.loops[li].vertex_index
                ca.data[li].color = vcolors[vi]

    mesh.update()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = to_bl(px, py, pz)
    if material is not None:
        obj.data.materials.append(material)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def export_glb(filename, objects=None):
    filepath = os.path.join(OUT_DIR, filename)
    bpy.ops.object.select_all(action='DESELECT')
    targets = objects if objects is not None else list(bpy.context.scene.collection.objects)
    for o in targets:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format='GLB',
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_texcoords=True,
        export_attributes=True,
        export_materials='EXPORT',
    )
    tri_count = sum(len(o.data.polygons) for o in targets if o.type == 'MESH')
    size_kb = os.path.getsize(filepath) / 1024.0
    print(f"  exported {filename} ({len(targets)} parts, ~{tri_count} polys, {size_kb:.1f} KB)")


def build_lofted_tube(ring_fn, n_u, n_v, cap_start=True, cap_end=True, uv_scale=(1.0, 1.0), uv1_fn=None, color_fn=None):
    """
    Generic parametric loft generator.
    ring_fn(u, v) -> (x, y, z) where u in [0..1] along length, v in [0..1) around circumference.
    Returns (verts, faces, uv0, uv1, vcolors).
    """
    verts = []
    uv0 = []
    uv1 = []
    vcolors = []

    for iu in range(n_u + 1):
        u = iu / n_u
        for iv in range(n_v):
            v = iv / n_v
            p = ring_fn(u, v)
            verts.append(p)
            uv0.append((u * uv_scale[0], v * uv_scale[1]))
            uv1.append(uv1_fn(u, v, p) if uv1_fn else (0.0, 0.0))
            vcolors.append(color_fn(u, v, p) if color_fn else col4(0.5, 0.5, 0.5))

    faces = []
    for iu in range(n_u):
        r0 = iu * n_v
        r1 = (iu + 1) * n_v
        for iv in range(n_v):
            iv2 = (iv + 1) % n_v
            faces.append((r0 + iv, r1 + iv, r1 + iv2, r0 + iv2))

    if cap_start:
        c0 = [sum(verts[iv][k] for iv in range(n_v)) / n_v for k in range(3)]
        ci = len(verts)
        verts.append(tuple(c0))
        uv0.append((0.0, 0.5))
        uv1.append(uv1_fn(0.0, 0.5, tuple(c0)) if uv1_fn else (0.0, 0.0))
        vcolors.append(color_fn(0.0, 0.5, tuple(c0)) if color_fn else col4(0.5, 0.5, 0.5))
        for iv in range(n_v):
            iv2 = (iv + 1) % n_v
            faces.append((ci, iv2, iv))

    if cap_end:
        base = n_u * n_v
        c1 = [sum(verts[base + iv][k] for iv in range(n_v)) / n_v for k in range(3)]
        ci = len(verts)
        verts.append(tuple(c1))
        uv0.append((uv_scale[0], 0.5))
        uv1.append(uv1_fn(1.0, 0.5, tuple(c1)) if uv1_fn else (0.0, 0.0))
        vcolors.append(color_fn(1.0, 0.5, tuple(c1)) if color_fn else col4(0.5, 0.5, 0.5))
        for iv in range(n_v):
            iv2 = (iv + 1) % n_v
            faces.append((ci, base + iv, base + iv2))

    return verts, faces, uv0, uv1, vcolors


def merge_part_data(parts):
    """Merge multiple (verts, faces, uv0, uv1, vcolors) tuples into a single indexed mesh."""
    all_v, all_f, all_uv0, all_uv1, all_c = [], [], [], [], []
    offset = 0
    for v, f, u0, u1, c in parts:
        all_v.extend(v)
        all_uv0.extend(u0)
        all_uv1.extend(u1)
        all_c.extend(c)
        for poly in f:
            all_f.append(tuple(idx + offset for idx in poly))
        offset += len(v)
    return all_v, all_f, all_uv0, all_uv1, all_c


# ==============================================================================
# 1. ANATOMICAL SEA TURTLE HATCHLING (HERO + UNIFIED-SILHOUETTE SWARM)
# ==============================================================================

def _scute_relief(xn, zn):
    """
    Sculpted Caretta caretta / Green sea turtle hatchling carapace scute height & suture mask:
    - 5 central vertebral scutes with central dorsal keel
    - 4 pairs of lateral costal scutes with secondary lateral keels
    - Flared serrated marginal rim scutes
    Returns (relief_height, suture_depth, rim_factor)
    """
    ax = abs(xn)
    # 3 subtle longitudinal keels (signature loggerhead/green hatchling anatomy!)
    central_keel = math.exp(-((ax / 0.14) ** 2)) * 0.11 * max(0.0, 1.0 - zn * zn * 0.85)
    lateral_keel = math.exp(-(((ax - 0.44) / 0.14) ** 2)) * 0.075 * max(0.0, 1.0 - zn * zn * 0.9)

    # Transverse vertebral & costal scute suture grooves (5 along Z)
    z_groove = 0.0
    for zs in (-0.64, -0.32, 0.0, 0.34, 0.66):
        # Slight chevron curve across shell
        z_curve = zs - ax * 0.10
        d = abs(zn - z_curve)
        z_groove = max(z_groove, math.exp(-((d / 0.042) ** 2)))

    # Longitudinal suture grooves separating vertebral | costal | marginal scutes
    x_groove = 0.0
    # Zig-zag hexagonal boundary between vertebral & costal scutes
    zig = 0.045 * math.sin(zn * math.pi * 5.0)
    x_groove = max(x_groove, math.exp(-(((ax - (0.27 + zig)) / 0.036) ** 2)))
    # Marginal rim boundary
    r_ell = math.hypot(xn, zn)
    rim_groove = math.exp(-(((r_ell - 0.80) / 0.045) ** 2))

    # Scute pillowing between grooves
    suture = min(1.0, z_groove * 0.85 + x_groove * 0.9 + rim_groove * 0.95)
    pillow = (1.0 - suture) * 0.065 * max(0.0, 1.0 - r_ell * 0.85)
    rim_factor = max(0.0, min(1.0, (r_ell - 0.78) / 0.22))

    # Delicate serrated marginal edge around posterior half
    serration = 0.0
    if r_ell > 0.78 and zn < 0.4:
        ang = math.atan2(xn, zn)
        serration = 0.035 * max(0.0, math.sin(ang * 12.0)) * rim_factor

    relief = central_keel + lateral_keel + pillow - suture * 0.065 + serration
    return relief, suture, rim_factor


def _build_hatchling_carapace(n_u, n_v):
    """
    Heart/teardrop sea turtle carapace + cream-ochre plastron belly.
    Length ~3.45 units (z from -1.82 to +1.62), width ~2.75 units (x from -1.38 to +1.38),
    bottom resting cleanly at y = 0.16, crown at y ~ 1.48.
    """
    def ring_fn(u, v):
        # u: 0 (tail/pygal) -> 1 (front nuchal edge)
        zn = -1.0 + 2.0 * u  # -1..1
        # Heart/teardrop width profile: wider anteriorly (around zn = +0.22), tapering posteriorly!
        s = math.sqrt(max(0.0, 1.0 - zn * zn))
        teardrop = 0.88 + 0.20 * math.sin((zn + 0.25) * 1.45) - 0.10 * max(0.0, -zn)
        half_w = 1.38 * s * max(0.28, teardrop)
        z = zn * 1.72 - 0.08
        # Slight nuchal notch at front center
        if zn > 0.78:
            z -= 0.09 * ((zn - 0.78) / 0.22) ** 2

        ang = v * 2.0 * math.pi  # 0=right, pi/2=top, pi=left, 3pi/2=bottom
        ca = math.cos(ang)
        sa = math.sin(ang)
        x = ca * half_w
        xn = x / 1.42

        if sa >= 0.0:
            # Domed dorsal carapace with flared marginal rim
            dome = math.pow(sa, 0.74) * 1.02 * math.pow(max(0.02, 1.0 - zn * zn * 0.88), 0.45)
            relief, _, rim_f = _scute_relief(xn, zn)
            # Subtle upward flare at marginal rim
            flare = rim_f * 0.06 * (1.0 - sa)
            y = 0.44 + dome + relief * (0.45 + 0.55 * sa) + flare
            # Slightly widen flared rim
            x *= 1.0 + rim_f * 0.07 * (1.0 - sa)
        else:
            # Flat-convex sculpted cream plastron underneath (so flipped turtles look authentic!)
            belly_depth = math.pow(-sa, 0.72) * 0.28 * s
            # Two subtle plastron longitudinal ridges
            p_ridge = math.exp(-(((abs(xn) - 0.34) / 0.14) ** 2)) * 0.03 * (-sa)
            y = 0.44 - belly_depth - p_ridge
            # Plastron is slightly narrower than the overhanging carapace rim!
            x *= 0.84 + 0.16 * (1.0 + sa)

        return (x, y, z)

    def color_fn(u, v, p):
        zn = -1.0 + 2.0 * u
        ang = v * 2.0 * math.pi
        sa = math.sin(ang)
        xn = p[0] / 1.42
        # Keep lower-side marginal skirt & posterior pygal lip dark olive-umber so rear view has zero bright belly glare;
        # expose warm ochre-tan plastron cleanly on the flat underside (clearly visible when flipped!).
        plastron_mask = max(0.0, min(1.0, (-sa - 0.36) / 0.36)) * max(0.0, min(1.0, (zn + 0.72) / 0.28))
        if plastron_mask > 0.02:
            t = plastron_mask
            mottle = organic_noise(p[0] * 1.4, p[1] * 2.0, p[2] * 1.4) * 0.04
            r = 0.50 * t + 0.25 * (1.0 - t) + mottle
            g = 0.45 * t + 0.25 * (1.0 - t) + mottle
            b = 0.33 * t + 0.19 * (1.0 - t) + mottle * 0.8
            return col4(max(0.08, r), max(0.08, g), max(0.06, b))
        else:
            # Rich biological hatchling carapace: deep olive-umber-charcoal scutes with warm ochre sutures & pale margin!
            _, suture, rim_f = _scute_relief(xn, zn)
            n = organic_noise(p[0] * 1.8, p[1] * 2.5, p[2] * 1.8)
            # Base dark loggerhead/green olive-brown (NOT pitch black!)
            r = 0.26 + n * 0.045 - suture * 0.09 + rim_f * 0.12
            g = 0.27 + n * 0.040 - suture * 0.08 + rim_f * 0.11
            b = 0.21 + n * 0.030 - suture * 0.06 + rim_f * 0.08
            # Subtle lighter keratin highlights on central & lateral keels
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
    """
    Tapered fleshy neck + anatomically sculpted reptile sea-turtle head with brow ridge,
    slightly hooked beak, jaw taper, and glossy cornea eyes!
    Pivot at neck base: (0, 0.72, 1.38).
    """
    parts = []

    def ring_fn(u, v):
        # u: 0 (neck inside shell z=1.18) -> 1 (beak tip z=2.76)
        z = 1.18 + u * 1.58
        ang = v * 2.0 * math.pi
        ca = math.cos(ang)
        sa = math.sin(ang)

        # Neck narrows slightly then expands into domed cranium, then tapers to hooked beak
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
            # Slight reptilian downward hook on beak tip
            cy = 0.80 - 0.18 * (t ** 1.6)

        # Supraorbital brow ridge above eyes (around u=0.58..0.74, upper flanks)
        brow = math.exp(-(((u - 0.63) / 0.12) ** 2)) * max(0.0, sa) * math.exp(-(((abs(ca) - 0.65) / 0.30) ** 2)) * 0.08
        # Slight neck skin wrinkle rings
        wrinkle = math.sin(u * 26.0) * 0.022 * max(0.0, 1.0 - u * 2.4)

        x = ca * (rx + wrinkle + brow * 0.6)
        y = cy + sa * (ry + wrinkle + brow)
        # Flatten underside of jaw slightly
        if sa < 0.0:
            y += (-sa) * 0.06
        return (x, y, z)

    def color_fn(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        n = organic_noise(p[0] * 3.0, p[1] * 3.0, p[2] * 3.0) * 0.04
        # Pale warm throat & lower jaw, dark scaly olive-brown crown & cheeks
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
        # Recessed glossy dark cornea eyeballs with subtle warm-amber rim
        for side in (-1.0, 1.0):
            ex, ey, ez = side * 0.47, 0.90, 2.22
            er = 0.17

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
    """
    Swept crescent hydrofoil sea-turtle front flipper!
    Pivot at shoulder joint: (side * 1.00, 0.54, 0.86).
    Sweeps outward, curves smoothly backward at the elbow, tapers into a sleek
    scalloped blade with thick leading edge & knife-thin trailing edge.
    """
    region_id = 2.0 if side < 0 else 3.0

    def ring_fn(u, v):
        # u: 0 (shoulder socket) -> 1 (tapered crescent wingtip)
        # Span out to ~2.45 units from centerline (sleek real hatchling proportion!)
        out_x = side * (0.94 + math.pow(u, 0.82) * 1.58)
        # Sweeps forward at shoulder, then curves gracefully backward like an avian wing/hydrofoil!
        fwd_z = 0.90 + math.sin(u * math.pi * 0.88) * 0.42 - math.pow(u, 1.75) * 1.18
        # Slight downward arch so tip touches sand naturally
        arc_y = 0.56 - math.pow(u, 1.25) * 0.28 + math.sin(u * math.pi) * 0.06

        # Hydrofoil chord width (broad mid-blade, narrow wrist, pointed tip)
        chord = 0.54 * (0.72 + 0.55 * math.sin(u * math.pi * 0.85)) * math.pow(max(0.04, 1.0 - u * 0.94), 0.52)
        # Blade thickness (muscular shoulder -> thin hydrodynamic paddle)
        thick = 0.22 * math.pow(max(0.08, 1.0 - u * 0.84), 0.85)

        ang = v * 2.0 * math.pi
        # Local cross-section: ca along chord (+Z leading edge, -Z trailing), sa vertical
        ca = math.cos(ang)
        sa = math.sin(ang)
        # Airfoil camber: rounded thicker leading edge (ca>0), sharp trailing edge (ca<0)
        foil_t = thick * (0.75 + 0.35 * ca)
        # Subtle trailing edge scale scallops
        scallop = (0.04 * math.sin(u * 22.0)) if ca < -0.3 else 0.0

        # Slight dihedral twist along blade
        twist = -0.18 * u
        ct, st = math.cos(twist), math.sin(twist)
        dz = ca * chord + scallop
        dy = sa * foil_t
        tz = dz * ct - dy * st
        ty = dz * st + dy * ct

        return (out_x, arc_y + ty, fwd_z + tz)

    def color_fn(u, v, p):
        ang = v * 2.0 * math.pi
        sa = math.sin(ang)
        ca = math.cos(ang)
        # Pale trailing-edge & ventral cream trim (iconic real hatchling look!)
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
    """Webbed curved hind steering paddle pivoted at hip (side * 0.68, 0.44, -1.24)."""
    region_id = 4.0 if side < 0 else 5.0

    def ring_fn(u, v):
        out_x = side * (0.64 + math.pow(u, 0.85) * 0.82)
        back_z = -1.20 - math.pow(u, 0.92) * 0.88
        arc_y = 0.46 - u * 0.16
        # Fans out like a webbed rudder paddle then rounds smoothly at tip
        chord = 0.42 * (0.65 + 0.55 * math.sin(u * math.pi * 0.82)) * math.pow(max(0.08, 1.0 - u * 0.88), 0.45)
        thick = 0.15 * (1.0 - u * 0.68)

        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        # Angled slightly outward
        lx = ca * chord * 0.42 * side
        lz = ca * chord * 0.90
        ly = sa * thick
        return (out_x + lx, arc_y + ly, back_z + lz)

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
    # 1) HERO ARTICULATED GLB (high detail, exact joint pivots for runtime hierarchy!)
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

    # 2) UNIFIED-SILHOUETTE SWARM GLB (exact same anatomy & vertex colors, single indexed mesh + UVAnim weights!)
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


# ==============================================================================
# 2. SCULPTED ARTICULATED PREDATORS
# ==============================================================================

def build_gull():
    print("Building Sculpted Laughing Gull (predator_gull.glb)...")
    clear_scene()
    mat = make_pbr_material("GullMat", roughness=0.58, metallic=0.02, use_vertex_color=True)

    # Streamlined avian torso + curved neck + dark summer hood + hooked beak
    def body_ring(u, v):
        # u: 0 (tail base z=-7.2) -> 0.65 (chest/neck z=+5.0) -> 0.84 (head z=+8.4) -> 1.0 (beak tip z=+11.6)
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        if u < 0.62:
            t = u / 0.62
            z = -7.2 + t * 12.0
            profile = math.sin(t * math.pi)
            rx = 0.5 + 3.1 * math.pow(profile, 0.72)
            ry = 0.45 + 2.6 * math.pow(profile, 0.72)
            cy = 0.2 + 0.7 * math.sin(t * math.pi * 0.7)
        elif u < 0.84:
            t = (u - 0.62) / 0.22
            z = 4.8 + t * 3.8
            # Neck dips slightly then swells into streamlined gull head
            head_swell = math.sin(t * math.pi)
            rx = 1.65 + 0.65 * head_swell
            ry = 1.55 + 0.65 * head_swell
            cy = 1.0 + 1.15 * t
        else:
            t = (u - 0.84) / 0.16
            z = 8.6 + t * 3.2
            taper = max(0.06, 1.0 - t * 0.94)
            rx = 0.85 * taper
            ry = 0.72 * taper
            # Signature hooked gull bill tip!
            cy = 1.85 - 0.75 * (t ** 1.7)
        return (ca * rx, cy + sa * ry, z)

    def body_col(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        if u > 0.84:
            return col4(0.76, 0.24, 0.16)  # Deep crimson-red Laughing Gull beak!
        if u > 0.67:
            return col4(0.11, 0.13, 0.16)  # Iconic slate-black Laughing Gull hood!
        # Pearl-grey mantle on back, crisp snowy-white breast & underbelly
        if sa > 0.15:
            return col4(0.56, 0.60, 0.66)
        return col4(0.90, 0.91, 0.93)

    body_parts = [build_lofted_tube(body_ring, 24, 16, color_fn=body_col)]
    # Glossy dark eyes
    for side in (-1.0, 1.0):
        def eye_r(u, v, side=side):
            phi = (u - 0.5) * math.pi
            th = v * 2.0 * math.pi
            return (side * 1.55 + math.cos(phi) * math.cos(th) * 0.35, 2.35 + math.sin(phi) * 0.35, 7.6 + math.cos(phi) * math.sin(th) * 0.35)
        body_parts.append(build_lofted_tube(eye_r, 5, 8, color_fn=lambda u, v, p: col4(0.04, 0.04, 0.05)))

    body_obj = create_mesh_object("Body", *merge_part_data(body_parts), material=mat, pivot_three=(0.0, 0.0, 0.0))

    # Fanned avian wedge tail
    def tail_ring(u, v):
        z = -6.2 - u * 4.8
        w = 1.2 + u * 2.6
        t = 0.25 * (1.0 - u * 0.65)
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * w, 0.4 + math.sin(ang) * t - u * 0.2, z)

    tail_obj = create_mesh_object(
        "Tail",
        *build_lofted_tube(tail_ring, 6, 10, color_fn=lambda u, v, p: col4(0.90, 0.91, 0.93)),
        material=mat,
        pivot_three=(0.0, 0.4, -6.2),
    )

    # 2-stage articulated cambered gull wings (Inner humerus/ulna + Outer wrist/black primaries!)
    def make_wing(side, is_outer):
        x0 = 2.4 if not is_outer else 11.4
        span = 9.2 if not is_outer else 10.6
        pivot = (side * x0, 1.35 if not is_outer else 1.85, 0.8 if not is_outer else 1.5)

        def w_ring(u, v):
            x = side * (x0 + u * span)
            if not is_outer:
                # Inner wing sweeps slightly forward & arches upward (gull M-profile!)
                z_mid = 0.8 + u * 0.75
                y_mid = 1.35 + math.sin(u * math.pi * 0.5) * 0.55
                chord = 3.2 - u * 0.45
                thick = 0.52 * (1.0 - u * 0.35)
            else:
                # Outer wing sweeps sharply back & tapers to feathered primary tips
                z_mid = 1.55 - math.pow(u, 1.25) * 4.8
                y_mid = 1.90 - math.pow(u, 1.35) * 1.1
                chord = 2.75 * max(0.08, math.pow(1.0 - u * 0.92, 0.65))
                thick = 0.34 * max(0.12, 1.0 - u * 0.80)

            ang = v * 2.0 * math.pi
            ca, sa = math.cos(ang), math.sin(ang)
            # Cambered airfoil section + subtle feather scalloping on trailing edge
            camber = 0.22 * (1.0 - ca * ca) * (thick / 0.4)
            scallop = 0.18 * math.sin(u * 18.0) if (is_outer and ca < -0.4) else 0.0
            return (x, y_mid + sa * thick * (0.7 + 0.3 * ca) + camber, z_mid + ca * chord + scallop)

        def w_col(u, v, p):
            sa = math.sin(v * 2.0 * math.pi)
            if is_outer and u > 0.38:
                return col4(0.09, 0.11, 0.14)  # Iconic jet-black Laughing Gull primary tips!
            if sa > 0.0:
                return col4(0.55, 0.60, 0.66)  # Cool slate-grey upper wing covert
            return col4(0.88, 0.90, 0.92)  # Bright white underwing

        name = f"Wing{'L' if side < 0 else 'R'}_{'Outer' if is_outer else 'Inner'}"
        return create_mesh_object(name, *build_lofted_tube(w_ring, 10, 12, color_fn=w_col), material=mat, pivot_three=pivot)

    wl_in = make_wing(-1.0, False)
    wl_out = make_wing(-1.0, True)
    wr_in = make_wing(1.0, False)
    wr_out = make_wing(1.0, True)

    export_glb("predator_gull.glb", [body_obj, tail_obj, wl_in, wl_out, wr_in, wr_out])


def build_crab(soft_mode=False):
    fname = "predator_crab_soft.glb" if soft_mode else "predator_crab.glb"
    print(f"Building Sculpted Ghost Crab ({fname})...")
    clear_scene()
    mat = make_pbr_material("CrabMat", roughness=0.62 if soft_mode else 0.28, metallic=0.04, use_vertex_color=True, coat=0.0 if soft_mode else 0.45)

    # Sculpted square-oval Ghost Crab carapace with subtle H-groove & dorsal mottling
    def cara_ring(u, v):
        zn = -1.0 + 2.0 * u
        s = math.sqrt(max(0.0, 1.0 - zn * zn))
        # Ghost crab carapace is wide anteriorly (quadrate) and slightly narrower posteriorly
        quad = 0.88 + 0.22 * zn
        half_w = 6.8 * math.pow(s, 0.62) * max(0.35, quad)
        z = zn * 5.0
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        x = ca * half_w
        h_scale = 3.2 if soft_mode else 2.55
        # Subtle anatomical H-groove indentation in center of crab shell
        h_groove = math.exp(-((abs(x) - 1.6) ** 2) / 1.4 - (z ** 2) / 3.5) * 0.35 if (sa > 0 and not soft_mode) else 0.0
        y = 2.8 + sa * h_scale * math.pow(s, 0.5) - h_groove
        return (x, y, z)

    def cara_col(u, v, p):
        n = organic_noise(p[0] * 0.45, p[1] * 0.6, p[2] * 0.45)
        if soft_mode:
            return col4(0.84 + n * 0.04, 0.72 + n * 0.04, 0.56 + n * 0.04)
        # Translucent pale sandy-cream mottled ghost crab shell
        return col4(0.80 + n * 0.07, 0.74 + n * 0.06, 0.62 + n * 0.05)

    cara_parts = [build_lofted_tube(cara_ring, 14, 16, color_fn=cara_col)]

    # Vertical eyestalks + glossy jet-black corneas
    for side in (-1.0, 1.0):
        sh = 2.0 if soft_mode else 3.8
        def stalk_r(u, v, side=side, sh=sh):
            r = 0.46 if soft_mode else (0.34 + 0.14 * u)
            ang = v * 2.0 * math.pi
            return (side * (2.2 + u * 0.35) + math.cos(ang) * r, 4.6 + u * sh, 3.0 + math.sin(ang) * r)
        cara_parts.append(build_lofted_tube(stalk_r, 6, 8, color_fn=lambda u, v, p: col4(0.78, 0.72, 0.60)))

        def eye_r(u, v, side=side, sh=sh):
            phi = (u - 0.5) * math.pi
            th = v * 2.0 * math.pi
            er = 0.75 if soft_mode else 0.62
            return (side * 2.55 + math.cos(phi) * math.cos(th) * er * 0.85, 4.7 + sh + math.sin(phi) * er * 1.25, 3.1 + math.cos(phi) * math.sin(th) * er)
        cara_parts.append(build_lofted_tube(eye_r, 6, 8, color_fn=lambda u, v, p: col4(0.03, 0.035, 0.045)))

    objs = [create_mesh_object("Carapace", *merge_part_data(cara_parts), material=mat, pivot_three=(0.0, 0.0, 0.0))]

    # Asymmetric sculpted pincer claws (left = larger crusher claw, right = smaller cutter claw)
    for side, scale in ((-1.0, 1.15), (1.0, 0.90)):
        pivot = (side * 4.8, 2.2, 3.4)
        claw_parts = []
        # Arm + Palm + Fixed Finger
        def palm_r(u, v, side=side, sc=scale):
            x = side * (4.8 + math.sin(u * math.pi * 0.75) * 3.0 * sc - u * 0.8 * sc)
            z = 3.4 + u * 5.2 * sc
            y = 2.2 + math.sin(u * math.pi) * 0.7 * sc - u * 0.3
            rx = (0.95 + 1.35 * math.sin(u * math.pi * 0.85)) * sc * max(0.18, 1.0 - u * 0.75)
            ry = (0.85 + 1.05 * math.sin(u * math.pi * 0.85)) * sc * max(0.16, 1.0 - u * 0.78)
            ang = v * 2.0 * math.pi
            return (x + math.cos(ang) * rx, y + math.sin(ang) * ry, z)
        claw_parts.append(build_lofted_tube(palm_r, 10, 10, color_fn=lambda u, v, p: col4(0.84 - u * 0.06, 0.76 - u * 0.07, 0.62 - u * 0.08)))

        # Movable upper dactyl pincer blade
        if not soft_mode:
            def dactyl_r(u, v, side=side, sc=scale):
                x = side * (6.2 * sc - u * 1.6 * sc)
                z = 5.6 * sc + u * 3.2 * sc
                y = 3.1 * sc + math.sin(u * math.pi) * 0.55 - u * 0.9
                r = 0.55 * sc * max(0.14, 1.0 - u * 0.85)
                ang = v * 2.0 * math.pi
                return (x + math.cos(ang) * r, y + math.sin(ang) * r, z)
            claw_parts.append(build_lofted_tube(dactyl_r, 6, 8, color_fn=lambda u, v, p: col4(0.88, 0.82, 0.70)))

        objs.append(create_mesh_object(f"Claw{'L' if side < 0 else 'R'}", *merge_part_data(claw_parts), material=mat, pivot_three=pivot))

    # 8 articulated multi-segment bent crab walking legs (femur arches up -> knee -> tibia/tarsus touches sand y=0!)
    if not soft_mode:
        for side in (-1.0, 1.0):
            for i in range(4):
                z_base = 1.8 - i * 1.8
                z_splay = (1.5 - i) * 1.4
                pivot = (side * 5.6, 2.2, z_base)

                def leg_r(u, v, side=side, zb=z_base, zs=z_splay):
                    # u=0..0.42 femur rises slightly outward; u=0.42 knee bends sharply down to sand y=0.05 at u=1.0!
                    if u < 0.42:
                        t = u / 0.42
                        x = side * (5.6 + t * 4.4)
                        y = 2.2 + math.sin(t * math.pi * 0.6) * 1.65
                        z = zb + t * zs * 0.45
                        rad = 0.56 - t * 0.14
                    else:
                        t = (u - 0.42) / 0.58
                        x = side * (10.0 + t * 3.2)
                        y = 3.6 - math.pow(t, 1.15) * 3.55
                        z = zb + zs * (0.45 + t * 0.55)
                        rad = 0.42 * max(0.18, 1.0 - t * 0.78)
                    ang = v * 2.0 * math.pi
                    return (x + math.cos(ang) * rad * 0.6, y + math.sin(ang) * rad, z + math.cos(ang) * rad)

                objs.append(create_mesh_object(
                    f"Leg{'L' if side < 0 else 'R'}{i}",
                    *build_lofted_tube(leg_r, 10, 8, color_fn=lambda u, v, p: col4(0.76 - u * 0.12, 0.70 - u * 0.12, 0.58 - u * 0.10)),
                    material=mat,
                    pivot_three=pivot,
                ))

    export_glb(fname, objs)


def build_raccoon():
    print("Building Sculpted Coastal Raccoon (predator_raccoon.glb)...")
    clear_scene()
    mat = make_pbr_material("RaccoonMat", roughness=0.88, metallic=0.0, use_vertex_color=True)

    # Hunched organic furry quadruped torso
    def body_r(u, v):
        # u: 0 (rump z=-9.5) -> 1 (shoulders/chest z=+8.5)
        z = -9.5 + u * 18.0
        s = math.sin(u * math.pi)
        # Signature arched raccoon back (higher over haunches u=0.35)
        arch = 5.8 + 1.8 * math.sin(u * math.pi * 0.85) + 0.9 * math.exp(-(((u - 0.35) / 0.28) ** 2))
        rx = 1.2 + 5.2 * math.pow(s, 0.62)
        ry = 1.0 + 4.3 * math.pow(s, 0.62)
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        fur = organic_noise(ca * 3.0 + u * 5.0, sa * 3.0, z * 0.4) * 0.28
        return (ca * (rx + fur), arch + sa * (ry + fur), z)

    def body_col(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        n = organic_noise(p[0] * 0.5, p[1] * 0.5, p[2] * 0.5)
        # Grizzled salt-and-pepper grey-brown dorsal fur, darker spine, lighter flanks
        spine = max(0.0, sa - 0.35) * 0.14
        val = 0.36 + n * 0.07 - spine
        return col4(val * 1.04, val * 0.99, val * 0.93)

    body_obj = create_mesh_object("Body", *build_lofted_tube(body_r, 18, 16, color_fn=body_col), material=mat, pivot_three=(0.0, 0.0, 0.0))

    # Pointed head + bandit mask + rounded ears + wet black nose (pivoted at neck z=7.5)
    head_parts = []
    def head_r(u, v):
        # u: 0 (neck z=6.6) -> 0.55 (wide cheeks z=11.0) -> 1.0 (pointed nose z=15.6)
        z = 6.6 + u * 9.0
        if u < 0.52:
            t = u / 0.52
            rx = 3.0 + 1.6 * math.sin(t * math.pi * 0.85)
            ry = 2.8 + 1.1 * math.sin(t * math.pi * 0.85)
            cy = 7.4 + 0.8 * t
        else:
            t = (u - 0.52) / 0.48
            taper = max(0.14, math.pow(1.0 - t, 0.78))
            rx = 4.2 * taper
            ry = 3.5 * taper
            cy = 8.2 - 1.35 * (t ** 1.2)
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * rx, cy + math.sin(ang) * ry, z)

    def head_col(u, v, p):
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        if u > 0.90:
            return col4(0.05, 0.05, 0.06)  # Black wet nose!
        # Iconic black bandit mask across eyes/cheeks (u=0.45..0.72)
        if 0.44 < u < 0.74 and abs(ca) > 0.20 and -0.35 < sa < 0.58:
            return col4(0.07, 0.07, 0.08)
        # White muzzle & brow trim framing the bandit mask
        if u > 0.72 or (0.38 < u < 0.78 and sa > 0.56 and abs(ca) < 0.55):
            return col4(0.76, 0.74, 0.70)
        return col4(0.40, 0.38, 0.35)

    head_parts.append(build_lofted_tube(head_r, 14, 14, color_fn=head_col))
    # Rounded cream-rimmed ears
    for side in (-1.0, 1.0):
        def ear_r(u, v, side=side):
            r = 1.45 * math.sin(max(0.05, min(0.98, u)) * math.pi * 0.82) * (1.0 - u * 0.45)
            ang = v * 2.0 * math.pi
            return (side * (2.6 + u * 0.6) + math.cos(ang) * r * 0.85, 10.6 + u * 2.8, 9.6 + math.sin(ang) * r * 0.55)
        head_parts.append(build_lofted_tube(ear_r, 6, 8, color_fn=lambda u, v, p: col4(0.72, 0.70, 0.66) if u > 0.65 else col4(0.16, 0.15, 0.15)))

    head_obj = create_mesh_object("Head", *merge_part_data(head_parts), material=mat, pivot_three=(0.0, 7.6, 7.2))

    # Bushy black-and-grey ringed tail!
    def tail_r(u, v):
        z = -8.5 - u * 13.5
        y = 6.2 + math.sin(u * math.pi * 0.85) * 1.4 - u * 1.6
        r = 1.6 + 1.5 * math.sin(u * math.pi * 0.85) * max(0.2, 1.0 - u * 0.65)
        ang = v * 2.0 * math.pi
        return (math.cos(ang) * r, y + math.sin(ang) * r, z)

    def tail_col(u, v, p):
        band = math.sin(u * math.pi * 11.0)
        if band > 0.1 or u > 0.88:
            return col4(0.08, 0.08, 0.09)  # Black rings + black tip
        return col4(0.56, 0.53, 0.48)  # Warm grey-tan rings

    tail_obj = create_mesh_object("Tail", *build_lofted_tube(tail_r, 14, 10, color_fn=tail_col), material=mat, pivot_three=(0.0, 6.2, -8.5))

    # 4 Articulated Quadruped Legs with nimble dark paws (touching sand y=0!)
    leg_objs = []
    leg_specs = [
        ("LegFL", -3.4, 5.2, 5.4),
        ("LegFR", 3.4, 5.2, 5.4),
        ("LegRL", -3.8, 5.8, -5.6),
        ("LegRR", 3.8, 5.8, -5.6),
    ]
    for name, lx, ly, lz in leg_specs:
        is_rear = lz < 0
        def leg_r(u, v, lx=lx, ly=ly, lz=lz, is_rear=is_rear):
            y = ly * (1.0 - u)
            knee_z = (-1.1 if is_rear else 0.7) * math.sin(u * math.pi)
            paw_z = 1.2 * max(0.0, (u - 0.80) / 0.20)
            r = (1.65 if is_rear else 1.35) * (1.0 - u * 0.42) + (0.35 if u > 0.82 else 0.0)
            ang = v * 2.0 * math.pi
            return (lx + math.cos(ang) * r * 0.85, max(0.05, y), lz + knee_z + paw_z + math.sin(ang) * r)

        leg_objs.append(create_mesh_object(
            name,
            *build_lofted_tube(leg_r, 8, 8, color_fn=lambda u, v, p: col4(0.10, 0.10, 0.11) if u > 0.72 else col4(0.34, 0.33, 0.31)),
            material=mat,
            pivot_three=(lx, ly, lz),
        ))

    export_glb("predator_raccoon.glb", [body_obj, head_obj, tail_obj, *leg_objs])


def build_shark():
    print("Building Sculpted Blacktip Reef Shark (predator_shark.glb)...")
    clear_scene()
    mat = make_pbr_material("SharkMat", roughness=0.22, metallic=0.10, use_vertex_color=True, coat=0.65)
    parts = []

    # Sleek fusiform shark torso (z from +18.0 pointed snout to -20.0 tail peduncle)
    def body_r(u, v):
        # u: 0 (snout +18) -> 1 (peduncle -20)
        z = 18.0 - u * 38.0
        # Classic Carcharhinus torpedo profile: rapid rise to shoulders u=0.28, long muscular taper to tail!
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
        # Flattened snout underside & subtle gill-slit grooves at u=0.20..0.28
        gill = 0.0
        if 0.19 < u < 0.29 and abs(ca) > 0.65 and abs(sa) < 0.45:
            gill = -0.20 * max(0.0, math.sin((u - 0.19) * 160.0))
        y = sa * ry
        if u < 0.22 and sa < 0.0:
            y *= 0.68
        return (ca * (rx + gill), y, z)

    def body_col(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        # Signature countershading: bronze-slate dorsal fading sharply into pale ivory-white belly!
        if sa < -0.15:
            return col4(0.76, 0.79, 0.82)
        t = min(1.0, (sa + 0.15) / 0.45)
        r = 0.76 * (1.0 - t) + 0.26 * t
        g = 0.79 * (1.0 - t) + 0.31 * t
        b = 0.82 * (1.0 - t) + 0.35 * t
        return col4(r, g, b)

    # UVAnim encodes spine position s in [0..1] (0=snout, 1=tail tip) for smooth S-curve shader swim!
    parts.append(build_lofted_tube(body_r, 24, 16, uv1_fn=lambda u, v, p: (u * 0.78, 0.0), color_fn=body_col))

    # Iconic curved Blacktip First Dorsal Fin (slices dramatically above the foam!)
    def dorsal_r(u, v):
        # u: 0 (base y=3.6) -> 1 (swept blacktip apex y=12.2)
        y = 3.2 + u * 9.0
        z_mid = 3.2 - math.pow(u, 1.35) * 6.8
        chord = 4.2 * max(0.10, math.pow(1.0 - u * 0.88, 0.72))
        thick = 0.65 * (1.0 - u * 0.75)
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        return (sa * thick, y, z_mid + ca * chord)

    parts.append(build_lofted_tube(
        dorsal_r, 10, 10,
        uv1_fn=lambda u, v, p: (0.34, 0.0),
        color_fn=lambda u, v, p: col4(0.05, 0.06, 0.07) if u > 0.56 else col4(0.28, 0.32, 0.36),
    ))

    # Swept Blacktip Pectoral Fins
    for side in (-1.0, 1.0):
        def pec_r(u, v, side=side):
            x = side * (3.2 + u * 8.6)
            y = -1.8 - u * 2.1
            z_mid = 6.2 - math.pow(u, 1.15) * 7.8
            chord = 3.4 * max(0.12, math.pow(1.0 - u * 0.86, 0.68))
            thick = 0.48 * (1.0 - u * 0.72)
            ang = v * 2.0 * math.pi
            return (x, y + math.sin(ang) * thick, z_mid + math.cos(ang) * chord)

        parts.append(build_lofted_tube(
            pec_r, 8, 8,
            uv1_fn=lambda u, v, p: (0.28, 0.0),
            color_fn=lambda u, v, p: col4(0.05, 0.06, 0.07) if u > 0.62 else col4(0.29, 0.34, 0.38),
        ))

    # Asymmetrical Heterocercal Caudal Tail Fin (tall swept upper lobe + compact lower lobe)
    def tail_upper(u, v):
        y = 0.3 + u * 8.8
        z_mid = -18.5 - math.pow(u, 1.1) * 9.5
        chord = 2.8 * max(0.10, math.pow(1.0 - u * 0.88, 0.65))
        thick = 0.42 * (1.0 - u * 0.72)
        ang = v * 2.0 * math.pi
        return (math.sin(ang) * thick, y, z_mid + math.cos(ang) * chord)

    def tail_lower(u, v):
        y = -0.3 - u * 4.8
        z_mid = -18.5 - math.pow(u, 1.15) * 4.8
        chord = 2.1 * max(0.12, 1.0 - u * 0.86)
        thick = 0.36 * (1.0 - u * 0.72)
        ang = v * 2.0 * math.pi
        return (math.sin(ang) * thick, y, z_mid + math.cos(ang) * chord)

    parts.append(build_lofted_tube(
        tail_upper, 10, 8,
        uv1_fn=lambda u, v, p: (0.78 + u * 0.22, 0.0),
        color_fn=lambda u, v, p: col4(0.05, 0.06, 0.07) if u > 0.55 else col4(0.27, 0.32, 0.36),
    ))
    parts.append(build_lofted_tube(
        tail_lower, 6, 8,
        uv1_fn=lambda u, v, p: (0.78 + u * 0.14, 0.0),
        color_fn=lambda u, v, p: col4(0.06, 0.07, 0.08) if u > 0.55 else col4(0.32, 0.36, 0.40),
    ))

    shark_obj = create_mesh_object("Shark", *merge_part_data(parts), material=mat, pivot_three=(0.0, 0.0, 0.0))
    export_glb("predator_shark.glb", [shark_obj])


def build_sealion():
    print("Building Sculpted Galápagos Sea Lion (sealion.glb)...")
    clear_scene()
    mat = make_pbr_material("SeaLionMat", roughness=0.30, metallic=0.06, use_vertex_color=True, coat=0.55)

    # Chunky smooth coastal marine mammal body resting on wet sand (with tucked hind flippers)
    def body_r(u, v):
        z = -24.0 + u * 42.0
        s = math.sin(u * math.pi)
        rx = 2.0 + 11.2 * math.pow(s, 0.65) * (0.75 + 0.35 * u)
        ry = 1.6 + 8.4 * math.pow(s, 0.65)
        ang = v * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        # Flattened belly resting snugly on sand
        y = 7.4 + sa * ry * (0.68 if sa < 0 else 1.0)
        return (ca * rx, max(0.8, y), z)

    body_obj = create_mesh_object(
        "Body",
        *build_lofted_tube(body_r, 18, 16, color_fn=lambda u, v, p: col4(0.28, 0.24, 0.20)),
        material=mat,
        pivot_three=(0.0, 0.0, 0.0),
    )

    # Connected thick curving Neck + Whiskered Muzzle (pivoted cleanly INSIDE shoulders so it NEVER detaches!)
    neck_parts = []
    def neck_r(u, v):
        # u: 0 (deep inside chest z=11, y=7.5) -> 0.68 (crown z=22, y=13.5) -> 1.0 (muzzle tip z=28.5, y=12.4)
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

    # Swept curved fore-flippers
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


# ==============================================================================
# 3. SCULPTED COASTAL ENVIRONMENT PROPS
# ==============================================================================

def build_driftwood():
    print("Building Weathered Driftwood Log (driftwood.glb)...")
    clear_scene()
    mat = make_pbr_material("DriftwoodMat", roughness=0.90, metallic=0.0, use_vertex_color=True)
    parts = []

    # Normalized unit log: length = 1.0 (x from -0.5 to +0.5), radius ~ 1.0 (scaled cleanly per instance!)
    def trunk_r(u, v):
        x = -0.5 + u
        # Gentle organic S-bend & bow
        bend_z = math.sin(u * math.pi * 1.4) * 0.08
        bend_y = math.sin(u * math.pi) * 0.10
        # Natural taper + gnarled root flare at u=0, broken taper at u=1
        rad = 0.85 + 0.35 * ((1.0 - u) ** 2.2) - 0.18 * (u ** 1.8)
        ang = v * 2.0 * math.pi
        # Twisted longitudinal fluting & weathered bark knots
        flute = 0.12 * math.sin(ang * 5.0 + u * 4.5) + 0.07 * math.cos(ang * 9.0 - u * 7.0)
        knot = 0.14 * math.exp(-(((u - 0.34) / 0.08) ** 2 + ((ang - 1.1) / 0.6) ** 2))
        r = rad * (1.0 + flute + knot)
        return (x, bend_y + math.sin(ang) * r, bend_z + math.cos(ang) * r)

    def wood_col(u, v, p):
        sa = math.sin(v * 2.0 * math.pi)
        n = organic_noise(p[0] * 8.0, p[1] * 2.0, p[2] * 2.0)
        # Sun-bleached silver-grey top, damp darker brown buried underside!
        bleach = 0.56 + max(0.0, sa) * 0.22 + n * 0.06
        return col4(bleach * 0.72, bleach * 0.67, bleach * 0.59)

    parts.append(build_lofted_tube(trunk_r, 20, 16, uv_scale=(2.5, 1.5), color_fn=wood_col))

    # Two natural broken branch stubs protruding organically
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

    # Start from subdivided icosphere deformed by multi-scale sedimentary strata & marine erosion
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.0)
    verts_t = []
    uv0 = []
    vcols = []
    for v in bm.verts:
        p = v.co
        # Convert to Three.js coords directly
        x, y, z = p.x, p.y, p.z
        # Flatten bottom slightly so rock seats naturally in sand
        if y < -0.25:
            y = -0.25 + (y + 0.25) * 0.45
        # Sedimentary terraces + angular faceted cliff ridges
        strata = 0.08 * math.sin(y * 7.5 + organic_noise(x * 2.0, y * 2.0, z * 2.0) * 1.4)
        crag = 0.22 * organic_noise(x * 1.6, y * 1.6, z * 1.6) + 0.11 * abs(organic_noise(x * 3.8, y * 3.2, z * 3.8))
        scale = 0.88 + crag + strata
        rx, ry, rz = x * scale, y * scale, z * scale
        verts_t.append((rx, ry, rz))
        # Spherical UV mapping
        u_coord = 0.5 + math.atan2(rz, rx) / (2.0 * math.pi)
        v_coord = 0.5 - math.asin(max(-1.0, min(1.0, ry / max(0.01, math.hypot(rx, ry, rz))))) / math.pi
        uv0.append((u_coord * 2.0, v_coord * 2.0))
        # Wet tide-line darkening near base, lighter mineral weathered crown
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

    # Collapsed creased spherical shell cup with organically jagged torn rim!
    n_u, n_v = 10, 20
    verts, faces, uv0, vcols = [], [], [], []
    for iu in range(n_u + 1):
        u = iu / n_u  # 0 (bottom) -> 1 (jagged torn lip)
        for iv in range(n_v):
            v = iv / n_v
            ang = v * 2.0 * math.pi
            # Organic jagged tear lip height around rim
            jag = 0.14 * math.sin(ang * 5.0 + 0.4) + 0.09 * math.cos(ang * 9.0 - 0.8) + 0.06 * math.sin(ang * 13.0)
            max_phi = math.pi * (0.58 + jag)
            phi = u * max_phi
            r = 2.25 * (1.0 + 0.05 * math.sin(ang * 3.0 + u * 4.0) - 0.06 * (u ** 2))
            x = math.sin(phi) * math.cos(ang) * r
            z = math.sin(phi) * math.sin(ang) * r
            y = (1.0 - math.cos(phi)) * r * 0.82
            verts.append((x, y, z))
            uv0.append((v * 2.0, u))
            # Slightly sandy exterior base, warm parchment lip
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

    # Weathered octagonal timber post (height 94) + angled seaward bracket arm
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

    # Hooded coastal dark-bronze lantern cap + base ring hanging at z=+14, y=82..90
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

    # 26 organically scattered, intertwined, twisted dark-olive coastal wrack ribbons (no radial star hub!)
    for k in range(26):
        seed_a = k * 2.39996  # golden angle scatter across patch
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
            # Keep strands organically contained within patch footprint
            rad = math.hypot(cx, cz)
            if rad > 1.02:
                cx *= 1.02 / rad
                cz *= 1.02 / rad
            # Low tangled mat height undulating gently over sand
            cy = 0.025 + math.sin(u * math.pi) * lf + 0.018 * math.sin(u * 12.0 + idx * 1.7)
            w = rw * (0.35 + 0.85 * math.sin(max(0.05, min(0.96, u)) * math.pi))
            t = 0.016
            # Slight corkscrew twist along each kelp strand
            twist = u * 1.9 + idx * 0.6
            ang = v * 2.0 * math.pi + twist
            ca, sa = math.cos(ang), math.sin(ang)
            nx, nz = -math.sin(a), math.cos(a)
            ruffle = 0.012 * math.sin(u * 16.0 + idx) * ca
            return (cx + nx * ca * w, max(0.01, cy + sa * t + ruffle), cz + nz * ca * w)

        # Natural damp olive-brown / kelp-umber variation (dark, earthy, zero neon or silver)
        hue_shift = (k % 5) * 0.014
        parts.append(build_lofted_tube(
            frond_r, 8, 5,
            color_fn=lambda u, v, p, hs=hue_shift: col4(
                0.11 + hs + u * 0.04,
                0.15 + hs * 1.1 + u * 0.05,
                0.07 + u * 0.02,
            ),
        ))

    # 16 tiny golden-brown Sargassum air bladders (pneumatocysts) nestled in the tangled wrack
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

        parts.append(build_lofted_tube(
            bladder_r, 4, 6,
            color_fn=lambda u, v, p: col4(0.24, 0.21, 0.09),
        ))

    obj = create_mesh_object("SeaweedClump", *merge_part_data(parts), material=mat, pivot_three=(0.0, 0.0, 0.0))
    export_glb("seaweed_clump.glb", [obj])


def main():
    print(f"Exporting Blender 5.3 sculpted PBR .glb assets to {OUT_DIR}")
    build_hatchlings()
    build_gull()
    build_crab(soft_mode=False)
    build_crab(soft_mode=True)
    build_raccoon()
    build_shark()
    build_sealion()
    build_driftwood()
    build_rock()
    build_eggshell_half()
    build_lantern_post()
    build_seaweed_clump()
    print("All sculpted .glb models exported successfully.")


if __name__ == "__main__":
    main()
