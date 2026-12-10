import type { InstrumentKind } from '../score/types';

/**
 * Everything the planners and the pose solver need to know about an instrument.
 *
 * Instrument-local frame (metres), shared by violin and cello:
 *   origin  centre of the bridge feet on the top plate
 *   +Y      along the strings toward the nut / scroll
 *   +Z      out of the top plate
 *   +X      from the lowest string toward the highest string
 */
export interface InstrumentSpec {
  kind: InstrumentKind;
  label: string;
  /** Low → high. */
  strings: { name: string; roman: string; openMidi: number }[];
  /** Vibrating string length, nut → bridge. */
  scale: number;
  bridgeHeight: number;
  /** Distance between adjacent strings on the bridge / at the nut. */
  bridgeSpacing: number;
  nutSpacing: number;
  /** Radius of the bridge and fingerboard curve. */
  curveRadius: number;
  nutHeight: number;
  fingerboardLength: number;
  fingerboardNutWidth: number;
  fingerboardEndWidth: number;
  fingerboardThickness: number;
  /** String clearance above the fingerboard at its bridge end. */
  action: number;
  body: { length: number; bottom: number; scaleW: number; ribs: number };
  stringRadius: number;
  bow: { hair: number; stickHeight: number; stickRadius: number; frogSide: 1 | -1 };
  /** Bow contact point, metres from the bridge: sul tasto … near the bridge. */
  contactFar: number;
  contactNear: number;

  // ---- left-hand model (how a player thinks about the hand frame) ----
  /** Semitone offsets above the 1st finger that each finger covers in a closed hand. */
  fingerOffsets: number[][];
  /** Offsets reachable only by stretching (violin 4th-finger extension, cello extended hand). */
  extendedOffsets: number[][];
  /** Offsets used to park an idle finger over the string. */
  defaultOffsets: number[];
  maxBase: number;
  /** Position name for each 1st-finger semitone (index = semitones above the open string). */
  positionNames: string[];
  /** Preference cost for each 1st-finger semitone. */
  positionCost: number[];
  openStringCost: number;
  fourthFingerCost: number;
  vibratoRate: number;
  /** Peak hand travel of the vibrato along the string, metres. */
  vibratoTravel: number;
}

export const VIOLIN: InstrumentSpec = {
  kind: 'violin',
  label: 'Violin',
  strings: [
    { name: 'G', roman: 'IV', openMidi: 55 },
    { name: 'D', roman: 'III', openMidi: 62 },
    { name: 'A', roman: 'II', openMidi: 69 },
    { name: 'E', roman: 'I', openMidi: 76 },
  ],
  scale: 0.328,
  bridgeHeight: 0.034,
  bridgeSpacing: 0.0115,
  nutSpacing: 0.0055,
  curveRadius: 0.042,
  nutHeight: 0.019,
  fingerboardLength: 0.27,
  fingerboardNutWidth: 0.0245,
  fingerboardEndWidth: 0.043,
  fingerboardThickness: 0.006,
  action: 0.0038,
  body: { length: 0.356, bottom: -0.163, scaleW: 1, ribs: 0.031 },
  stringRadius: 0.00045,
  bow: { hair: 0.65, stickHeight: 0.02, stickRadius: 0.0038, frogSide: 1 },
  contactFar: 0.055,
  contactNear: 0.02,
  fingerOffsets: [[0], [1, 2], [3, 4], [5]],
  extendedOffsets: [[], [], [], [6]],
  defaultOffsets: [0, 2, 3, 5],
  maxBase: 13,
  positionNames: ['1st', '1st', '1st', '2nd', '2nd', '3rd', '4th', '4th', '5th', '5th', '6th', '7th', '7th', '8th', '8th'],
  positionCost: [0, 0.3, 0, 1.1, 1.0, 0.35, 1.3, 1.1, 1.4, 1.4, 1.9, 2.2, 2.3, 2.8, 3.0],
  openStringCost: 2.2,
  fourthFingerCost: 0.5,
  vibratoRate: 5.9,
  vibratoTravel: 0.0045,
};

