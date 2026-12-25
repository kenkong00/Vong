"""Blender 无头桥接：把 .blend 转成 three.js 可读的 .glb，或渲染卡片缩略图。

由 server.py 调用：
  blender.exe -b --factory-startup <file.blend> --python blender_bridge.py
环境变量：VONG_MODE = glb | thumb, VONG_IN, VONG_OUT
不修改原始 .blend 文件，所有处理仅在内存中进行。
"""
import math
import os

import bpy
from mathutils import Vector

MODE = os.environ.get("VONG_MODE", "glb")
OUT = os.environ.get("VONG_OUT", "")
VER = "blender-bridge-2"


def is_studio_ground(o):
    """判断是否是纯背景地面（仅用于出图，不该进 3D 查看器的取景范围）。"""
    if o.type != "MESH":
        return False
    nm = o.name.lower()
    if "摄影棚地面" in o.name:
        return True
    if "studio" in nm and ("ground" in nm or "地面" in nm or "floor" in nm):
        return True
    if (o.dimensions.z < 0.05 and max(o.dimensions.x, o.dimensions.y) > 8
            and any(k in nm for k in ("ground", "floor", "地面", "地板"))):
        return True
    # 超大纯平远景地板（如 640x400 的「远地_沙原」），会把自适应相机撑到看不见主体
    if o.dimensions.z < 0.1 and max(o.dimensions.x, o.dimensions.y) > 100:
        return True
    return False


def visible_bounds(exclude_ground=True):
    pts = []
    for o in bpy.data.objects:
        if o.type not in ("MESH", "CURVE", "FONT", "SURFACE"):
            continue
        if o.hide_render:
            continue
        if exclude_ground and is_studio_ground(o):
            continue
        for c in o.bound_box:
            pts.append(o.matrix_world @ Vector(c))
    if not pts:
        return None
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return lo, hi, (lo + hi) / 2, hi - lo


def export_glb():
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    grounds = [o for o in meshes if is_studio_ground(o)]
    removed = []
    if len(meshes) - len(grounds) >= 1:   # 至少留一个实体，避免把纯平面场景删空
        for o in grounds:
            removed.append(o.name)
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT,
        export_format="GLB",
        export_apply=True,
        export_animations=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_cameras=False,
        export_lights=False,
    )
    print("VONG_GLB_OK objects=%d removed_ground=%s" % (len(bpy.data.objects), removed))


def sync_diffuse_colors():
    """Workbench 降级用：把 Principled BSDF 的基色同步到 viewport diffuse_color。"""
    for m in bpy.data.materials:
        if not m.use_nodes or not m.node_tree:
            continue
        for n in m.node_tree.nodes:
            if n.type == "BSDF_PRINCIPLED":
                inp = n.inputs.get("Base Color")
                if inp and not inp.is_linked:
                    c = inp.default_value
                    m.diffuse_color = (c[0], c[1], c[2], 1.0)
                break


def render_thumb():
    scene = bpy.context.scene
    # 优先 EEVEE：能完整还原节点材质、贴图和作者布光；无 GPU 时降级 Workbench
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    eevee = "BLENDER_EEVEE" if "BLENDER_EEVEE" in engines else (
        "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "")
    scene.render.engine = eevee or "BLENDER_WORKBENCH"
    if not eevee:
        sync_diffuse_colors()
        scene.display.shading.light = "STUDIO"
        scene.display.shading.color_type = "MATERIAL"
        scene.display.shading.show_cavity = True
        scene.display.shading.show_shadows = False
        scene.display.shading.show_specular_highlight = True
        try:
            scene.world.color = (0.075, 0.085, 0.125)
        except Exception:
            pass
    scene.render.resolution_x = 480
    scene.render.resolution_y = 360
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 88

    # 成品资产普遍自带「相机_主视角」，直接沿用作者的构图；否则自动取景
    cam = None
    for o in bpy.data.objects:
        if o.type == "CAMERA" and "主视角" in o.name:
            cam = o
            break
    if cam is None:
        for o in bpy.data.objects:
            if o.type == "CAMERA":
                cam = o
                break

    if cam is None:
        b = visible_bounds(exclude_ground=True)
        ctr = b[2] if b else Vector((0, 0, 0))
        radius = (b[3].length / 2) if b else 1.0
        radius = max(radius, 0.1)
        cam_data = bpy.data.cameras.new("VONG_THUMB_CAM")
        cam = bpy.data.objects.new("VONG_THUMB_CAM", cam_data)
        scene.collection.objects.link(cam)
        cam.location = ctr + Vector((1.0, -1.3, 0.75)).normalized() * (radius * 2.6)
        cam.rotation_euler = (ctr - cam.location).to_track_quat("-Z", "Y").to_euler()
        cam_data.lens = 45
    scene.camera = cam
    scene.render.filepath = OUT
    try:
        bpy.ops.render.render(write_still=True)
    except Exception as exc:  # noqa: BLE001 - EEVEE 在无 GPU 环境偶发失败，退回 Workbench
        if scene.render.engine == "BLENDER_WORKBENCH":
            raise
        print("VONG_EEVEE_FALLBACK", str(exc))
        sync_diffuse_colors()
        scene.render.engine = "BLENDER_WORKBENCH"
        scene.display.shading.light = "STUDIO"
        scene.display.shading.color_type = "MATERIAL"
        scene.display.shading.show_cavity = True
        try:
            scene.world.color = (0.075, 0.085, 0.125)
        except Exception:
            pass
        bpy.ops.render.render(write_still=True)
    print("VONG_THUMB_OK engine=%s camera=%s" % (scene.render.engine, cam.name))


if __name__ == "__main__":
    if MODE == "thumb":
        render_thumb()
    else:
        export_glb()
