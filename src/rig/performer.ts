import * as THREE from 'three';
import { emptySample, type Controls, type ControlSample } from '../motion/bake';
import { Derivative, Spring } from '../motion/secondary';
import {
  bowAngle,
  fingerboardCentreZ,
  fingerboardWidth,
  fingerboardZ,
  stopDistance,
  stringPoint,
  type InstrumentSpec,
} from '../perform/instruments';
import { buildBow, buildInstrument } from '../scene/instrumentMesh';
import { emptyTargets, TargetView } from '../scene/targetView';
import type { Avatar } from './avatar';
import { FINGER_OPTS, THUMB_OPTS, lastDigit, quatFromXY, segmentDistance, solveDigit, solveTwoBone } from './ik';
import { DEFAULT_PROPORTIONS, FINGERS, HumanRig, LEFT_HAND, type Proportions } from './skeleton';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Q = () => new THREE.Quaternion();
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const smooth = (u: number) => {
  const x = Math.min(1, Math.max(0, u));
  return x * x * x * (x * (6 * x - 15) + 10);
};
const euler = (x: number, y: number, z: number, order: THREE.EulerOrder = 'YXZ') => Q().setFromEuler(new THREE.Euler(x, y, z, order));
const basisQuat = (x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3) => Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));

/** Posture and hand-shape constants for one instrument. Angles in radians, lengths in metres. */
interface Posture {
  seated: boolean;
  pelvisY: number;
  /** Forward lean of the whole spine. */
  lean: number;
  head: { pitch: number; yaw: number; roll: number };
  /** Head turn toward the duo partner at full gaze. */
  partnerYaw: number;
  /** How much the torso turns to follow the bow hand. */
  bowTwist: number;
  bowLean: number;
  /**
   * Elbow swivel for the low and the high string: the angle of the elbow around the
   * shoulder–hand line, 0 = hanging straight down, positive = out to the side and up.
   */
  swivelRightLow: number;
  swivelRightHigh: number;
  swivelLeftLow: number;
  swivelLeftHigh: number;
  /** Left hand: wrap around the neck (low/high string), tilt toward the scroll, roll. */
  wrapLow: number;
  wrapHigh: number;
  tilt: number;
  roll: number;
  /** Index knuckle relative to the fingerboard edge / surface (low and high string). */
  knuckleOutLow: number;
  knuckleOutHigh: number;
  knuckleUpLow: number;
  knuckleUpHigh: number;
  /** Knuckle offset toward the nut, in metres, plus semitones above the 1st finger. */
  knuckleAlong: number;
  knuckleSemis: number;
  /** Right hand on the bow: droop at frog / tip, slant toward the tip, roll. */
  droopFrog: number;
  droopTip: number;
  slant: number;
  pronate: number;
  /** Stick lean toward the fingerboard. */
  bowTilt: number;
  /** Bow at rest: frog position, tip direction, stick-side hint (character space). */
  restFrog: THREE.Vector3;
  restTip: THREE.Vector3;
  restUp: THREE.Vector3;
}

const VIOLIN_POSTURE: Posture = {
  seated: false,
  pelvisY: 0.96,
  lean: 0.02,
  head: { pitch: 0.2, yaw: 0.62, roll: -0.2 },
  partnerYaw: 0.16,
  bowTwist: -0.1,
  bowLean: 0,
  swivelRightLow: 1.25,
  swivelRightHigh: 0.7,
  swivelLeftLow: -0.55,
  swivelLeftHigh: -0.15,
  wrapLow: 0.61,
  wrapHigh: 0.11,
  tilt: 0.41,
  roll: 0.34,
  knuckleOutLow: 0.0166,
  knuckleOutHigh: 0.03,
  knuckleUpLow: -0.003,
  knuckleUpHigh: -0.023,
  knuckleAlong: -0.0074,
  knuckleSemis: 0,
  droopFrog: 0.95,
  droopTip: 0.5,
  slant: 0.3,
  pronate: 0.1,
  bowTilt: 0.22,
  restFrog: V(-0.3, 0.99, 0.17),
  restTip: V(0.12, -0.9, 0.42),
  restUp: V(-0.6, 0.1, 0.8),
};

const CELLO_POSTURE: Posture = {
  seated: true,
  pelvisY: 0.585,
  lean: 0.2,
  head: { pitch: 0.1, yaw: -0.2, roll: 0.1 },
  partnerYaw: -0.55,
  bowTwist: 0.24,
  bowLean: 0.07,
  swivelRightLow: 0.95,
  swivelRightHigh: 1.2,
  swivelLeftLow: 1.05,
  swivelLeftHigh: 0.95,
  wrapLow: 1.875,
  wrapHigh: 1.675,
  tilt: 0.39,
  roll: 0.33,
  knuckleOutLow: 0.0055,
  knuckleOutHigh: 0.0403,
  knuckleUpLow: 0.0566,
  knuckleUpHigh: 0.0498,
  knuckleAlong: 0.0027,
  knuckleSemis: 1.5,
  droopFrog: 0.75,
  droopTip: 0.45,
  slant: 0.25,
  pronate: 0.1,
  bowTilt: 0.16,
  restFrog: V(-0.34, 0.66, 0.3),
  restTip: V(0.85, 0.22, 0.48),
  restUp: V(0, 1, 0.1),
};

/** Fingertip targets on the bow (bow frame, see `buildBow`), relative to the grip point. */
const BOW_HOLD = {
  gripX: 0.05,
  index: V(0.034, -0.005, 0.011),
  middle: V(0.012, -0.014, 0.011),
  ring: V(-0.009, -0.015, 0.011),
  pinky: V(-0.031, 0.011, 0.003),
  thumb: V(0.006, -0.011, -0.003),
};
/** Point of the right hand that sits on the stick (hand frame). */
const GRIP_IN_HAND = V(-0.116, -0.021, 0.002);
const TIP_RADIUS = 0.0075;

/** Every value the solver reads that is allowed to carry momentum. */
interface Loose {
  lean: number;
  sway: number;
  twist: number;
  headPitch: number;
  headYaw: number;
  headRoll: number;
  /** Right elbow swivel and bow-hand wrist droop. */
  swivelR: number;
  droop: number;
  /** Left elbow swivel and how far the hand wraps around the neck. */
  swivelL: number;
  wrap: number;
  /** Per finger: pressure, place along the string (metres from the bridge) and string. */
  press: number[];
  along: number[];
  string: number[];
}
const looseZero = (): Loose => ({
  lean: 0, sway: 0, twist: 0, headPitch: 0, headYaw: 0, headRoll: 0, swivelR: 0, droop: 0, swivelL: 0, wrap: 0,
  press: [0, 0, 0, 0], along: [0, 0, 0, 0], string: [0, 0, 0, 0],
});

/**
 * How each part responds: natural frequency (Hz) and damping ratio. Heavy parts are slow,
 * fingers are quick; damping under 1 gives the small overshoot of a real limb settling.
 */
const SPRINGS = {
  lean: [1.3, 0.55],
  sway: [1.1, 0.5],
  twist: [1.4, 0.45],
  headPitch: [1.8, 0.45],
  headYaw: [1.6, 0.45],
  headRoll: [1.8, 0.45],
  swivelR: [1.8, 0.5],
  droop: [3.2, 0.35],
  swivelL: [1.6, 0.5],
  wrap: [3.0, 0.45],
  press: [11, 0.4],
  along: [9, 0.4],
  string: [7, 0.45],
} as const;

