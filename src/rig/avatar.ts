import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { BONE_DEFS, DEFAULT_PROPORTIONS, FINGERS, HumanRig, LEFT_HAND, type HandModel, type Proportions } from './skeleton';

/**
 * A realistic MakeHuman avatar (CC0, built by `scripts/make-avatars.py`) driven by the
 * solver skeleton.
 *
 * The solver keeps working on `HumanRig` — MetaHuman bone names, T-pose bind with identity
 * rest orientations — but with the avatar's own arm and hand measurements (`measure`), so
 * what it solves for the fingers is exactly what the avatar's fingers can do. Every frame
 * the avatar copies the pose:
 *
 *   - Limbs (arms, hands, fingers, legs) are turned at load into the solver's T-pose: each
 *     bone is aligned so the direction to its child joint, and a roll axis, match the solver
 *     bone. Their joints sit on the solver's joints, so a fingertip the solver puts on a
 *     string is on the string.
 *   - Torso, neck, head and collarbones keep the avatar's natural shape and simply take the
 *     solver's rotations; the shoulder joint is pinned to the solver's shoulder each frame.
 *   - The forearm roll is spread over the two forearm bones so the wrist does not candy-wrap.
 */

export type AvatarKind = 'violin' | 'cello';
const FILES: Record<AvatarKind, string> = { violin: 'violinist.glb', cello: 'cellist.glb' };

/** The finger mesh ends a little beyond the pad that touches the string. */
const TIP_INSET = 0.004;

const loaded = new Map<AvatarKind, Promise<GLTF>>();
const measured = new Map<AvatarKind, Proportions>();

/** Solver bone → MakeHuman `default` rig bone. */
function boneMap(): Record<string, string> {
  const map: Record<string, string> = {
    pelvis: 'root',
    spine_01: 'spine05',
    spine_02: 'spine04',
    spine_03: 'spine03',
    spine_04: 'spine02',
    spine_05: 'spine01',
    neck_01: 'neck01',
    neck_02: 'neck02',
    head: 'head',
  };
  for (const s of ['l', 'r'] as const) {
    const S = s.toUpperCase();
    Object.assign(map, {
      [`clavicle_${s}`]: `clavicle_${S}`,
      [`upperarm_${s}`]: `upperarm01_${S}`,
      [`lowerarm_${s}`]: `lowerarm01_${S}`,
      [`hand_${s}`]: `wrist_${S}`,
      [`thumb_01_${s}`]: `finger1-1_${S}`,
      [`thumb_02_${s}`]: `finger1-2_${S}`,
      [`thumb_03_${s}`]: `finger1-3_${S}`,
      [`thigh_${s}`]: `upperleg01_${S}`,
      [`calf_${s}`]: `lowerleg01_${S}`,
      [`foot_${s}`]: `foot_${S}`,
    });
    FINGERS.forEach((f, i) => {
      map[`${f}_metacarpal_${s}`] = `metacarpal${i + 1}_${S}`;
      for (const k of [1, 2, 3]) map[`${f}_0${k}_${s}`] = `finger${i + 2}-${k}_${S}`;
    });
  }
  return map;
}
const MAP = boneMap();

/** Solver bones whose avatar bone keeps its natural orientation (only the motion is copied). */
const NATURAL = /^(pelvis|spine_0\d|neck_0\d|head|clavicle_[lr]|\w+_metacarpal_[lr])$/;
/** Avatar bones placed exactly on the solver's joints. */
const JOINT = /^(upperarm01|lowerarm01|wrist|finger\d-\d|upperleg01|lowerleg01|foot)_[LR]$/;
/** Avatar bones re-pinned onto the solver's joint every frame. */
const PINNED = /^upperarm01_[LR]$/;
/** Twist bones on a limb segment: placed proportionally between the two ends. */
function inChain(): Record<string, [string, string]> {
  const c: Record<string, [string, string]> = {};
  for (const S of ['L', 'R']) {
    c[`upperarm02_${S}`] = [`upperarm01_${S}`, `lowerarm01_${S}`];
    c[`lowerarm02_${S}`] = [`lowerarm01_${S}`, `wrist_${S}`];
    c[`upperleg02_${S}`] = [`upperleg01_${S}`, `lowerleg01_${S}`];
    c[`lowerleg02_${S}`] = [`lowerleg01_${S}`, `foot_${S}`];
  }
  return c;
}
const IN_CHAIN = inChain();
/** How much of the forearm's roll each forearm bone takes (the hand takes all of it). */
const FOREARM_TWIST: Record<string, number> = { lowerarm01: 0.15, lowerarm02: 0.65 };