export const CELLO: InstrumentSpec = {
  kind: 'cello',
  label: 'Cello',
  strings: [
    { name: 'C', roman: 'IV', openMidi: 36 },
    { name: 'G', roman: 'III', openMidi: 43 },
    { name: 'D', roman: 'II', openMidi: 50 },
    { name: 'A', roman: 'I', openMidi: 57 },
  ],
  scale: 0.69,
  bridgeHeight: 0.09,
  bridgeSpacing: 0.0158,
  nutSpacing: 0.0072,
  curveRadius: 0.066,
  nutHeight: 0.036,
  fingerboardLength: 0.58,
  fingerboardNutWidth: 0.032,
  fingerboardEndWidth: 0.064,
  fingerboardThickness: 0.011,
  action: 0.0065,
  body: { length: 0.755, bottom: -0.34, scaleW: 2.08, ribs: 0.118 },
  stringRadius: 0.0009,
  bow: { hair: 0.6, stickHeight: 0.025, stickRadius: 0.0048, frogSide: -1 },
  contactFar: 0.125,
  contactNear: 0.045,
  fingerOffsets: [[0], [1], [2], [3]],
  extendedOffsets: [[], [2], [3], [4]],
  defaultOffsets: [0, 1, 2, 3],
  maxBase: 12,
  positionNames: ['½', '½', '1st', '2nd', '2nd', '3rd', '3rd', '4th', '5th', '5th', '6th', '6th', '7th', '7th'],
  positionCost: [0, 0.5, 0, 1.0, 0.9, 0.9, 1.3, 0.6, 1.8, 1.8, 2.3, 2.5, 2.8, 3.2],
  openStringCost: 0.5,
  fourthFingerCost: 0.05,
  vibratoRate: 5.1,
  vibratoTravel: 0.007,
};

export function specFor(kind: InstrumentKind): InstrumentSpec {
  return kind === 'cello' ? CELLO : VIOLIN;
}

// ------------------------------------------------------------------------------------------
// Geometry helpers. `s` is a continuous string index (0 = lowest), so in-between values
// describe string crossings.
// ------------------------------------------------------------------------------------------

const sag = (spec: InstrumentSpec, x: number) => spec.curveRadius - Math.sqrt(Math.max(1e-9, spec.curveRadius ** 2 - x * x));

export function bridgeX(spec: InstrumentSpec, s: number): number {
  return (s - 1.5) * spec.bridgeSpacing;
}
export function nutX(spec: InstrumentSpec, s: number): number {
  return (s - 1.5) * spec.nutSpacing;
}
/** Bow-plane angle for a string level: the tangent of the bridge curve at that string. */
export function bowAngle(spec: InstrumentSpec, s: number): number {
  return Math.asin(Math.max(-0.95, Math.min(0.95, bridgeX(spec, s) / spec.curveRadius)));
}
/** Distance from the nut (m) for a stop `semitones` above the open string. */
export function stopDistance(spec: InstrumentSpec, semitones: number): number {
  return spec.scale * (1 - Math.pow(2, -semitones / 12));
}
/** Point on string `s` at height `y` (0 = bridge, scale = nut), instrument-local. */
export function stringPoint(spec: InstrumentSpec, s: number, y: number, out: { x: number; y: number; z: number }) {
  const f = Math.min(1, Math.max(0, y / spec.scale)); // 0 at the bridge, 1 at the nut
  const xb = bridgeX(spec, s);
  const xn = nutX(spec, s);
  const zb = spec.bridgeHeight - sag(spec, xb);
  const zn = spec.nutHeight - sag(spec, xn);
  out.x = xb + (xn - xb) * f;
  out.y = y;
  out.z = zb + (zn - zb) * f;
  return out;
}
/** Fingerboard centre-line height at `y`. */
export function fingerboardCentreZ(spec: InstrumentSpec, y: number): number {
  const end = spec.scale - spec.fingerboardLength;
  const zNut = spec.nutHeight - 0.0009;
  const fEnd = end / spec.scale;
  const zEnd = spec.bridgeHeight + (spec.nutHeight - spec.bridgeHeight) * fEnd - spec.action;
  const u = Math.min(1.2, Math.max(0, (spec.scale - y) / spec.fingerboardLength));
  return zNut + (zEnd - zNut) * u;
}
export function fingerboardWidth(spec: InstrumentSpec, y: number): number {
  const u = Math.min(1, Math.max(0, (spec.scale - y) / spec.fingerboardLength));
  return spec.fingerboardNutWidth + (spec.fingerboardEndWidth - spec.fingerboardNutWidth) * u;
}
/** Fingerboard surface height under the point (x, y). */
export function fingerboardZ(spec: InstrumentSpec, x: number, y: number): number {
  return fingerboardCentreZ(spec, y) - sag(spec, x);
}
