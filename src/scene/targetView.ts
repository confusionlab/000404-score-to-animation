import * as THREE from 'three';
import {
  fingerboardCentreZ,
  fingerboardWidth,
  stopDistance,
  stringPoint,
  type InstrumentSpec,
} from '../perform/instruments';

/** Live contact targets, in the instrument's frame (bow-hold points in the bow's frame). */
export interface ContactTargets {
  /** Where each left fingertip should be (1st..4th finger) and where it actually is. */
  finger: THREE.Vector3[];
  tip: THREE.Vector3[];
  press: number[];
  thumb: THREE.Vector3;
  /** Where the hair meets the string. */
  bowContact: THREE.Vector3;
  bowLift: number;
}

export function emptyTargets(): ContactTargets {
  const v = () => new THREE.Vector3();
  return {
    finger: [v(), v(), v(), v()],
    tip: [v(), v(), v(), v()],
    press: [0, 0, 0, 0],
    thumb: v(),
    bowContact: v(),
    bowLift: 0,
  };
}

/** One colour per finger, the same order a player numbers them (1 = index … 4 = little). */
export const FINGER_COLORS = [0xff6b5e, 0xffb347, 0x7ad67a, 0x5fa8ff];
const THUMB_COLOR = 0xc58cff;
const BOW_COLOR = 0xffe066;
const MISS_COLOR = 0xff4d4d;

const line = (pts: THREE.Vector3[], color: number, opacity = 1) =>
  new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }),
  );

/** Markers draw on top of everything so a target hidden under a finger stays visible. */
function marker(radius: number, color: number) {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 14, 10),
    new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false }),
  );
  m.renderOrder = 10;
  return m;
}

/**
 * A stripped-down instrument: flat fingerboard, strings, a dot at every semitone stop,
 * body and bow as outlines, plus live markers for everything the hands have to touch.
 */
export class TargetView {
  /** Placed with the instrument's pose. */
  readonly group = new THREE.Group();
  /** Placed with the bow's pose. */
  readonly bowGroup = new THREE.Group();

  private fingerMarks: THREE.Mesh[] = [];
  private tipMarks: THREE.Mesh[] = [];
  private missLines: THREE.Line[] = [];
  private thumbMark: THREE.Mesh;
  private contactMark: THREE.Mesh;