const V = () => new THREE.Vector3();
const Q = () => new THREE.Quaternion();

/** Rotation whose X axis is `p` and whose Y axis is `s` made perpendicular to it. */
function basis(p: THREE.Vector3, s: THREE.Vector3): THREE.Quaternion {
  const x = p.clone().normalize();
  const y = s.clone().addScaledVector(x, -s.dot(x));
  if (y.lengthSq() < 1e-10) y.set(0, 0, 1).addScaledVector(x, -x.z);
  y.normalize();
  const z = V().crossVectors(x, y);
  return Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

interface Bind {
  pos: Record<string, THREE.Vector3>;
  quat: Record<string, THREE.Quaternion>;
  /** Avatar units → metres in the solver's world. */
  scale: number;
}

/** Bind pose of every bone relative to `space`, and the size that matches the solver. */
function readBind(scene: THREE.Object3D, space: THREE.Object3D): Bind {
  space.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(space.matrixWorld).invert();
  const pos: Record<string, THREE.Vector3> = {};
  const quat: Record<string, THREE.Quaternion> = {};
  const m = new THREE.Matrix4();
  const s = V();
  scene.traverse((o) => {
    if (!(o as THREE.Bone).isBone) return;
    pos[o.name] = V();
    quat[o.name] = Q();
    m.multiplyMatrices(inv, o.matrixWorld).decompose(pos[o.name], quat[o.name], s);
  });
  // stand the avatar so its shoulders are at the solver's shoulder height
  const shoulder = BONE_DEFS.find((d) => d.name === 'upperarm_l')!.pos[1];
  return { pos, quat, scale: shoulder / pos.upperarm01_L.y };
}

/** Frame of the left hand: X toward the middle knuckle, Y toward the index side. */
function handFrame(wrist: THREE.Vector3, middle: THREE.Vector3, index: THREE.Vector3, pinky: THREE.Vector3) {
  return basis(middle.clone().sub(wrist), index.clone().sub(pinky));
}

/** Arm and hand measurements of an avatar, expressed the way the solver describes a hand. */
function measure(gltf: GLTF): Proportions {
  const { pos: P, scale } = readBind(gltf.scene, gltf.scene);
  const D = LEFT_HAND;
  const v = (a: readonly number[]) => new THREE.Vector3(a[0], a[1], a[2]);
  const dHand = handFrame(V(), v(D.mcp.middle), v(D.mcp.index), v(D.mcp.pinky));
  const aHand = handFrame(P.wrist_L, P['finger3-1_L'], P['finger2-1_L'], P['finger5-1_L']);
  const toSolver = dHand.clone().multiply(aHand.clone().invert());
  const pt = (n: string) => P[n].clone().sub(P.wrist_L).applyQuaternion(toSolver).multiplyScalar(scale);
  const v3 = (v: THREE.Vector3) => [v.x, v.y, v.z] as [number, number, number];
  const len = (a: string, b: string) => P[a].distanceTo(P[b]) * scale;
  const hand: HandModel = { mcp: {} as HandModel['mcp'], lengths: {} as HandModel['lengths'], thumbRoot: [0, 0, 0], thumbDir: [1, 0, 0], thumbLengths: [0, 0, 0] };
  FINGERS.forEach((f, i) => {
    const n = (k: number) => `finger${i + 2}-${k}_L`;
    hand.mcp[f] = v3(pt(n(1)));
    hand.lengths[f] = [len(n(1), n(2)), len(n(2), n(3)), len(n(3), `${n(3)}_tip`) - TIP_INSET];
  });
  hand.thumbRoot = v3(pt('finger1-1_L'));
  hand.thumbDir = v3(pt('finger1-2_L').sub(pt('finger1-1_L')).normalize());
  hand.thumbLengths = [len('finger1-1_L', 'finger1-2_L'), len('finger1-2_L', 'finger1-3_L'), len('finger1-3_L', 'finger1-3_L_tip') - TIP_INSET];
  return {
    upperArm: len('upperarm01_L', 'lowerarm01_L'),
    forearm: len('lowerarm01_L', 'wrist_L'),
    hand,
  };
}

interface Slot {
  bone: THREE.Bone;
  /** Avatar parent slot index, or −1 for the top bone. */
  parent: number;
  /** Solver bone this one follows, if any. */
  driver: string | null;
  twist: number;
  pinned: boolean;
  /** Rotation in the T-pose (avatar space). */
  tq: THREE.Quaternion;
  /** Bind local rotation (bones that ride along with their parent). */
  lq: THREE.Quaternion;
  /** Local position in the T-pose. */
  lp: THREE.Vector3;
  /** This frame, in avatar space. */
  wq: THREE.Quaternion;
  wp: THREE.Vector3;
}

export class Avatar {
  readonly root = new THREE.Group();
  readonly meshes: THREE.SkinnedMesh[] = [];
  private slots: Slot[] = [];
  private topQInv = Q();
  private topInvM = new THREE.Matrix4();
  private scale: number;
  /** Top bone's offset from the solver pelvis in the T-pose (avatar space). */
  private rootOffset = V();
  private driverRot: Record<string, THREE.Quaternion> = {};
  private driverPos: Record<string, THREE.Vector3> = {};

  /** Load an avatar file and measure it (call before building the performer). */
  static preload(kind: AvatarKind): Promise<Proportions> {
    let p = loaded.get(kind);
    if (!p) {
      p = new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}avatars/${FILES[kind]}`);
      loaded.set(kind, p);
    }
    return p.then((gltf) => {
      if (!measured.has(kind)) measured.set(kind, measure(gltf));
      return measured.get(kind)!;
    });
  }

  /** Measurements of an avatar that has been preloaded (the mannequin's otherwise). */
  static proportions(kind: AvatarKind): Proportions {
    return measured.get(kind) ?? DEFAULT_PROPORTIONS;
  }

  static async create(kind: AvatarKind, rig: HumanRig): Promise<Avatar> {
    await Avatar.preload(kind);
    return new Avatar(await loaded.get(kind)!, rig);
  }

  constructor(
    gltf: GLTF,
    readonly rig: HumanRig,
  ) {
    const scene = SkeletonUtils.clone(gltf.scene);
    this.root.name = 'avatar';
    this.root.add(scene);
    const byName: Record<string, THREE.Bone> = {};
    scene.traverse((o) => {
      if ((o as THREE.Bone).isBone) byName[o.name] = o as THREE.Bone;
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) this.meshes.push(o as THREE.SkinnedMesh);
    });
    this.prepareMaterials();

    // ---- bind pose in avatar space (the root group's frame, before scaling)
    const { pos: bindPos, quat: bindQ, scale } = readBind(scene, this.root);
    this.scale = scale;
    const topBone = byName.root;
    const top = topBone.parent!;
    const topM = new THREE.Matrix4().copy(this.root.matrixWorld).invert().multiply(top.matrixWorld);
    const topQ = Q();
    topM.decompose(V(), topQ, V());
    this.topQInv.copy(topQ).invert();
    this.topInvM.copy(topM).invert();
    this.root.scale.setScalar(scale);

    // ---- the solver's rest pose, in avatar units
    const R = rig.rest;
    const H = rig.hand;
    const drv = (name: string) => R[name].clone().divideScalar(scale);
    const tipD = (name: string) => {
      const side = name.endsWith('_l') ? 1 : -1;
      if (name.startsWith('thumb')) {
        const d = new THREE.Vector3(...H.thumbDir).normalize();
        d.x *= side;
        return R[name].clone().addScaledVector(d, H.thumbLengths[2]).divideScalar(scale);
      }
      const f = name.split('_')[0] as (typeof FINGERS)[number];
      return R[name].clone().add(new THREE.Vector3(side * H.lengths[f][2], 0, 0)).divideScalar(scale);
    };
    const driverParent: Record<string, string | null> = {};
    for (const d of BONE_DEFS) driverParent[d.name] = d.parent;
    /** The joint a solver bone points at in its rest pose. */
    const childOf = (n: string): string | null => {
      const s = n.slice(-1);
      const base = n.slice(0, -2);
      const next: Record<string, string> = {
        upperarm: 'lowerarm',
        lowerarm: 'hand',
        hand: 'middle_01',
        thigh: 'calf',
        calf: 'foot',
        foot: 'ball',
        thumb_01: 'thumb_02',
        thumb_02: 'thumb_03',
      };
      if (next[base]) return `${next[base]}_${s}`;
      const [f, part] = base.split('_');
      if ((FINGERS as readonly string[]).includes(f) && part !== 'metacarpal' && part !== '03') return `${f}_0${Number(part) + 1}_${s}`;
      return null;
    };
    const driverPoint = (n: string): THREE.Vector3 | null => {
      const c = childOf(n);
      if (c) return drv(c);
      if (/_03_[lr]$/.test(n)) return tipD(n);
      return null;
    };
    const avatarPoint = (n: string): THREE.Vector3 | null => {
      const a = MAP[n];
      const S = a.slice(-1);
      if (n.startsWith('foot')) return bindPos[`toe3-1_${S}`];
      if (/_03_[lr]$/.test(n)) return bindPos[`${a}_tip`];
      const c = childOf(n);
      return c ? bindPos[MAP[c]] : null;
    };
    /** Roll-defining axis of a solver bone in its rest pose. */
    const secondary = (n: string): THREE.Vector3 => {
      if (n.startsWith('thumb')) {
        const side = n.endsWith('_l') ? 1 : -1;
        const d = new THREE.Vector3(...H.thumbDir).normalize();
        d.x *= side;
        const curl = new THREE.Vector3(side * 0.55, -0.55, -0.63).normalize();
        return V().crossVectors(d, curl);
      }
      return new THREE.Vector3(0, 0, 1);
    };

    // ---- G: solver rest frame → avatar bind frame, per mapped solver bone
    const G: Record<string, THREE.Quaternion> = {};
    for (const d of BONE_DEFS) {
      const n = d.name;
      const a = MAP[n];
      if (!a || !byName[a]) continue;
      const parentG = (driverParent[n] && G[driverParent[n]!]) || Q();
      const pa = NATURAL.test(n) ? null : avatarPoint(n);
      const pd = NATURAL.test(n) ? null : driverPoint(n);
      if (!pa || !pd) {
        G[n] = n.includes('metacarpal') || n === 'head' ? parentG.clone() : Q();
        continue;
      }
      let sd = secondary(n);
      let sa = sd.clone().applyQuaternion(parentG);
      if (n.startsWith('hand_')) {
        const s = n.slice(-1);
        const S = s.toUpperCase();
        sd = drv(`index_01_${s}`).sub(drv(`pinky_01_${s}`));
        sa = bindPos[`finger2-1_${S}`].clone().sub(bindPos[`finger5-1_${S}`]);
      }
      G[n] = basis(pa.clone().sub(bindPos[a]), sa).multiply(basis(pd.clone().sub(drv(n)), sd).invert());
    }

    // ---- T-pose rotations and positions
    const order: string[] = [];
    const index: Record<string, number> = {};
    const visit = (b: THREE.Bone) => {
      index[b.name] = order.length;
      order.push(b.name);
      b.children.forEach((c) => (c as THREE.Bone).isBone && visit(c as THREE.Bone));
    };
    visit(topBone);
    const toDriver: Record<string, string> = {};
    for (const [d, a] of Object.entries(MAP)) toDriver[a] = d;
    const parentOf = (n: string) => ((byName[n].parent as THREE.Bone).isBone ? byName[n].parent!.name : null);

    const tq: Record<string, THREE.Quaternion> = {};
    for (const n of order) {
      const d = toDriver[n];
      const parent = parentOf(n);
      if (d && G[d]) tq[n] = G[d].clone().invert().multiply(bindQ[n]);
      else if (parent) tq[n] = tq[parent].clone().multiply(byName[n].quaternion);
      else tq[n] = bindQ[n].clone();
    }
    // hips of the avatar onto the solver's hips; the torso keeps its own shape above them
    const hipMid = (a: THREE.Vector3, b: THREE.Vector3) => a.clone().add(b).multiplyScalar(0.5);
    const shift = hipMid(drv('thigh_l'), drv('thigh_r')).sub(hipMid(bindPos.upperleg01_L, bindPos.upperleg01_R));
    const tp: Record<string, THREE.Vector3> = {};
    for (const n of order) {
      const parent = parentOf(n);
      if (!parent) tp[n] = bindPos[n].clone().add(shift);
      else if (JOINT.test(n) && toDriver[n]) tp[n] = drv(toDriver[n]);
      else tp[n] = tp[parent].clone().add(byName[n].position.clone().applyQuaternion(tq[parent]));
    }
    for (const [n, [a, c]] of Object.entries(IN_CHAIN)) {
      if (!byName[n]) continue;
      const seg = bindPos[c].clone().sub(bindPos[a]);
      const t = THREE.MathUtils.clamp(bindPos[n].clone().sub(bindPos[a]).dot(seg) / seg.lengthSq(), 0, 1);
      tp[n] = tp[a].clone().lerp(tp[c], t);
    }
    this.rootOffset.copy(tp.root).sub(drv('pelvis'));

    for (const n of order) {
      const b = byName[n];
      const parent = parentOf(n);
      const lp = parent ? tp[n].clone().sub(tp[parent]).applyQuaternion(tq[parent].clone().invert()) : V();
      const short = n.replace(/_[LR]$/, '');
      this.slots.push({
        bone: b,
        parent: parent ? index[parent] : -1,
        driver: toDriver[n] ?? (short === 'lowerarm02' ? `lowerarm_${n.slice(-1).toLowerCase()}` : null),
        twist: FOREARM_TWIST[short] ?? -1,
        pinned: PINNED.test(n),
        tq: tq[n],
        lq: b.quaternion.clone(),
        lp,
        wq: Q(),
        wp: V(),
      });
    }
    for (const d of BONE_DEFS) {
      this.driverRot[d.name] = Q();
      this.driverPos[d.name] = V();
    }
    this.sync();
  }

  private prepareMaterials() {
    for (const mesh of this.meshes) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (['hair', 'eyebrows', 'eyelashes'].includes(mat.name)) {
        const hair = mat.name === 'hair';
        // hair cards are cut out (soft edges through MSAA), brows and lashes are blended
        mat.transparent = !hair;
        mat.alphaTest = hair ? 0.2 : 0.08;
        mat.alphaToCoverage = hair;
        mat.depthWrite = hair;
        mat.side = THREE.DoubleSide;
        mesh.castShadow = hair;
        if (!hair) mesh.renderOrder = 2;
      }
      if (mat.name === 'eyes') {
        // the outer shell is a clear cornea: its alpha lets the iris show through
        mat.transparent = true;
        mat.side = THREE.FrontSide;
        mesh.castShadow = false;
        mesh.renderOrder = 1;
      }
    }
  }

  /** See-through look while the skeleton overlay is on. */
  setGhost(on: boolean) {
    for (const mesh of this.meshes) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const base = (mat.userData.base ??= { transparent: mat.transparent, opacity: mat.opacity, depthWrite: mat.depthWrite });
      mat.transparent = on || base.transparent;
      mat.opacity = on ? 0.4 : base.opacity;
      mat.depthWrite = on ? false : base.depthWrite;
      mat.needsUpdate = true;
    }
  }

  private q1 = Q();
  private q2 = Q();
  private q3 = Q();
  private tw = Q();
  private v1 = V();

  /** Copy the solver skeleton's current pose onto the avatar. */
  sync() {
    const b = this.rig.bones;
    const s = this.scale;
    // solver pose relative to its root (its rest orientations are the identity)
    for (const d of BONE_DEFS) {
      const r = this.driverRot[d.name];
      const p = this.driverPos[d.name];
      const bone = b[d.name];
      if (d.parent) {
        r.copy(this.driverRot[d.parent]).multiply(bone.quaternion);
        p.copy(bone.position).applyQuaternion(this.driverRot[d.parent]).add(this.driverPos[d.parent]);
      } else {
        r.copy(bone.quaternion);
        p.copy(bone.position);
      }
    }
    for (const slot of this.slots) {
      const parent = slot.parent >= 0 ? this.slots[slot.parent] : null;
      // rotation
      if (slot.driver) {
        let d = this.driverRot[slot.driver];
        if (slot.twist >= 0) {
          // keep the elbow hinge, take only part of the forearm roll
          const side = slot.driver.slice(-1);
          const up = this.driverRot[`upperarm_${side}`];
          const rel = this.q1.copy(up).invert().multiply(this.driverRot[`lowerarm_${side}`]);
          const twist = this.tw.set(rel.x, 0, 0, rel.w).normalize();
          const swing = this.q2.copy(rel).multiply(this.q3.copy(twist).invert());
          twist.slerpQuaternions(this.q3.identity(), twist, slot.twist);
          d = this.q1.copy(up).multiply(swing).multiply(twist);
        }
        slot.wq.copy(d).multiply(slot.tq);
      } else {
        slot.wq.copy(parent ? parent.wq : this.q1.identity()).multiply(slot.lq);
      }
      // position
      if (!parent) {
        slot.wp.copy(this.rootOffset).applyQuaternion(this.driverRot.pelvis).add(this.v1.copy(this.driverPos.pelvis).divideScalar(s));
        slot.bone.position.copy(slot.wp).applyMatrix4(this.topInvM);
        slot.bone.quaternion.copy(this.topQInv).multiply(slot.wq);
        continue;
      }
      this.q2.copy(parent.wq).invert();
      if (slot.pinned) {
        slot.wp.copy(this.driverPos[slot.driver!]).divideScalar(s);
        slot.bone.position.copy(slot.wp).sub(parent.wp).applyQuaternion(this.q2);
      } else {
        slot.wp.copy(slot.lp).applyQuaternion(parent.wq).add(parent.wp);
        slot.bone.position.copy(slot.lp);
      }
      slot.bone.quaternion.copy(this.q2).multiply(slot.wq);
    }
  }
}
