"""
Build the two performer avatars (public/avatars/*.glb) from MakeHuman assets.

Everything used here is free and open:
  - MPFB 2 (MakeHuman Plugin For Blender, GPL-3) generates the body and fits the assets
    https://extensions.blender.org/add-ons/mpfb/
  - MakeHuman base mesh, rig, skins, hair, eyes, eyebrows, eyelashes, clothes and shoes are
    CC0 (makehuman_system_assets_cc0.zip from http://files.makehumancommunity.org/asset_packs/)

Usage (Blender 4.2+ with the MPFB extension installed and the system asset pack unpacked
into MPFB's user data directory):

    blender -b --python scripts/make-avatars.py -- public/avatars

What the script does to each character:
  1. creates the human with MPFB's `default` rig (5-bone spine, metacarpals, 3-joint fingers,
     upper/lower arm twist bones), then fits eyes, brows, lashes, hair, clothes and shoes
  2. bakes the body shape, drops the helper geometry and the skin hidden under clothes
  3. subdivides body and clothes once so the fingers are smooth up close
  4. replaces MakeHuman's node materials with plain PBR materials glTF understands
  5. renames bones `x.L` -> `x_L` (three.js strips dots from node names) and adds a
     non-deforming `_tip` bone at the end of each fingertip so the runtime knows where the
     finger ends
  6. exports a binary glTF with WebP textures
"""

import os
import sys

import addon_utils
import bpy

CHARACTERS = {
    'violinist': {
        'phenotype': dict(gender=0.0, age=0.5, muscle=0.5, weight=0.45, height=0.65, proportions=0.7, cupsize=0.45, firmness=0.6),
        'race': {'asian': 0.0, 'caucasian': 1.0, 'african': 0.0},
        'skin': 'young_caucasian_female/young_caucasian_female.mhmat',
        'eyes': 'brown',
        'eyebrows': 'eyebrow010/eyebrow010.mhclo',
        'eyelashes': 'eyelashes02/eyelashes02.mhclo',
        'hair': 'ponytail01/ponytail01.mhclo',
        'clothes': ['female_elegantsuit01/female_elegantsuit01.mhclo', 'shoes03/shoes03.mhclo'],
        # a violinist's hand: long fingers so the 4th finger reaches its notes
        'targets': {'hand-fingers-length-incr': 0.35, 'hand-scale-incr': 0.1},
    },
    'cellist': {
        'phenotype': dict(gender=1.0, age=0.55, muscle=0.55, weight=0.5, height=0.6, proportions=0.65, cupsize=0.5, firmness=0.5),
        'race': {'asian': 1.0, 'caucasian': 0.0, 'african': 0.0},
        'skin': 'young_asian_male/young_asian_male.mhmat',
        'eyes': 'brownlight',
        'eyebrows': 'eyebrow001/eyebrow001.mhclo',
        'eyelashes': 'eyelashes01/eyelashes01.mhclo',
        'hair': 'short02/short02.mhclo',
        'clothes': ['male_elegantsuit01/male_elegantsuit01.mhclo', 'shoes03/shoes03.mhclo'],
        'targets': {'hand-fingers-length-incr': 0.2},
    },
}

# material name, roughness, metalness, largest texture side
LOOK = {
    'body': ('skin', 0.52, 0.0, 2048),
    'elegantsuit': ('suit', 0.78, 0.0, 2048),
    'shoes': ('shoes', 0.38, 0.0, 1024),
    'hair': ('hair', 0.55, 0.0, 1024),
    'ponytail': ('hair', 0.55, 0.0, 1024),
    'short': ('hair', 0.55, 0.0, 1024),
    'eyebrow': ('eyebrows', 0.8, 0.0, 512),
    'eyelashes': ('eyelashes', 0.8, 0.0, 512),
    'high-poly': ('eyes', 0.08, 0.0, 1024),
}

SUBDIVIDE = ('body', 'elegantsuit', 'shoes')
# clothes pushed out along their normals (metres) so limbs don't poke through when posed
LOOSEN = {'elegantsuit': 0.004}


def mpfb():
    addon_utils.enable('bl_ext.user_default.mpfb', default_set=True)
    from bl_ext.user_default.mpfb.services.humanservice import HumanService

    return HumanService


def look_for(name):
    for key, look in LOOK.items():
        if key in name:
            return key, look
    return None, None


def select_only(obj):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def apply_modifier(obj, mod):
    select_only(obj)
    with bpy.context.temp_override(object=obj):
        bpy.ops.object.modifier_apply(modifier=mod.name)


def subdivide(obj):
    mod = obj.modifiers.new('Subdivide', 'SUBSURF')
    mod.levels = 1
    mod.render_levels = 1
    mod.quality = 3
    select_only(obj)
    with bpy.context.temp_override(object=obj):
        bpy.ops.object.modifier_move_to_index(modifier=mod.name, index=0)
    apply_modifier(obj, mod)