/** How hard one part's motion pushes another (acceleration in → acceleration out). */
const PUSH = {
  /** The bow arm accelerating turns the trunk the other way. */
  bowToTwist: -0.03,
  /** The elbow and the wrist trail the bow through a bow change. */
  bowToSwivel: 0.45,
  bowToDroop: 4.5,
  /** The head keeps still in space while the trunk moves under it. */
  trunkToHead: -0.5,
  /** A shift swings the left elbow and rolls the hand. */
  shiftToSwivel: 0.4,
  shiftToWrap: 1.5,
};

/** The left hand may slide at most this far (m) from its posture to reach the notes … */
const PALM_MAX_SHIFT = 0.15;
/** A comfortably curved finger: knuckle flexion and middle-joint bend (radians). */
const COMFORT_FLEX = 0.55;
const COMFORT_BEND = 0.9;
/** … and moving 1 cm costs as much as a 1 mm fingertip miss, so it only moves for a reason. */
const PALM_MOVE_COST = 0.01;
/** Changing the slide from one frame to the next costs more, so the hand moves continuously … */
const PALM_CHANGE_COST = 0.03;
/** … and never faster than a hand can (m/s, on top of the planned shifts). */
const PALM_MAX_SPEED = 0.6;
/** Look for a different hand placement only when a pressed finger still misses by this much (m). */
const PALM_RETRY_MISS = 0.002;
/**
 * Finger thickness (radius, m) per phalanx — base, middle, tip — index → little finger, for
 * finger-to-finger clearance. Fingers taper like the mannequin's (and real ones): about 17 mm
 * across at the base, 14 mm at the tip.
 */
const FINGER_RADIUS = [0.0086, 0.0086, 0.0086, 0.0074].map((r) => [r * 0.975, r * 0.915, r * 0.84]);
/** Neighbouring fingers may press into each other this far (soft tissue) before it counts. */
const FINGER_SQUISH = 0.002;
/** Overlap beyond the squish costs this much against a fingertip miss of the same size … */
const FINGER_OVERLAP_COST = 0.5;
/** … and a finger swung sideways costs this much per radian² (prefers fingers side by side). */
const FINGER_SPREAD_COST = 3e-5;

export const PALM_AXES = ['wrap', 'tilt', 'roll'] as const;
export type PalmAxis = (typeof PALM_AXES)[number];
/** An angle at each end of a range (radians): [1st position, top] or [lowest, highest string]. */
export interface PalmAxisRange {
  neck: [number, number];
  strings: [number, number];
}

const SIM_STEP = 1 / 240;
const SIM_WARMUP = 1.5;
const HOVER_SCALE = [1, 1, 1.15, 1.4];

const _m = new THREE.Matrix4();
const _s = V();

export class Performer {
  readonly group = new THREE.Group();
  readonly rig: HumanRig;
  readonly instrument: THREE.Group;
  readonly bow: THREE.Group;
  readonly sample: ControlSample = emptySample();
  controls: Controls | null = null;
  fingerLift = 0.8;
  /** Mass of the loose parts: 0 = rigid (pure plan), 1 = natural, higher = heavier. */
  inertia = 0.8;
  /** Realistic body that follows the solved skeleton every frame (see `avatar.ts`). */
  avatar: Avatar | null = null;
  /** Diagnostics from the last solve. */
  readonly debug = {
    reachRight: 0, reachLeft: 0, fingerError: [0, 0, 0, 0], fingerBend: [0, 0, 0, 0], fingerFlex: [0, 0, 0, 0], bowFingerError: 0,
    /** Worst distance (m) between a pressed fingertip and its note in the last solve. */
    pressedMiss: 0,
    /** How far (m) the left hand slid from its posture position to bring the fingers onto their notes. */
    palmShift: 0,
    /** How deep (m) the palm/knuckles sit inside the neck (0 = clear). The solver does not prevent this. */
    palmInNeck: 0,
    /**
     * Left wrist bend relative to the forearm, degrees: + flexion (toward the palm) / − extension,
     * + radial (toward the thumb) / − ulnar deviation. The solver does not limit these.
     */
    wristFlex: 0,
    wristDev: 0,
    /** Worst amount (m) two neighbouring fingers pass into each other (0 = clear). */
    fingerOverlap: 0,
  };
  /**
   * How the left palm turns with the hand's position (radians, on top of the posture).
   * Per axis — wrap = around the neck, tilt = toward the scroll, roll = about the knuckle
   * line — one range along the neck (1st position → top position) and one across the
   * strings (lowest → highest string); the two are added.
   */
  readonly palmRange: Record<PalmAxis, PalmAxisRange> = {
    wrap: { neck: [0, 0], strings: [0, 0] },
    tilt: { neck: [0, 0], strings: [0, 0] },
    roll: { neck: [0, 0], strings: [0, 0] },
  };
  /** The palm rotation this frame, resolved from `palmRange` at the hand's position (radians). */
  readonly palmOffset = { wrap: 0, tilt: 0, roll: 0 };

  /** Where the hand is, 0..1: along the neck (1st → top position) and across (lowest → highest string). */
  handPlace(c: ControlSample) {
    const top = this.spec.maxBase;
    return {
      neck: Math.min(1, Math.max(0, (c.lhBase - 2) / (top - 2))),
      strings: Math.min(1, Math.max(0, c.lhString / (this.spec.strings.length - 1))),
    };
  }
  /**
   * Let the left hand slide (keeping its angle) so pressed fingers reach their notes,
   * the way a player's hand shifts when the wrist angle changes.
   */
  palmAdapt = true;
  /** What each hand is aiming at this frame (instrument frame), for the simple instrument view. */
  readonly targets = emptyTargets();
  private targetView: TargetView | null = null;

  /** Swap the instrument and bow for plain geometry with every contact target marked. */
  setSimpleInstrument(on: boolean) {
    if (on && !this.targetView) {
      const hold = (['index', 'middle', 'ring', 'pinky', 'thumb'] as const).map((k, i) => ({
        at: V(BOW_HOLD.gripX + BOW_HOLD[k].x, this.spec.bow.stickHeight + BOW_HOLD[k].y, BOW_HOLD[k].z),
        finger: k === 'thumb' ? -1 : i,
      }));
      this.targetView = new TargetView(this.spec, hold);
      this.group.add(this.targetView.group, this.targetView.bowGroup);
    }
    this.instrument.visible = !on;
    this.bow.visible = !on;
    if (this.targetView) {
      this.targetView.group.visible = on;
      this.targetView.bowGroup.visible = on;
    }
  }

  get simpleInstrument() {
    return !!this.targetView?.group.visible;
  }

  /** Measure where the left fingertips actually ended up and move the markers. */
  private syncTargetView() {
    const tv = this.targetView;
    if (!tv || !tv.group.visible) return;
    tv.group.position.copy(this.oi);
    tv.group.quaternion.copy(this.qi);
    tv.bowGroup.position.copy(this.ob);
    tv.bowGroup.quaternion.copy(this.qb);
    this.group.updateMatrixWorld(true);
    this.qInv.copy(this.qi).invert();
    FINGERS.forEach((f, i) => {
      // end of the last phalanx: left-hand fingers point along the bone's +X
      const tip = this.targets.tip[i].set(LEFT_HAND.lengths[f][2], 0, 0);
      tip.applyMatrix4(this.rig.bones[`${f}_03_l`].matrixWorld).applyMatrix4(this.inv);
      tip.sub(this.oi).applyQuaternion(this.qInv);
    });
    tv.update(this.targets);
  }

