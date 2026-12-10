import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * A basic humanoid whose bones carry the Unreal / MetaHuman body-skeleton names and
 * hierarchy (root → pelvis → spine_01..05 → neck/head, clavicle → upperarm → lowerarm →
 * hand → finger chains, thigh → calf → foot → ball).
 *
 * Conventions, chosen to make retargeting trivial:
 *   - metres, Y up, the character faces +Z, its left side is +X
 *   - bind pose is a T-pose with the palms down
 *   - every bone's rest orientation is the identity, so a bone's rotation relative to the
 *     character root is exactly "how far this body part is turned away from the T-pose"
 * Twist / corrective / face bones of the full MetaHuman skeleton are left out; they are
 * driven procedurally in Unreal.
 */

export const FINGERS = ['index', 'middle', 'ring', 'pinky'] as const;
export type FingerName = (typeof FINGERS)[number];

type V3 = [number, number, number];

export interface HandModel {
  /** Knuckle (finger_01) position in the hand's frame. */
  mcp: Record<FingerName, V3>;
  /** Phalanx lengths. */
  lengths: Record<FingerName, V3>;
  thumbRoot: V3;
  thumbDir: V3;
  thumbLengths: V3;
}

/** Left hand, in the hand bone's frame: fingers along +X, palm facing −Y, thumb side +Z. */
export const LEFT_HAND: HandModel = {
  mcp: {
    index: [0.092, -0.002, 0.027],
    middle: [0.095, 0, 0.005],
    ring: [0.089, -0.002, -0.015],
    pinky: [0.078, -0.005, -0.033],
  },
  lengths: {
    index: [0.043, 0.026, 0.022],
    middle: [0.047, 0.03, 0.023],
    ring: [0.043, 0.028, 0.022],
    pinky: [0.034, 0.021, 0.02],
  },
  thumbRoot: [0.022, -0.01, 0.024],
  thumbDir: [0.5, -0.3, 0.81],
  thumbLengths: [0.044, 0.033, 0.028],
};

/**
 * The measurements the solver depends on. The defaults describe the mannequin; a realistic
 * avatar supplies its own (see `avatar.ts`) so the solved fingertips land on its fingers.
 */
export interface Proportions {
  upperArm: number;
  forearm: number;
  hand: HandModel;
}

export const DEFAULT_PROPORTIONS: Proportions = { upperArm: 0.315, forearm: 0.26, hand: LEFT_HAND };

interface BoneDef {
  name: string;
  parent: string | null;
  pos: V3; // rest position in character space
}

const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};

function boneDefs(body: Proportions = DEFAULT_PROPORTIONS): BoneDef[] {
  const HAND = body.hand;
  const elbowX = 0.185 + body.upperArm;
  const wristX = elbowX + body.forearm;
  const defs: BoneDef[] = [
    { name: 'root', parent: null, pos: [0, 0, 0] },
    { name: 'pelvis', parent: 'root', pos: [0, 0.96, 0] },
    { name: 'spine_01', parent: 'pelvis', pos: [0, 1.0, 0] },
    { name: 'spine_02', parent: 'spine_01', pos: [0, 1.07, 0] },
    { name: 'spine_03', parent: 'spine_02', pos: [0, 1.15, 0] },
    { name: 'spine_04', parent: 'spine_03', pos: [0, 1.25, 0] },
    { name: 'spine_05', parent: 'spine_04', pos: [0, 1.35, 0] },
    { name: 'neck_01', parent: 'spine_05', pos: [0, 1.47, 0] },
    { name: 'neck_02', parent: 'neck_01', pos: [0, 1.52, 0.004] },
    { name: 'head', parent: 'neck_02', pos: [0, 1.57, 0.008] },
  ];
  for (const side of ['l', 'r'] as const) {
    const m = side === 'l' ? 1 : -1;
    const P = (x: number, y: number, z: number): V3 => [m * x, y, z];
    defs.push(
      { name: `clavicle_${side}`, parent: 'spine_05', pos: P(0.02, 1.43, 0.02) },
      { name: `upperarm_${side}`, parent: `clavicle_${side}`, pos: P(0.185, 1.43, 0) },
      { name: `lowerarm_${side}`, parent: `upperarm_${side}`, pos: P(elbowX, 1.43, 0) },
      { name: `hand_${side}`, parent: `lowerarm_${side}`, pos: P(wristX, 1.43, 0) },
      { name: `thigh_${side}`, parent: 'pelvis', pos: P(0.095, 0.92, 0) },
      { name: `calf_${side}`, parent: `thigh_${side}`, pos: P(0.095, 0.5, 0) },
      { name: `foot_${side}`, parent: `calf_${side}`, pos: P(0.095, 0.08, 0) },
      { name: `ball_${side}`, parent: `foot_${side}`, pos: P(0.095, 0.02, 0.13) },
    );
    const hand: V3 = [wristX, 1.43, 0];
    const H = (v: V3): V3 => P(hand[0] + v[0], hand[1] + v[1], hand[2] + v[2]);
    for (const f of FINGERS) {
      const k = HAND.mcp[f];
      const L = HAND.lengths[f];
      defs.push(
        { name: `${f}_metacarpal_${side}`, parent: `hand_${side}`, pos: H([0.03, 0, k[2] * 0.6]) },
        { name: `${f}_01_${side}`, parent: `${f}_metacarpal_${side}`, pos: H(k) },
        { name: `${f}_02_${side}`, parent: `${f}_01_${side}`, pos: H([k[0] + L[0], k[1], k[2]]) },
        { name: `${f}_03_${side}`, parent: `${f}_02_${side}`, pos: H([k[0] + L[0] + L[1], k[1], k[2]]) },
      );
    }
    const d = norm(HAND.thumbDir);
    const r = HAND.thumbRoot;
    const tl = HAND.thumbLengths;
    const along = (s: number): V3 => [r[0] + d[0] * s, r[1] + d[1] * s, r[2] + d[2] * s];
    defs.push(
      { name: `thumb_01_${side}`, parent: `hand_${side}`, pos: H(along(0)) },
      { name: `thumb_02_${side}`, parent: `thumb_01_${side}`, pos: H(along(tl[0])) },
      { name: `thumb_03_${side}`, parent: `thumb_02_${side}`, pos: H(along(tl[0] + tl[1])) },
    );
  }
  return defs;
}