def rebuild_material(obj):
    key, look = look_for(obj.name)
    old = obj.data.materials[0] if obj.data.materials else None
    images = [n.image for n in (old.node_tree.nodes if old and old.node_tree else []) if n.type == 'TEX_IMAGE' and n.image]
    diffuse = next((i for i in images if 'normal' not in i.name and '_ao' not in i.name), None)
    normal = next((i for i in images if 'normal' in i.name), None)
    name, rough, metal, side = look
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    for img in (diffuse, normal):
        if img and max(img.size) > side:
            img.scale(side, side)
    if diffuse:
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = diffuse
        nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
        if name in ('hair', 'eyebrows', 'eyelashes'):
            nt.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
    if normal:
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = normal
        tex.image.colorspace_settings.name = 'Non-Color'
        nm = nt.nodes.new('ShaderNodeNormalMap')
        nt.links.new(tex.outputs['Color'], nm.inputs['Color'])
        nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def build(HumanService, name, spec):
    info = HumanService._create_default_human_info_dict()
    info['phenotype'].update(spec['phenotype'])
    info['phenotype']['race'] = spec['race']
    info['rig'] = 'default'
    info['eyes'] = 'high-poly/high-poly.mhclo'
    info['eyebrows'] = spec['eyebrows']
    info['eyelashes'] = spec['eyelashes']
    info['hair'] = spec['hair']
    info['clothes'] = spec['clothes']
    info['skin_mhmat'] = spec['skin']
    info['skin_material_type'] = 'MAKESKIN'
    info['eyes_material_type'] = 'MAKESKIN'
    info['eyes_material_settings'] = {}
    info['targets'] = [{'target': f'{side}-{t}', 'value': v} for t, v in spec.get('targets', {}).items() for side in 'lr']
    info['name'] = name
    settings = HumanService.get_default_deserialization_settings()
    settings['subdiv_levels'] = 0
    body = HumanService.deserialize_from_dict(info, settings)
    armature = body.parent

    # eye colour: MPFB's MAKESKIN eyes use the default texture, swap in the chosen one
    for obj in armature.children:
        if 'high-poly' in obj.name and obj.data.materials:
            for n in obj.data.materials[0].node_tree.nodes:
                if n.type == 'TEX_IMAGE' and n.image:
                    path = os.path.join(os.path.dirname(n.image.filepath), f"{spec['eyes']}_eye.png")
                    if os.path.exists(bpy.path.abspath(path)):
                        n.image = bpy.data.images.load(path)

    # body: bake the shape, drop helper geometry and the skin hidden under the clothes
    select_only(body)
    if body.data.shape_keys:
        bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
    for mod in [m for m in body.modifiers if m.type == 'MASK']:
        apply_modifier(body, mod)
    for obj in list(armature.children):
        if obj.type != 'MESH':
            continue
        if any(k in obj.name for k in ('teeth', 'tongue')):
            bpy.data.objects.remove(obj)
            continue
        if any(k in obj.name for k in SUBDIVIDE):
            subdivide(obj)
        for key, amount in LOOSEN.items():
            if key in obj.name:
                mod = obj.modifiers.new('Loosen', 'DISPLACE')
                mod.strength = amount * 2  # no texture: displacement = (1 - mid level) * strength
                mod.mid_level = 0.5
                select_only(obj)
                with bpy.context.temp_override(object=obj):
                    bpy.ops.object.modifier_move_to_index(modifier=mod.name, index=0)
                apply_modifier(obj, mod)
        rebuild_material(obj)
        obj.name = f'{name}_{look_for(obj.name)[1][0]}'
        obj.data.name = obj.name

    # bone names without dots, plus fingertip markers
    for b in armature.data.bones:
        b.name = b.name.replace('.', '_')
    select_only(armature)
    bpy.ops.object.mode_set(mode='EDIT')
    eb = armature.data.edit_bones
    for side in ('L', 'R'):
        for n in range(1, 6):
            parent = eb[f'finger{n}-3_{side}']
            tip = eb.new(f'finger{n}-3_{side}_tip')
            tip.head = parent.tail
            tip.tail = parent.tail + (parent.tail - parent.head) * 0.3
            tip.parent = parent
            tip.use_deform = False
    bpy.ops.object.mode_set(mode='OBJECT')
    armature.name = name
    return armature


def main():
    argv = sys.argv[sys.argv.index('--') + 1 :] if '--' in sys.argv else []
    out_dir = os.path.abspath(argv[0] if argv else 'public/avatars')
    only = argv[1:]
    os.makedirs(out_dir, exist_ok=True)
    HumanService = mpfb()
    for name, spec in CHARACTERS.items():
        if only and name not in only:
            continue
        bpy.ops.wm.read_homefile(use_empty=True)
        armature = build(HumanService, name, spec)
        bpy.ops.object.select_all(action='DESELECT')
        armature.select_set(True)
        for c in armature.children:
            c.select_set(True)
        bpy.ops.export_scene.gltf(
            filepath=os.path.join(out_dir, f'{name}.glb'),
            export_format='GLB',
            use_selection=True,
            export_yup=True,
            export_apply=False,
            export_animations=False,
            export_morph=False,
            export_skins=True,
            export_image_format='WEBP',
            export_image_quality=85,
        )
        print('WROTE', name)


main()