  readonly posture: Posture;
  private inv = new THREE.Matrix4();
  // instrument placement
  private instRot = Q();
  private instAnchorLocal = V(); // violin: instrument-local point that sits on the collarbone
  private instAnchorChest = V(); // violin: the same point in the chest frame
  private endpinLocal = V(); // cello: tip of the endpin in the instrument frame
  private endpinFloor = V();
  private restBowQuat = Q();
  private gripInHand = V();
  /** How the violin is held: direction of the scroll, and where its lower edge meets the collarbone (chest frame). */
  readonly violinMount = { yaw: 0.6, pitch: -0.1, roll: 0.5, anchor: V(0.075, 0.125, 0.035) };
  /** How the cello is held: steepness, lean over the left shoulder, turn toward the bow arm. */
  readonly celloMount = { elevation: 1.06, left: 0.27, turn: 0.6, chest: V(0.065, 0.94, 0.16) };

  constructor(
    readonly spec: InstrumentSpec,
    color: THREE.ColorRepresentation,
    /** Arm and hand measurements of the body being animated (defaults: the mannequin). */
    body: Proportions = DEFAULT_PROPORTIONS,
  ) {
    this.posture = spec.kind === 'cello' ? CELLO_POSTURE : VIOLIN_POSTURE;
    this.rig = new HumanRig(color, body);
    // the stick sits across the fingers, so its place in the hand scales with the hand
    this.gripInHand.copy(GRIP_IN_HAND).multiplyScalar(body.hand.mcp.middle[0] / LEFT_HAND.mcp.middle[0]);
    this.group.add(this.rig.group);
    this.group.name = `${spec.kind}_player`;

    let endpin = 0;
    if (spec.kind === 'violin') this.mountViolin();
    else endpin = this.mountCello();
    this.instrument = buildInstrument(spec, endpin);
    this.bow = buildBow(spec);
    this.group.add(this.instrument, this.bow);

    const p = this.posture;
    const x = p.restTip.clone().normalize();
    const z = V().crossVectors(x, p.restUp).normalize();
    this.restBowQuat.copy(basisQuat(x, V().crossVectors(z, x), z));

    this.setLegs();
    if (p.seated) this.group.add(buildStool());
    this.update(0);
  }

  setControls(c: Controls) {
    this.controls = c;
    this.simT = NaN;
  }

  // ------------------------------------------------------------------------ secondary motion

  private springs = Object.fromEntries(
    Object.entries(SPRINGS).map(([k, [hz, z]]) =>
      k === 'press' || k === 'along' || k === 'string'
        ? [k, [0, 1, 2, 3].map(() => (k === 'press' ? new Spring(hz, z, -0.8, 1) : new Spring(hz, z)))]
        : [k, new Spring(hz, z)],
    ),
  ) as { [K in keyof Loose]: Loose[K] extends number[] ? Spring[] : Spring };
  private bowD = new Derivative();
  private handD = new Derivative();
  private simT = NaN;
  private simSample = emptySample();
  private rawLoose = looseZero();
  private loose = looseZero();

  /** The planned (rigid) value of every loose part, straight from the controls. */
  private planLoose(c: ControlSample, out: Loose): Loose {
    const p = this.posture;
    const spec = this.spec;
    const playing = 1 - smooth(c.rest);
    const calm = 1 - 0.5 * c.rest;
    const follow = (c.bowFollow - 0.42) * playing;
    out.lean = p.lean + c.lean * calm - c.breath * 0.04 + follow * p.bowLean;
    out.sway = c.sway * calm;
    out.twist = c.twist * calm + follow * p.bowTwist;
    out.headPitch = p.head.pitch + c.nod * 0.13 - c.breath * 0.09 - c.lean * 0.3;
    out.headYaw = p.head.yaw + c.gaze * p.partnerYaw * (0.6 + 0.4 * c.rest) - out.twist * 0.4;
    out.headRoll = p.head.roll - out.sway * 0.5;
    const lowR = 1 - c.bowLevel / (spec.strings.length - 1);
    out.swivelR = lerp(0.35, lerp(p.swivelRightHigh, p.swivelRightLow, lowR), playing);
    out.droop = lerp(p.droopFrog, p.droopTip, c.bowPos);
    const lowL = 1 - c.lhString / (spec.strings.length - 1);
    out.swivelL = lerp(p.swivelLeftHigh, p.swivelLeftLow, lowL);
    out.wrap = lerp(p.wrapHigh, p.wrapLow, lowL) + (spec.kind === 'violin' ? 0.05 * Math.max(0, c.lhBase - 6) : 0);
    const vib = c.vib * spec.vibratoTravel;
    for (let i = 0; i < 4; i++) {
      const press = c.fPress[i];
      out.press[i] = press;
      // a stopped finger rolls a little with the vibrato, a lifted one is carried by the hand
      out.along[i] = spec.scale - stopDistance(spec, c.fStop[i]) + vib * (1 - 0.7 * press);
      out.string[i] = c.fString[i];
    }
    return out;
  }

  /** Run the springs forward to time `t` (warming up from a little earlier after a jump). */
  private simulate(t: number) {
    if (this.inertia < 0.02 || !this.controls) {
      this.planLoose(this.sample, this.loose);
      this.simT = NaN;
      return;
    }
    // below this the stiffest springs (fingers) would need smaller steps to stay stable
    const mass = Math.max(0.15, this.inertia);
    const sp = this.springs;
    const scalars = ['lean', 'sway', 'twist', 'headPitch', 'headYaw', 'headRoll', 'swivelR', 'droop', 'swivelL', 'wrap'] as const;
    const fingers = ['press', 'along', 'string'] as const;
    const S = this.simSample;
    const R = this.rawLoose;
    const hair = this.spec.bow.hair;
    const handAlong = (c: ControlSample) => this.spec.scale - stopDistance(this.spec, c.lhBase) + c.vib * this.spec.vibratoTravel;

    if (!(t >= this.simT && t - this.simT < 0.5)) {
      // after a seek: start at rest a moment earlier and let the motion build up
      const t0 = Math.max(this.controls.t0, t - SIM_WARMUP);
      this.controls.sample(t0, S);
      this.planLoose(S, R);
      for (const k of scalars) sp[k].reset(R[k]);
      for (const k of fingers) for (let i = 0; i < 4; i++) sp[k][i].reset(R[k][i]);
      this.bowD.reset(S.bowPos * hair);
      this.handD.reset(handAlong(S));
      this.simT = t0;
    }

    const steps = Math.ceil((t - this.simT) / SIM_STEP - 1e-9);
    const h = steps > 0 ? (t - this.simT) / steps : 0;
    for (let n = 1; n <= steps; n++) {
      const c = this.controls.sample(this.simT + n * h, S);
      this.planLoose(c, R);
      this.bowD.step(c.bowPos * hair, h);
      this.handD.step(handAlong(c), h);
      const bowAcc = this.bowD.acc * (1 - smooth(c.rest));
      const handAcc = this.handD.acc;

      sp.lean.step(R.lean, h, mass);
      sp.sway.step(R.sway, h, mass);
      sp.twist.step(R.twist, h, mass, PUSH.bowToTwist * bowAcc);
      sp.headPitch.step(R.headPitch, h, mass, PUSH.trunkToHead * sp.lean.a);
      sp.headYaw.step(R.headYaw, h, mass, PUSH.trunkToHead * sp.twist.a);
      sp.headRoll.step(R.headRoll, h, mass, PUSH.trunkToHead * sp.sway.a);
      sp.swivelR.step(R.swivelR, h, mass, PUSH.bowToSwivel * bowAcc);
      sp.droop.step(R.droop, h, mass, PUSH.bowToDroop * bowAcc);
      sp.swivelL.step(R.swivelL, h, mass, PUSH.shiftToSwivel * handAcc);
      sp.wrap.step(R.wrap, h, mass, PUSH.shiftToWrap * handAcc);
      for (const k of fingers) for (let i = 0; i < 4; i++) sp[k][i].step(R[k][i], h, mass);
    }
    this.simT = t;

    const L = this.loose;
    for (const k of scalars) L[k] = sp[k].x;
    // a finger pressed on the string is held there by the string: only free fingers swing
    this.planLoose(this.sample, R);
    for (let i = 0; i < 4; i++) {
      const held = R.press[i];
      L.press[i] = Math.min(1, Math.max(sp.press[i].x, held > 0.98 ? held : -1));
      L.along[i] = lerp(sp.along[i].x, R.along[i], held);
      L.string[i] = lerp(sp.string[i].x, R.string[i], held);
    }
  }