export const BONE_DEFS = boneDefs();
export const BONE_NAMES = BONE_DEFS.map((d) => d.name);

// ------------------------------------------------------------------------------------------
// Mannequin mesh: rigid primitives, each fully weighted to one bone, merged into a single
// skinned mesh so the result exports as an ordinary skeletal mesh.
// ------------------------------------------------------------------------------------------

function weighted(geom: THREE.BufferGeometry, bone: number): THREE.BufferGeometry {
  const g = geom;
  const n = g.attributes.position.count;
  const idx = new Uint16Array(n * 4);
  const w = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    idx[i * 4] = bone;
    w[i * 4] = 1;
  }
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));
  return g;
}

const UP = new THREE.Vector3(0, 1, 0);

function limb(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number, seg = 14): THREE.BufferGeometry[] {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const q = new THREE.Quaternion().setFromUnitVectors(UP, dir.clone().normalize());
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const cyl = new THREE.CylinderGeometry(rb, ra, len, seg, 1, true);
  cyl.applyQuaternion(q).translate(mid.x, mid.y, mid.z);
  const sa = new THREE.SphereGeometry(ra, seg, Math.max(6, seg >> 1)).translate(a.x, a.y, a.z);
  const sb = new THREE.SphereGeometry(rb, seg, Math.max(6, seg >> 1)).translate(b.x, b.y, b.z);
  return [cyl, sa, sb];
}

function blob(c: V3, r: V3, seg = 20): THREE.BufferGeometry {
  return new THREE.SphereGeometry(1, seg, Math.max(8, Math.round(seg * 0.7))).scale(r[0], r[1], r[2]).translate(c[0], c[1], c[2]);
}

export class HumanRig {
  readonly group = new THREE.Group();
  readonly bones: Record<string, THREE.Bone> = {};
  /** Rest position of every bone in character space. */
  readonly rest: Record<string, THREE.Vector3> = {};
  readonly skeleton: THREE.Skeleton;
  readonly mesh: THREE.SkinnedMesh;
  readonly upperArm: number;
  readonly forearm: number;
  /** Hand measurements (left hand; the right one is its mirror image). */
  readonly hand: HandModel;

