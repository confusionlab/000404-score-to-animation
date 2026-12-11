import * as THREE from 'three';

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _m0 = new THREE.Matrix4();

/** Quaternion whose X axis is `x` and whose Y axis is as close to `yHint` as possible. */
export function quatFromXY(x: THREE.Vector3, yHint: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  _a.copy(x).normalize();
  _c.crossVectors(_a, yHint);
  if (_c.lengthSq() < 1e-10) _c.crossVectors(_a, Math.abs(_a.y) < 0.9 ? _b.set(0, 1, 0) : _b.set(1, 0, 0));
  _c.normalize();
  _b.crossVectors(_c, _a);
  _m.makeBasis(_a, _b, _c);
  return out.setFromRotationMatrix(_m);
}

/** Rotation that carries the orthonormal pair (a0, b0) onto (a1, b1). */
export function quatFromPairs(
  a0: THREE.Vector3,
  b0: THREE.Vector3,
  a1: THREE.Vector3,
  b1: THREE.Vector3,
  out: THREE.Quaternion,
): THREE.Quaternion {
  _c.crossVectors(a0, b0);
  _m0.makeBasis(a0, b0, _c);
  _c.crossVectors(a1, b1);
  _m.makeBasis(a1, b1, _c);
  _m.multiply(_m0.transpose());
  return out.setFromRotationMatrix(_m);
}

/**
 * Two-bone IK. Returns the reach ratio (>1 means the target was out of reach and the
 * wrist was pulled back onto the arm's limit).
 */
export function solveTwoBone(
  shoulder: THREE.Vector3,
  target: THREE.Vector3,
  pole: THREE.Vector3,
  l1: number,
  l2: number,
  outElbow: THREE.Vector3,
  outWrist: THREE.Vector3,
  /** Unit normal of the bend plane: dir × toward-elbow. */
  outHinge: THREE.Vector3,
): number {
  const dir = _a.subVectors(target, shoulder);
  const dist = dir.length();
  dir.multiplyScalar(1 / Math.max(1e-6, dist));
  const max = (l1 + l2) * 0.9985;
  const d = Math.min(max, Math.max(Math.abs(l1 - l2) + 1e-3, dist));
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const p = _b.copy(pole).addScaledVector(dir, -pole.dot(dir));
  if (p.lengthSq() < 1e-8) p.set(0, -1, 0).addScaledVector(dir, dir.y);
  p.normalize();
  outElbow.copy(shoulder).addScaledVector(dir, along).addScaledVector(p, h);
  outWrist.copy(shoulder).addScaledVector(dir, d);
  outHinge.crossVectors(dir, p).normalize();
  return dist / (l1 + l2);
}

export interface DigitOptions {
  /** Distal joint follows the middle joint by this factor. */
  coupling: number;
  /** Largest sideways swing of the flexion plane away from its rest plane (radians). */
  maxSpread: number;
  minFlex: number;
  maxFlex: number;
  maxBend: number;
}

export const FINGER_OPTS: DigitOptions = { coupling: 0.7, maxSpread: 0.5, minFlex: -0.5, maxFlex: 1.75, maxBend: 1.95 };
export const THUMB_OPTS: DigitOptions = { coupling: 0.8, maxSpread: 3, minFlex: -2, maxFlex: 2, maxBend: 1.3 };

/** Joint angles of the most recent `solveDigit` call (knuckle flexion and middle-joint bend). */
export const lastDigit = { bend: 0, flex: 0, tip: new THREE.Vector3() };

const _v = new THREE.Vector3();
const _k = new THREE.Vector3();
const _k0 = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _e3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _r = new THREE.Vector3();

/**
 * Three-phalanx digit IK in the hand's frame.
 * The digit curls in one plane (like a real finger); the plane is chosen through the
 * target, the root joint aims, and the two outer joints share the curl.
 *
 * @param root     knuckle position
 * @param target   where the fingertip should be
 * @param restDir  direction of the straight digit in the bind pose
 * @param curlDir  direction the fingertip moves when the digit flexes (palm side)
 * @param bones    the three phalanx bones; their local rotations are written
 * @returns distance between the fingertip and the target after solving
 */
export function solveDigit(
  root: THREE.Vector3,
  target: THREE.Vector3,
  lengths: readonly number[],
  restDir: THREE.Vector3,
  curlDir: THREE.Vector3,
  opts: DigitOptions,
  bones: THREE.Object3D[],
): number {
  const [a, b, c] = lengths;
  _v.subVectors(target, root);
  // hinge axis of the bind pose and of the plane through the target
  _k0.crossVectors(restDir, curlDir).normalize();
  _k.crossVectors(_v, curlDir);
  if (_k.lengthSq() < 1e-10) _k.copy(_k0);
  _k.normalize();
  if (_k.dot(_k0) < 0) _k.negate();
  const spread = Math.acos(Math.min(1, _k.dot(_k0)));
  if (spread > opts.maxSpread) {
    _k.lerp(_k0, 1 - opts.maxSpread / spread).normalize(); // close enough for small angles
  }
  // work with the target projected into the flexion plane
  _v.addScaledVector(_k, -_v.dot(_k));
  let d = _v.length();
  if (d < 1e-5) {
    _v.copy(restDir);
    d = 1e-5;
  }
  _v.multiplyScalar(1 / d);

  // find the curl whose chord length matches the distance to the target
  const chord = (bend: number, out?: { x: number; y: number }) => {
    const t2 = bend;
    const t3 = bend * (1 + opts.coupling);
    const x = a + b * Math.cos(t2) + c * Math.cos(t3);
    const y = b * Math.sin(t2) + c * Math.sin(t3);
    if (out) {
      out.x = x;
      out.y = y;
    }
    return Math.hypot(x, y);
  };
  let lo = 0;
  let hi = opts.maxBend;
  const want = Math.min(a + b + c - 1e-5, Math.max(chord(hi), d));
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (chord(mid) > want) lo = mid;
    else hi = mid;
  }
  const bend = (lo + hi) / 2;
  const e = { x: 0, y: 0 };
  chord(bend, e);
  const delta = Math.atan2(e.y, e.x);

  // aim the first phalanx so the curled chain ends on the target direction
  _e1.copy(_v).applyAxisAngle(_k, -delta);
  // respect the knuckle's range
  _r.copy(restDir).addScaledVector(_k, -restDir.dot(_k)).normalize();
  const flex = Math.atan2(_c.crossVectors(_r, _e1).dot(_k), _r.dot(_e1));
  const clamped = Math.min(opts.maxFlex, Math.max(opts.minFlex, flex));
  if (clamped !== flex) _e1.copy(_r).applyAxisAngle(_k, clamped);
  lastDigit.bend = bend;
  lastDigit.flex = clamped;
  _e2.copy(_e1).applyAxisAngle(_k, bend);
  _e3.copy(_e1).applyAxisAngle(_k, bend * (1 + opts.coupling));

  quatFromPairs(restDir, _k0, _e1, _k, _q1);
  quatFromPairs(restDir, _k0, _e2, _k, _q2);
  quatFromPairs(restDir, _k0, _e3, _k, _q3);
  bones[0].quaternion.copy(_q1);
  bones[1].quaternion.copy(_qi.copy(_q1).invert()).multiply(_q2);
  bones[2].quaternion.copy(_qi.copy(_q2).invert()).multiply(_q3);

  _r.copy(root).addScaledVector(_e1, a).addScaledVector(_e2, b).addScaledVector(_e3, c);
  lastDigit.tip.copy(_r);
  return _r.distanceTo(target);
}
