"""
Shared Blender 5.3 coordinate helpers, PBR material builder, parametric lofting,
and glTF (.glb) export utilities for THE BOIL.
"""

import os
import math
import bpy
import bmesh
from mathutils import Vector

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

    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    # The UV seams on lofted turtle parts can leave Blender guessing which side is out.
    if material and material.name.startswith("Turtle"):
        bm.normal_update()
        remaining = set(bm.faces)
        while remaining:
            island = [remaining.pop()]
            for face in island:
                for edge in face.edges:
                    for neighbor in edge.link_faces:
                        if neighbor in remaining:
                            remaining.remove(neighbor)
                            island.append(neighbor)
            center = island[0].calc_center_median()
            volume = sum(face.calc_area() * face.normal.dot(face.calc_center_median() - center) for face in island)
            if volume < 0:
                bmesh.ops.reverse_faces(bm, faces=island)
    bm.to_mesh(mesh)
    bm.free()

    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))

    if uv0 is not None:
        uv_layer = mesh.uv_layers.new(name="UVMap")
        uv_data = uv_layer.data
        for poly in mesh.polygons:
            for li in poly.loop_indices:
                vi = mesh.loops[li].vertex_index
                uv_data[li].uv = uv0[vi]

    if uv1 is not None:
        uv_anim = mesh.uv_layers.new(name="UVAnim")
        uv_data = uv_anim.data
        for poly in mesh.polygons:
            for li in poly.loop_indices:
                vi = mesh.loops[li].vertex_index
                uv_data[li].uv = uv1[vi]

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
    verts, uv0, uv1, vcolors = [], [], [], []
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