  constructor(color: THREE.ColorRepresentation, body: Proportions = DEFAULT_PROPORTIONS) {
    const list: THREE.Bone[] = [];
    const index: Record<string, number> = {};
    this.hand = body.hand;
    const LEFT_HAND = body.hand;
    boneDefs(body).forEach((d, i) => {
      const bone = new THREE.Bone();
      bone.name = d.name;
      this.bones[d.name] = bone;
      this.rest[d.name] = new THREE.Vector3(...d.pos);
      index[d.name] = i;
      list.push(bone);
      if (d.parent) {
        this.bones[d.parent].add(bone);
        bone.position.copy(this.rest[d.name]).sub(this.rest[d.parent]);
      }
    });
    this.upperArm = this.rest.lowerarm_l.distanceTo(this.rest.upperarm_l);
    this.forearm = this.rest.hand_l.distanceTo(this.rest.lowerarm_l);

    const parts: THREE.BufferGeometry[] = [];
    const add = (bone: string, ...g: THREE.BufferGeometry[]) => g.forEach((x) => parts.push(weighted(x, index[bone])));
    const R = (n: string) => this.rest[n];

    // torso and head
    add('pelvis', blob([0, 0.955, 0], [0.15, 0.118, 0.105]));
    add('spine_02', blob([0, 1.1, 0.002], [0.128, 0.128, 0.092]));
    add('spine_04', blob([0, 1.272, -0.002], [0.158, 0.158, 0.105]));
    add('spine_05', ...limb(new THREE.Vector3(-0.125, 1.415, -0.004), new THREE.Vector3(0.125, 1.415, -0.004), 0.058, 0.058));
    add('neck_01', ...limb(new THREE.Vector3(0, 1.44, 0), new THREE.Vector3(0, 1.57, 0.01), 0.053, 0.048));
    add('head', blob([0, 1.652, 0.018], [0.077, 0.1, 0.094], 24));
    add('head', blob([0, 1.595, 0.04], [0.058, 0.058, 0.068]));
    const nose = new THREE.ConeGeometry(0.014, 0.036, 10).rotateX(Math.PI * 0.42).translate(0, 1.632, 0.113);
    add('head', nose);

    for (const side of ['l', 'r'] as const) {
      const m = side === 'l' ? 1 : -1;
      add(`upperarm_${side}`, ...limb(R(`upperarm_${side}`), R(`lowerarm_${side}`), 0.05, 0.04));
      add(`lowerarm_${side}`, ...limb(R(`lowerarm_${side}`), R(`hand_${side}`), 0.04, 0.028));
      const h = R(`hand_${side}`);
      add(`hand_${side}`, blob([h.x + m * 0.05, h.y - 0.003, h.z - 0.002], [0.052, 0.0135, 0.043], 14));
      for (const f of FINGERS) {
        const r = f === 'pinky' ? 0.0074 : 0.0086;
        add(`${f}_01_${side}`, ...limb(R(`${f}_01_${side}`), R(`${f}_02_${side}`), r, r * 0.95, 8));
        add(`${f}_02_${side}`, ...limb(R(`${f}_02_${side}`), R(`${f}_03_${side}`), r * 0.95, r * 0.88, 8));
        const tip = R(`${f}_03_${side}`).clone();
        tip.x += m * LEFT_HAND.lengths[f][2];
        add(`${f}_03_${side}`, ...limb(R(`${f}_03_${side}`), tip, r * 0.88, r * 0.8, 8));
      }
      const d = new THREE.Vector3(...LEFT_HAND.thumbDir).normalize();
      d.x *= m;
      const tipT = R(`thumb_03_${side}`).clone().addScaledVector(d, LEFT_HAND.thumbLengths[2]);
      add(`thumb_01_${side}`, ...limb(R(`thumb_01_${side}`), R(`thumb_02_${side}`), 0.012, 0.0105, 8));
      add(`thumb_02_${side}`, ...limb(R(`thumb_02_${side}`), R(`thumb_03_${side}`), 0.0105, 0.0095, 8));
      add(`thumb_03_${side}`, ...limb(R(`thumb_03_${side}`), tipT, 0.0095, 0.0085, 8));

      add(`thigh_${side}`, ...limb(R(`thigh_${side}`), R(`calf_${side}`), 0.08, 0.057));
      add(`calf_${side}`, ...limb(R(`calf_${side}`), R(`foot_${side}`), 0.055, 0.038));
      const ft = R(`foot_${side}`);
      add(`foot_${side}`, blob([ft.x, 0.04, ft.z + 0.055], [0.047, 0.04, 0.125], 14));
    }

    const geometry = mergeGeometries(parts, false)!;
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.02 });
    this.mesh = new THREE.SkinnedMesh(geometry, material);
    this.mesh.name = 'body';
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;

    this.group.add(this.bones.root);
    this.group.add(this.mesh);
    this.group.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton(list);
    this.mesh.bind(this.skeleton);
  }
}