  // ------------------------------------------------------------------------ placement

  mountViolin() {
    // scroll out to the left, slightly below level; the treble side rolled down
    const { yaw, pitch, roll, anchor } = this.violinMount;
    const y = V(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const z0 = V(0, 1, 0).addScaledVector(y, -y.y).normalize();
    const x0 = V().crossVectors(y, z0);
    const z = z0.clone().multiplyScalar(Math.cos(roll)).addScaledVector(x0, Math.sin(roll));
    this.instRot.copy(basisQuat(V().crossVectors(y, z), y, z));
    this.instAnchorLocal.set(0, this.spec.body.bottom, 0);
    this.instAnchorChest.copy(anchor);
  }

  mountCello(): number {
    const spec = this.spec;
    // neck over the left shoulder, body leaning back onto the chest, top turned to the bow side
    const c = this.celloMount;
    const y = V(c.left, Math.sin(c.elevation), -Math.cos(c.elevation)).normalize();
    const z0 = V(0, 0, 1).addScaledVector(y, -y.z).normalize();
    const x0 = V().crossVectors(y, z0);
    const z = z0.clone().multiplyScalar(Math.cos(c.turn)).addScaledVector(x0, -Math.sin(c.turn));
    const x = V().crossVectors(y, z);
    this.instRot.copy(basisQuat(x, y, z));
    // where the upper back edge of the body touches the chest
    const origin = c.chest.clone().addScaledVector(y, -(spec.body.bottom + spec.body.length)).addScaledVector(z, spec.body.ribs);
    // endpin long enough to reach the floor
    const base = origin.clone().addScaledVector(y, spec.body.bottom).addScaledVector(z, -spec.body.ribs / 2);
    const pin = base.y / y.y;
    this.endpinLocal.set(0, spec.body.bottom - pin, -spec.body.ribs / 2);
    this.endpinFloor.copy(base).addScaledVector(y, -pin);
    return pin;
  }

  private setLegs() {
    const b = this.rig.bones;
    const p = this.posture;
    b.pelvis.position.set(0, p.pelvisY, 0);
    for (const side of ['l', 'r'] as const) {
      const m = side === 'l' ? 1 : -1;
      if (p.seated) {
        const splay = 0.5 * m;
        const thigh = euler(-Math.PI / 2 + 0.06, splay, 0);
        const calf = euler(0.1, splay * 0.9, 0);
        b[`thigh_${side}`].quaternion.copy(thigh);
        b[`calf_${side}`].quaternion.copy(thigh.clone().invert().multiply(calf));
        b[`foot_${side}`].quaternion.copy(calf.clone().invert().multiply(euler(0, splay * 1.1, 0)));
      } else {
        // relaxed stance, left foot a little forward and turned out
        const thigh = euler(side === 'l' ? -0.07 : 0.03, 0.22 * m, -0.07 * m);
        b[`thigh_${side}`].quaternion.copy(thigh);
        b[`calf_${side}`].quaternion.copy(euler(side === 'l' ? 0.08 : 0.02, 0, 0));
        b[`foot_${side}`].quaternion.copy(thigh.clone().multiply(b[`calf_${side}`].quaternion).invert().multiply(euler(0, 0.3 * m, 0)));
      }
    }
  }

  // ------------------------------------------------------------------------ helpers

  /** Pose of a bone in the performer's own space. */
  private pose(bone: THREE.Object3D, pos: THREE.Vector3, quat: THREE.Quaternion) {
    _m.multiplyMatrices(this.inv, bone.matrixWorld).decompose(pos, quat, _s);
  }

  // scratch
  private pc = V();
  private qc = Q();
  private oi = V();
  private qi = Q();
  private ob = V();
  private qb = Q();
  private t1 = V();
  private t2 = V();
  private t3 = V();
  private t4 = V();
  private q1 = Q();
  private q2 = Q();
  private q3 = Q();
  private elbow = V();
  private wrist = V();
  private hinge = V();
  private sp = { x: 0, y: 0, z: 0 };

  // ------------------------------------------------------------------------ the solve

  /** Pose the whole performer for time `t` (seconds on the score clock). */
  update(t: number) {
    const c = this.controls ? this.controls.sample(t, this.sample) : this.sample;
    this.simulate(t);
    this.simClock = t;
    const L = this.loose;
    const p = this.posture;
    const spec = this.spec;
    const b = this.rig.bones;
    const playing = 1 - smooth(c.rest);

    // ---- torso: lean, sway, breathing and the turn that follows the bow arm
    const { lean, sway, twist } = L;
    const spineQ = euler(lean / 5, twist / 5, sway / 5);
    for (const n of ['spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05']) b[n].quaternion.copy(spineQ);
    b.pelvis.position.set(p.seated ? 0 : -sway * 0.12, p.pelvisY, 0);
    b.pelvis.quaternion.copy(euler(0, p.seated ? 0 : twist * 0.3, p.seated ? 0 : -sway * 0.25));
    b.clavicle_l.quaternion.copy(euler(0, 0, c.breath * 0.07));
    b.clavicle_r.quaternion.copy(euler(0, 0, -c.breath * 0.07));
    // head: balanced on top, with nods, the breath lift and glances at the partner
    const hp = L.headPitch;
    const hy = L.headYaw;
    const hr = L.headRoll;
    const neckQ = euler(hp * 0.25, hy * 0.25, hr * 0.25);
    b.neck_01.quaternion.copy(neckQ);
    b.neck_02.quaternion.copy(neckQ);
    b.head.quaternion.copy(euler(hp * 0.5, hy * 0.5, hr * 0.5));

    this.group.updateMatrixWorld(true);
    this.inv.copy(this.group.matrixWorld).invert();

    // ---- instrument
    const { oi, qi } = this;
    this.pose(b.spine_05, this.pc, this.qc);
    if (spec.kind === 'violin') {
      // carried on the collarbone: it moves with the chest and lifts a little with the breath
      this.q1.copy(euler(-c.breath * 0.05 + c.nod * 0.02, 0, 0));
      qi.copy(this.qc).multiply(this.q1).multiply(this.instRot);
      oi.copy(this.instAnchorChest).applyQuaternion(this.qc).add(this.pc);
      oi.sub(this.t1.copy(this.instAnchorLocal).applyQuaternion(qi));
    } else {
      // pivots on the endpin and follows the torso
      this.q1.copy(euler(c.lean * 0.3 - c.breath * 0.015, twist * 0.25, sway * 0.55));
      qi.copy(this.q1).multiply(this.instRot);
      oi.copy(this.endpinFloor).sub(this.t1.copy(this.endpinLocal).applyQuaternion(qi));
    }
    this.instrument.position.copy(oi);
    this.instrument.quaternion.copy(qi);

    this.solveBow(c, playing);
    this.solveRightArm(c, playing);
    this.solveLeftArm(c);
    this.syncTargetView();
    this.avatar?.sync();
  }

  /** Bow on the string: contact point, string level (bow plane), sounding point, lift. */
  private solveBow(c: ControlSample, playing: number) {
    const spec = this.spec;
    const p = this.posture;
    const side = spec.bow.frogSide;
    const theta = bowAngle(spec, c.bowLevel);
    const yc = lerp(spec.contactFar, spec.contactNear, c.bowContact);
    const P = stringPoint(spec, c.bowLevel, yc, this.sp);
    this.targets.bowContact.set(P.x, P.y, P.z);
    this.targets.bowLift = c.bowLift;
    // tangent and normal of the bridge curve at this string level
    const xb = this.t1.set(-side * Math.cos(theta), 0, side * Math.sin(theta)); // frog → tip
    const n = this.t2.set(Math.sin(theta), 0, Math.cos(theta));
    const z0 = this.t3.crossVectors(xb, n);
    const tilt = p.bowTilt * (1.25 - 0.6 * c.bowPos) * side;
    const yb = this.t4.copy(n).multiplyScalar(Math.cos(tilt)).addScaledVector(z0, Math.sin(tilt));
    const zb = z0.crossVectors(xb, yb);
    this.q1.copy(basisQuat(xb, yb, zb));
    const s = (0.035 + 0.93 * c.bowPos) * spec.bow.hair;
    const lift = c.bowLift + spec.stringRadius;
    this.ob.set(P.x, P.y, P.z).addScaledVector(xb, -s).addScaledVector(n, lift);
    this.ob.applyQuaternion(this.qi).add(this.oi);
    this.qb.copy(this.qi).multiply(this.q1);
    if (playing < 0.999) {
      // long rest: the bow comes away from the instrument
      this.ob.lerp(p.restFrog, 1 - playing);
      this.qb.slerp(this.restBowQuat, 1 - playing);
    }
    this.bow.position.copy(this.ob);
    this.bow.quaternion.copy(this.qb);
  }

  private solveArm(side: 'l' | 'r', wristTarget: THREE.Vector3, handQuat: THREE.Quaternion, swivel: number): number {
    const b = this.rig.bones;
    const m = side === 'l' ? 1 : -1;
    const clav = b[`clavicle_${side}`];
    const upper = b[`upperarm_${side}`];
    const lower = b[`lowerarm_${side}`];
    const hand = b[`hand_${side}`];
    const shoulder = this.t1;
    const qClav = this.q1;
    this.pose(upper, shoulder, this.q2);
    this.pose(clav, this.t2, qClav);
    // elbow direction: "down" (a little back), swung around the shoulder–hand line
    const axis = this.t2.subVectors(wristTarget, shoulder).normalize();
    const pole = this.pole.set(0, -1, -0.3);
    pole.addScaledVector(axis, -pole.dot(axis)).normalize().applyAxisAngle(axis, m * swivel);
    const reach = solveTwoBone(shoulder, wristTarget, pole, this.rig.upperArm, this.rig.forearm, this.elbow, this.wrist, this.hinge);

    const qU = this.q2;
    const x = this.t2.subVectors(this.elbow, shoulder).multiplyScalar(m);
    quatFromXY(x, this.t3.copy(this.hinge).multiplyScalar(m), qU);
    const qF = this.q3;
    x.subVectors(this.wrist, this.elbow).multiplyScalar(m);
    quatFromXY(x, this.t3.set(0, 1, 0).applyQuaternion(handQuat), qF);

    upper.quaternion.copy(qClav).invert().multiply(qU);
    lower.quaternion.copy(qU).invert().multiply(qF);
    hand.quaternion.copy(qF).invert().multiply(handQuat);
    return reach;
  }

  private qHand = Q();
  private handPos = V();
  private pole = V();
  private tgt = V();
  private root = V();
  private restDir = V();
  private curl = V();
  private qInv = Q();

  /** Right hand holds the bow at the frog; the arm follows wherever the bow has to be. */
  private solveRightArm(c: ControlSample, playing: number) {
    const p = this.posture;
    const spec = this.spec;
    const b = this.rig.bones;
    const droop = this.loose.droop;
    // hand frame on the bow: index side toward the tip, back of the hand away from the hair
    const qH = this.qHand.set(0, 0.7071068, 0, 0.7071068); // X→−Zb, Y→Yb, Z→Xb
    qH.premultiply(this.qb);
    qH.multiply(this.q1.setFromAxisAngle(this.t1.set(0, 0, 1), droop));
    qH.multiply(this.q1.setFromAxisAngle(this.t1.set(0, 1, 0), p.slant));
    qH.multiply(this.q1.setFromAxisAngle(this.t1.set(1, 0, 0), p.pronate));

    const grip = this.tgt.set(BOW_HOLD.gripX, spec.bow.stickHeight, 0).applyQuaternion(this.qb).add(this.ob);
    const wristTarget = this.handPos.copy(this.gripInHand).applyQuaternion(qH).negate().add(grip);

    this.debug.reachRight = this.solveArm('r', wristTarget, qH, this.loose.swivelR);

    // fingers wrap the stick where a player places them
    this.handPos.copy(this.wrist);
    this.qInv.copy(qH).invert();
    const hold: [string, THREE.Vector3][] = [
      ['index', BOW_HOLD.index],
      ['middle', BOW_HOLD.middle],
      ['ring', BOW_HOLD.ring],
      ['pinky', BOW_HOLD.pinky],
    ];
    this.restDir.set(-1, 0, 0);
    this.curl.set(0, -1, 0);
    let err = 0;
    for (const [name, off] of hold) {
      const f = name as (typeof FINGERS)[number];
      this.toHand(this.t1.set(BOW_HOLD.gripX + off.x, spec.bow.stickHeight + off.y, off.z), this.qb, this.ob);
      const k = this.rig.hand.mcp[f];
      this.root.set(-k[0], k[1], k[2]);
      err = Math.max(err, solveDigit(this.root, this.t1, this.rig.hand.lengths[f], this.restDir, this.curl, FINGER_OPTS, [b[`${f}_01_r`], b[`${f}_02_r`], b[`${f}_03_r`]]));
    }
    this.debug.bowFingerError = err;
    this.toHand(this.t1.set(BOW_HOLD.gripX + BOW_HOLD.thumb.x, spec.bow.stickHeight + BOW_HOLD.thumb.y, BOW_HOLD.thumb.z), this.qb, this.ob);
    this.solveThumb('r', this.t1);
  }

  /** Convert a point given in some frame (rotation q, origin o) into the current hand frame. */
  private toHand(local: THREE.Vector3, q: THREE.Quaternion, o: THREE.Vector3) {
    return local.applyQuaternion(q).add(o).sub(this.handPos).applyQuaternion(this.qInv);
  }

  private solveThumb(side: 'l' | 'r', targetInHand: THREE.Vector3) {
    const b = this.rig.bones;
    const m = side === 'l' ? 1 : -1;
    const r = this.rig.hand.thumbRoot;
    const d = this.rig.hand.thumbDir;
    this.root.set(m * r[0], r[1], r[2]);
    this.restDir.set(m * d[0], d[1], d[2]).normalize();
    this.curl.set(m * 0.55, -0.55, -0.63).normalize();
    solveDigit(this.root, targetInHand, this.rig.hand.thumbLengths, this.restDir, this.curl, THUMB_OPTS, [b[`thumb_01_${side}`], b[`thumb_02_${side}`], b[`thumb_03_${side}`]]);
  }

  /** Left hand: a hand frame placed on the neck by position and string, fingers on their notes. */
  /**
   * Find the palm ranges that make the left hand most natural across the neck: the wrist
   * stays near a relaxed, fairly straight angle, the hand frame reaches all four fingers'
   * notes without sliding far from the posture, and the knuckles stay clear of the neck.
   * Samples low/middle/high positions on every string with all four fingers down (the full
   * hand frame) and searches the 12 range ends coordinate by coordinate. Writes `palmRange`.
   */
  fitNaturalPalm(): { before: number; after: number } {
    const spec = this.spec;
    const savedControls = this.controls;
    const savedAdapt = this.palmAdapt;
    this.controls = null;
    this.palmAdapt = true;
    const S = this.sample;
    const bases = [2, Math.round((2 + spec.maxBase) / 2), spec.maxBase];
    const shape = spec.defaultOffsets;
    const deg = 180 / Math.PI;
    // relaxed band (degrees) and the human limits beyond which a wrist cannot go
    const comfy = { flex: [-5, 30], dev: [-15, 8] };
    const limit = { flex: [-70, 80], dev: [-35, 20] };
    const over = (v: number, [lo, hi]: number[]) => (v < lo ? lo - v : v > hi ? v - hi : 0);

    const cost = () => {
      let total = 0;
      for (const base of bases) {
        for (let s = 0; s < spec.strings.length; s++) {
          S.rest = 0;
          S.vib = 0;
          S.lhBase = base;
          S.lhString = s;
          for (let f = 0; f < 4; f++) {
            S.fStop[f] = base + shape[f];
            S.fString[f] = s;
            S.fPress[f] = 1;
          }
          this.palmPrevT = NaN; // judge each hand shape on its own, without the slide's memory
          this.update(0);
          const d = this.debug;
          const f = d.wristFlex * 1;
          const v = d.wristDev * 1;
          total += (over(f, comfy.flex) / 10) ** 2 + (over(v, comfy.dev) / 10) ** 2;
          total += 10 * ((over(f, limit.flex) / 10) ** 2 + (over(v, limit.dev) / 10) ** 2);
          total += 0.5 * (d.palmShift * 100) ** 2; // per cm slid
          total += 2 * (d.pressedMiss * 1000) ** 2; // per mm missed
          total += (d.palmInNeck * 1000) ** 2;
          total += (Math.max(0, d.fingerOverlap - FINGER_SQUISH) * 1000) ** 2; // per mm of fingers passing through each other
          total += 50 * Math.max(0, d.reachLeft - 0.97) ** 2;
        }
      }
      // keep the answer modest: prefer small rotations when they do as well
      for (const k of PALM_AXES) {
        const r = this.palmRange[k];
        for (const x of [...r.neck, ...r.strings]) total += 0.05 * ((x * deg) / 30) ** 2;
      }
      return total;
    };

    const ends: [PalmAxis, 'neck' | 'strings', 0 | 1][] = [];
    for (const k of PALM_AXES) for (const dim of ['neck', 'strings'] as const) for (const i of [0, 1] as const) ends.push([k, dim, i]);
    const before = cost();
    let best = before;
    const maxAngle = 60 / deg;
    for (let step = 16 / deg; step >= 1.5 / deg; step /= 2) {
      for (let sweep = 0; sweep < 3; sweep++) {
        let improved = false;
        for (const [k, dim, i] of ends) {
          const r = this.palmRange[k][dim];
          for (const dir of [1, -1]) {
            const old = r[i];
            const next = Math.max(-maxAngle, Math.min(maxAngle, old + dir * step));
            if (next === old) continue;
            r[i] = next;
            const c = cost();
            if (c < best - 1e-6) {
              best = c;
              improved = true;
              break;
            }
            r[i] = old;
          }
        }
        if (!improved) break;
      }
    }
    this.controls = savedControls;
    this.palmAdapt = savedAdapt;
    this.palmPrevT = NaN;
    this.simT = NaN;
    return { before, after: best };
  }

  private solveFinger(i: number, targetInHand: THREE.Vector3): number {
    const f = FINGERS[i];
    const b = this.rig.bones;
    const mcp = this.rig.hand.mcp[f];
    this.root.set(mcp[0], mcp[1], mcp[2]);
    this.restDir.set(1, 0, 0);
    this.curl.set(0, -1, 0);
    return solveDigit(this.root, targetInHand, this.rig.hand.lengths[f], this.restDir, this.curl, FINGER_OPTS, [b[`${f}_01_l`], b[`${f}_02_l`], b[`${f}_03_l`]]);
  }

  private shift = V();
  private step = V();
  private resid = V();

  /**
   * Total shortfall of the pressed fingers with the hand moved by `shift`:
   * Σ pressure²·miss² plus a small cost for moving at all (so the hand stays put when it
   * has nothing to gain). Also returns, in `dir`, the pressure-weighted average shortfall
   * of the fingers that miss: the direction that would bring them in.
   */
  private reachCost(wrist: THREE.Vector3, shift: THREE.Vector3, qH: THREE.Quaternion, dir: THREE.Vector3, memory = true): number {
    this.handPos.copy(wrist).add(shift);
    dir.set(0, 0, 0);
    this.palmWorst = 0;
    let cost = PALM_MOVE_COST * shift.lengthSq() + (memory ? PALM_CHANGE_COST * shift.distanceToSquared(this.palmPrev) : 0);
    let weight = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.reachWeight(i);
      this.toHand(this.t1.copy(this.targets.finger[i]), this.qi, this.oi);
      this.solveFinger(i, this.t1);
      this.keepChain(i);
      cost += FINGER_SPREAD_COST * lastDigit.spread ** 2;
      if (w < 0.0005) continue;
      this.resid.subVectors(this.t1, lastDigit.tip).applyQuaternion(qH);
      const m2 = this.resid.lengthSq();
      cost += w * m2;
      if (w > 0.9) this.palmWorst = Math.max(this.palmWorst, m2);
      if (m2 > 1e-8) {
        dir.addScaledVector(this.resid, w);
        weight += w;
      }
    }
    if (weight > 0) dir.multiplyScalar(1 / weight);
    // fingers are solid: neighbours may touch but not pass through each other
    const ov = this.fingerOverlaps();
    this.palmOverlap = ov.worst;
    cost += FINGER_OVERLAP_COST * ov.penalty;
    return cost;
  }