  constructor(
    spec: InstrumentSpec,
    bowHold: { at: THREE.Vector3; finger: number }[],
  ) {
    this.group.name = `${spec.kind}_targets`;
    this.bowGroup.name = `${spec.kind}_bow_targets`;
    const k = spec.body.scaleW;
    const g = this.group;
    const p = { x: 0, y: 0, z: 0 };
    const P = (s: number, y: number) => {
      stringPoint(spec, s, y, p);
      return new THREE.Vector3(p.x, p.y, p.z);
    };

    // body: a flat translucent slab with its edges drawn
    const w = 0.21 * k;
    const body = new THREE.BoxGeometry(w, spec.body.length, spec.body.ribs);
    body.translate(0, spec.body.bottom + spec.body.length / 2, -spec.body.ribs / 2);
    g.add(new THREE.Mesh(body, new THREE.MeshBasicMaterial({ color: 0x8a6a4a, transparent: true, opacity: 0.12, depthWrite: false })));
    g.add(new THREE.LineSegments(new THREE.EdgesGeometry(body), new THREE.LineBasicMaterial({ color: 0xb08a60, transparent: true, opacity: 0.5 })));

    // fingerboard: a flat tapered quad just under the strings
    const yEnd = spec.scale - spec.fingerboardLength;
    const quad = new THREE.BufferGeometry();
    const wn = fingerboardWidth(spec, spec.scale) / 2;
    const we = fingerboardWidth(spec, yEnd) / 2;
    const zn = fingerboardCentreZ(spec, spec.scale);
    const ze = fingerboardCentreZ(spec, yEnd);
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-wn, spec.scale, zn, wn, spec.scale, zn, we, yEnd, ze, -we, yEnd, ze], 3));
    quad.setIndex([0, 2, 1, 0, 3, 2]);
    g.add(new THREE.Mesh(quad, new THREE.MeshBasicMaterial({ color: 0x222831, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })));

    // strings, nut and bridge
    const last = spec.strings.length - 1;
    for (let s = 0; s <= last; s++) g.add(line([P(s, spec.scale), P(s, 0)], 0xe8e8e8));
    g.add(line([P(-0.3, spec.scale), P(last + 0.3, spec.scale)], 0xffffff, 0.8));
    g.add(line([P(-0.3, 0), P(last + 0.3, 0)], 0xd9b07a));

    // a dot at every semitone stop; octaves and the usual position landmarks a bit brighter
    const dots: number[] = [];
    const strong: number[] = [];
    for (let s = 0; s <= last; s++) {
      for (let n = 1; n <= spec.maxBase + 7; n++) {
        const v = P(s, spec.scale - stopDistance(spec, n));
        (n % 12 === 0 || n === 5 || n === 7 ? strong : dots).push(v.x, v.y, v.z);
      }
    }
    const dotGeom = (arr: number[]) => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    g.add(new THREE.Points(dotGeom(dots), new THREE.PointsMaterial({ color: 0x9aa4b2, size: 3, sizeAttenuation: false })));
    g.add(new THREE.Points(dotGeom(strong), new THREE.PointsMaterial({ color: 0xffffff, size: 5, sizeAttenuation: false })));

    // live markers
    for (let i = 0; i < 4; i++) {
      const target = marker(0.0042, FINGER_COLORS[i]);
      const tip = marker(0.0022, 0xffffff);
      const miss = line([new THREE.Vector3(), new THREE.Vector3()], MISS_COLOR);
      (miss.material as THREE.LineBasicMaterial).depthTest = false;
      miss.renderOrder = 11;
      this.fingerMarks.push(target);
      this.tipMarks.push(tip);
      this.missLines.push(miss);
      g.add(target, tip, miss);
    }
    this.thumbMark = marker(0.0045, THUMB_COLOR);
    this.contactMark = marker(0.005, BOW_COLOR);
    g.add(this.thumbMark, this.contactMark);

    // bow: hair and stick as lines, frog as a small outline, bow-hold targets on the stick
    const b = this.bowGroup;
    const hair = spec.bow.hair;
    const h = spec.bow.stickHeight;
    b.add(line([new THREE.Vector3(0, 0, 0), new THREE.Vector3(hair, 0, 0)], 0xf2ecdc));
    b.add(line([new THREE.Vector3(-0.06, h, 0), new THREE.Vector3(hair + 0.01, h, 0)], 0xb07040));
    b.add(line([new THREE.Vector3(hair, 0, 0), new THREE.Vector3(hair + 0.01, h, 0)], 0xb07040));
    const frog = new THREE.BoxGeometry(0.046, h, 0.012).translate(0.019, h / 2, 0);
    b.add(new THREE.LineSegments(new THREE.EdgesGeometry(frog), new THREE.LineBasicMaterial({ color: 0x888888 })));
    for (const { at, finger } of bowHold) {
      const m = marker(0.0035, finger < 0 ? THUMB_COLOR : FINGER_COLORS[finger]);
      m.position.copy(at);
      b.add(m);
    }
  }

  /** Move the live markers to this frame's targets. */
  update(t: ContactTargets) {
    for (let i = 0; i < 4; i++) {
      const pressed = t.press[i] > 0.5;
      const fm = this.fingerMarks[i];
      fm.position.copy(t.finger[i]);
      (fm.material as THREE.MeshBasicMaterial).opacity = pressed ? 1 : 0.3;
      fm.scale.setScalar(pressed ? 1 : 0.7);
      this.tipMarks[i].position.copy(t.tip[i]);
      // a red line from where the fingertip is to where it should be, for pressed fingers
      const ml = this.missLines[i];
      ml.visible = pressed;
      const pos = ml.geometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, t.tip[i].x, t.tip[i].y, t.tip[i].z);
      pos.setXYZ(1, t.finger[i].x, t.finger[i].y, t.finger[i].z);
      pos.needsUpdate = true;
      ml.geometry.computeBoundingSphere();
    }
    this.thumbMark.position.copy(t.thumb);
    this.contactMark.position.copy(t.bowContact);
    // dim the bow contact while the bow is off the string
    (this.contactMark.material as THREE.MeshBasicMaterial).opacity = t.bowLift > 0.004 ? 0.3 : 1;
  }
}