  private palmOverlap = 0;
  private grad = V();
  private probe = V();

  /**
   * Which way to slide the hand to lower the whole cost (misses, finger overlap, sideways
   * swing), by finite differences. The fingers' shortfall alone only knows about misses.
   */
  private costGradient(wrist: THREE.Vector3, shift: THREE.Vector3, qH: THREE.Quaternion, base: number, memory: boolean, out: THREE.Vector3) {
    const h = 0.001;
    for (let k = 0; k < 3; k++) {
      this.probe.copy(shift);
      this.probe.setComponent(k, this.probe.getComponent(k) + h);
      out.setComponent(k, (this.reachCost(wrist, this.probe, qH, this.trialDir, memory) - base) / h);
    }
    return out;
  }

  /** Each left finger's knuckle, joints and tip from its last solve, in the hand frame. */
  private chain = [0, 1, 2, 3].map(() => [V(), V(), V(), V()]);

  private keepChain(i: number) {
    for (let j = 0; j < 4; j++) this.chain[i][j].copy(lastDigit.joints[j]);
  }

  /** How far neighbouring fingers pass into each other (m): the worst pair, and the penalty past the squish. */
  private fingerOverlaps(): { worst: number; penalty: number } {
    let worst = 0;
    let penalty = 0;
    for (let a = 0; a < 3; a++) {
      const A = this.chain[a];
      const B = this.chain[a + 1];
      let overlap = -Infinity;
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++) {
          const gap = segmentDistance(A[i], A[i + 1], B[j], B[j + 1]);
          overlap = Math.max(overlap, FINGER_RADIUS[a][i] + FINGER_RADIUS[a + 1][j] - gap);
        }
      worst = Math.max(worst, overlap);
      const beyond = overlap - FINGER_SQUISH;
      if (beyond > 0) penalty += beyond * beyond;
    }
    return { worst: Math.max(0, worst), penalty };
  }

  private wristL = V();
  private trial = V();
  private comfort = V();

  /** Hand shift (performer space) that puts each pressed note under a comfortably curved finger. */
  private comfortShift(wrist: THREE.Vector3, qH: THREE.Quaternion, out: THREE.Vector3): THREE.Vector3 {
    out.set(0, 0, 0);
    let weight = 0;
    this.handPos.copy(wrist);
    FINGERS.forEach((f, i) => {
      const w = this.reachWeight(i);
      if (w < 0.0005) return;
      // fingertip of a relaxed curl, in the hand frame (fingers along +X, curling toward −Y)
      const [a, b, c] = this.rig.hand.lengths[f];
      const mcp = this.rig.hand.mcp[f];
      const t1 = COMFORT_FLEX;
      const t2 = t1 + COMFORT_BEND;
      const t3 = t1 + COMFORT_BEND * (1 + FINGER_OPTS.coupling);
      this.comfort.set(
        mcp[0] + a * Math.cos(t1) + b * Math.cos(t2) + c * Math.cos(t3),
        mcp[1] - a * Math.sin(t1) - b * Math.sin(t2) - c * Math.sin(t3),
        mcp[2],
      );
      this.toHand(this.t1.copy(this.targets.finger[i]), this.qi, this.oi);
      out.addScaledVector(this.t1.sub(this.comfort).applyQuaternion(qH), w);
      weight += w;
    });
    if (weight > 0) out.multiplyScalar(1 / weight);
    if (out.length() > PALM_MAX_SHIFT) out.setLength(PALM_MAX_SHIFT);
    return out;
  }
  private trialDir = V();

  private fingerUp = [0, 0, 0, 0];
  private fingerDown = [0, 0, 0, 0];

  /**
   * How much a finger pulls the hand. The playing finger (fully down) decides; fingers merely
   * held down behind it pull only lightly, since a player would rather lift them than bend
   * the hand out of shape for a finger that does not sound.
   */
  private reachWeight(i: number): number {
    const p = this.targets.press[i];
    return p > 0.95 ? p * p : 0.05 * p * p;
  }

  /** Held-down fingers the hand can no longer keep on the string lift off (smoothly). */
  private liftUnreachable(wrist: THREE.Vector3) {
    this.handPos.copy(wrist);
    for (let i = 0; i < 4; i++) {
      const press = this.targets.press[i];
      if (press < 0.05 || press > 0.95) continue;
      this.toHand(this.t1.copy(this.targets.finger[i]), this.qi, this.oi);
      const miss = this.solveFinger(i, this.t1);
      const lift = Math.min(1, Math.max(0, (miss - 0.002) / 0.006));
      if (lift <= 0) continue;
      const p = press * (1 - lift);
      this.targets.press[i] = p;
      this.targets.finger[i].z = lerp(this.fingerUp[i], this.fingerDown[i], p);
    }
  }

  /** Score time of the current update. */
  private simClock = 0;
  private palmPrev = V();
  private palmPrevT = NaN;
  private palmWorst = 0;
  private best = V();
  private start = V();

  /** Guarded descent from `shift` (updated in place); returns the final cost, worst miss in `palmWorst`. */
  private descend(wrist: THREE.Vector3, qH: THREE.Quaternion, shift: THREE.Vector3, memory = true): number {
    const dir = this.step;
    let cost = this.reachCost(wrist, shift, qH, dir, memory);
    let worst = this.palmWorst;
    let overlap = this.palmOverlap;
    const tryMove = (d: THREE.Vector3, scales: number[]) => {
      for (const a of scales) {
        this.trial.copy(shift).addScaledVector(d, a);
        if (this.trial.length() > PALM_MAX_SHIFT) this.trial.setLength(PALM_MAX_SHIFT);
        const c = this.reachCost(wrist, this.trial, qH, this.trialDir, memory);
        if (c < cost) {
          cost = c;
          worst = this.palmWorst;
          overlap = this.palmOverlap;
          shift.copy(this.trial);
          dir.copy(this.trialDir);
          return true;
        }
      }
      return false;
    };
    for (let pass = 0; pass < 12; pass++) {
      // 1) bring short fingers in; 2) otherwise slide downhill on the whole cost, which is
      // what separates fingers that cross
      let moved = dir.lengthSq() > 1e-10 && tryMove(dir, [1, 0.5, 0.25, 0.125, 0.0625]);
      if (!moved && (overlap > FINGER_SQUISH || pass === 0)) {
        const g = this.costGradient(wrist, shift, qH, cost, memory, this.grad);
        if (g.lengthSq() > 0) {
          g.normalize().negate();
          moved = tryMove(g, [0.008, 0.004, 0.002, 0.001]);
        }
      }
      if (!moved) break;
    }
    this.palmWorst = worst;
    this.palmOverlap = overlap;
    return cost;
  }

  /**
   * Slide the hand, keeping its angle, until the pressed fingertips reach their notes —
   * what a player's hand does when the wrist angle changes. Moving the hand moves every
   * fingertip target by the same amount, so the fingers that fall short say which way to go;
   * each move is only kept if it lowers the total shortfall, so the hand never oscillates
   * between fingers. The search starts from last frame's placement (the hand has memory and
   * moves continuously); only if a finger still misses does it also try staying at the
   * posture and a placement where every note sits under a comfortably curved finger.
   * Returns the distance moved; `wrist` is updated in place.
   */
  private adaptPalm(wrist: THREE.Vector3, qH: THREE.Quaternion, t: number): number {
    const dt = t - this.palmPrevT;
    if (!(dt >= 0 && dt < 0.25)) this.palmPrev.set(0, 0, 0); // after a seek: start fresh
    const shift = this.shift.copy(this.palmPrev);
    this.descend(wrist, qH, shift);
    if (this.palmWorst > PALM_RETRY_MISS ** 2 || this.palmOverlap > FINGER_SQUISH + 0.002) {
      // a finger still misses: judge the alternatives on accuracy alone (the speed limit below
      // keeps the hand continuous), and only switch for a clear gain so it doesn't dither
      let cost = this.reachCost(wrist, shift, qH, this.trialDir, false);
      for (const pick of [0, 1]) {
        if (pick === 0) this.start.set(0, 0, 0);
        else this.comfortShift(wrist, qH, this.start);
        const c = this.descend(wrist, qH, this.start, false);
        if (c < cost * 0.7 - 1e-6) {
          cost = c;
          shift.copy(this.start);
        }
      }
    }
    // a hand has mass: limit how fast the slide itself can change
    if (dt > 0 && dt < 0.25) {
      const maxStep = PALM_MAX_SPEED * dt;
      this.best.subVectors(shift, this.palmPrev);
      if (this.best.length() > maxStep) shift.copy(this.palmPrev).add(this.best.setLength(maxStep));
    }
    this.palmPrev.copy(shift);
    this.palmPrevT = t;
    wrist.add(shift);
    return shift.length();
  }

  /** How far the knuckles or palm have sunk into the neck/fingerboard block (0 if clear). */
  private palmInsideNeck(qH: THREE.Quaternion): number {
    const spec = this.spec;
    const k = spec.body.scaleW;
    const neckDepth = 0.02 * k;
    const top = spec.body.bottom + spec.body.length;
    const h = this.rig.hand;
    let worst = 0;
    const pts: [number, number, number][] = [...FINGERS.map((f) => h.mcp[f]), [h.mcp.middle[0] * 0.55, -0.012, 0]];
    for (const q of pts) {
      // hand frame → instrument frame
      const v = this.t2.set(q[0], q[1], q[2]).applyQuaternion(qH).add(this.wrist).sub(this.oi);
      v.applyQuaternion(this.q3.copy(this.qi).invert());
      if (v.y < top || v.y > spec.scale + 0.01) continue;
      const halfW = fingerboardWidth(spec, v.y) / 2;
      const zTop = fingerboardCentreZ(spec, v.y);
      const zBot = zTop - spec.fingerboardThickness - neckDepth;
      // a knuckle is a ~1 cm thick joint: count it as inside once its centre is that close
      const r = 0.008;
      const depth = Math.min(halfW + r - Math.abs(v.x), zTop + r - v.z, v.z - (zBot - r));
      if (depth > worst) worst = depth;
    }
    return worst;
  }

  private solveLeftArm(c: ControlSample) {
    const p = this.posture;
    const spec = this.spec;
    const b = this.rig.bones;
    const L = this.loose;
    const low = 1 - c.lhString / (spec.strings.length - 1);
    const vib = c.vib * spec.vibratoTravel;

    // hand orientation relative to the neck
    const wrap = L.wrap;
    const qH = this.qHand.set(-0.5, -0.5, -0.5, 0.5); // X→Zl, Y→Xl, Z→Yl
    qH.premultiply(this.qi);
    const po = this.palmOffset;
    const at = this.handPlace(c);
    for (const k of PALM_AXES) {
      const r = this.palmRange[k];
      po[k] = lerp(r.neck[0], r.neck[1], at.neck) + lerp(r.strings[0], r.strings[1], at.strings);
    }
    qH.multiply(this.q1.setFromAxisAngle(this.t1.set(0, 0, 1), -(wrap + po.wrap)));
    qH.multiply(this.q1.setFromAxisAngle(this.t1.set(0, 1, 0), -(p.tilt + po.tilt)));
    qH.multiply(this.q1.setFromAxisAngle(this.t1.set(1, 0, 0), p.roll + po.roll + c.vib * 0.035));

    // index knuckle beside the fingerboard at the hand's position
    const y = spec.scale - stopDistance(spec, c.lhBase + p.knuckleSemis) + p.knuckleAlong + vib;
    const kx = fingerboardWidth(spec, y) / 2 + lerp(p.knuckleOutHigh, p.knuckleOutLow, low);
    const kz = fingerboardCentreZ(spec, y) + lerp(p.knuckleUpHigh, p.knuckleUpLow, low);
    const knuckle = this.tgt.set(kx, y, kz).applyQuaternion(this.qi).add(this.oi);
    const k = this.rig.hand.mcp.index;
    // its own vector: `handPos` is scratch for the finger solves below
    const wristTarget = this.wristL.set(k[0], k[1], k[2]).applyQuaternion(qH).negate().add(knuckle);

    // where every left fingertip has to be (instrument frame)
    const hoverBase = 0.005 + 0.011 * this.fingerLift;
    FINGERS.forEach((_, i) => {
      const press = L.press[i];
      const yf = L.along[i];
      const sp = stringPoint(spec, L.string[i], yf, this.sp);
      const down = fingerboardZ(spec, sp.x, yf) + spec.stringRadius * 2 + TIP_RADIUS;
      const up = sp.z + TIP_RADIUS + hoverBase * HOVER_SCALE[i];
      this.targets.finger[i].set(sp.x, yf, lerp(up, down, press));
      this.targets.press[i] = press;
      this.fingerUp[i] = up;
      this.fingerDown[i] = down;
    });

    this.qInv.copy(qH).invert();
    this.debug.palmShift = this.palmAdapt ? this.adaptPalm(wristTarget, qH, this.simClock) : 0;
    if (this.palmAdapt) this.liftUnreachable(wristTarget);

    this.debug.reachLeft = this.solveArm('l', wristTarget, qH, L.swivelL);
    // the hand bone's rotation is relative to the forearm: read the wrist bend off its finger axis
    const fx = this.t2.set(1, 0, 0).applyQuaternion(b.hand_l.quaternion);
    this.debug.wristFlex = (Math.atan2(-fx.y, fx.x) * 180) / Math.PI;
    this.debug.wristDev = (Math.atan2(fx.z, Math.hypot(fx.x, fx.y)) * 180) / Math.PI;

    this.handPos.copy(this.wrist);
    this.debug.pressedMiss = 0;
    FINGERS.forEach((f, i) => {
      const press = this.targets.press[i];
      this.toHand(this.t1.copy(this.targets.finger[i]), this.qi, this.oi);
      this.debug.fingerError[i] = this.solveFinger(i, this.t1);
      this.keepChain(i);
      if (press > 0.98) this.debug.pressedMiss = Math.max(this.debug.pressedMiss, this.debug.fingerError[i]);
      this.debug.fingerBend[i] = lastDigit.bend;
      this.debug.fingerFlex[i] = lastDigit.flex;
    });
    this.debug.palmInNeck = this.palmInsideNeck(qH);
    this.debug.fingerOverlap = this.fingerOverlaps().worst;

    // thumb: beside the neck on the violin, behind it on the cello
    const ty = spec.scale - stopDistance(spec, c.lhBase + (spec.kind === 'cello' ? 1 : 0.3)) + vib * 0.5;
    if (spec.kind === 'violin') {
      this.t1.set(-fingerboardWidth(spec, ty) / 2 - 0.007, ty, fingerboardCentreZ(spec, ty) - 0.004);
    } else {
      this.t1.set(0.002, ty, fingerboardCentreZ(spec, ty) - spec.fingerboardThickness - 0.03);
    }
    this.targets.thumb.copy(this.t1);
    this.toHand(this.t1, this.qi, this.oi);
    this.solveThumb('l', this.t1);
  }
}

function buildStool(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'stool';
  const mat = new THREE.MeshStandardMaterial({ color: 0x2a2623, roughness: 0.7 });
  const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.05, 28), mat);
  seat.position.set(0, 0.475, -0.03);
  g.add(seat);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.46, 8), mat);
    leg.position.set(Math.cos(a) * 0.15, 0.23, Math.sin(a) * 0.15 - 0.03);
    g.add(leg);
  }
  g.traverse((o) => {
    o.castShadow = true;
    o.receiveShadow = true;
  });
  return g;
}
