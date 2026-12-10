import type { NotePlan, PartPlan } from '../perform/plan';
import type { Score } from '../score/types';
import { Track, type Key } from './track';

/** The handful of knobs that shape the animation. */
export interface AnimParams {
  /** Bake resolution in Hz. */
  sampleRate: number;
  /** 0..1 — how rounded every transition is. */
  smoothness: number;
  /** 0..1 — how early fingers, arm and bow prepare for what comes next. */
  anticipation: number;
  /** 0..1.5 — body movement: breathing, sway, leaning into dynamics, cues. */
  expressiveness: number;
  /** 0..1.5 — vibrato width. */
  vibrato: number;
  /** 0.5..1.5 — how much bow is used. */
  bowAmount: number;
  /** 0..1.5 — how high idle fingers lift off the string. */
  fingerLift: number;
  /** 0..1.5 — mass of the body, arms and fingers: lag, follow-through and settle (0 = rigid). */
  inertia: number;
}

export const DEFAULT_PARAMS: AnimParams = {
  sampleRate: 120,
  smoothness: 0.6,
  anticipation: 0.6,
  expressiveness: 0.8,
  vibrato: 0.8,
  bowAmount: 1,
  fingerLift: 0.8,
  inertia: 0.8,
};

export const PRE_ROLL = 2.4;
export const POST_ROLL = 3.4;

/** Everything the pose solver needs at one instant. */
export interface ControlSample {
  /** Bow contact point along the hair, 0 frog … 1 tip. */
  bowPos: number;
  /** Continuous string index under the bow. */
  bowLevel: number;
  /** Height of the hair above the string, metres. */
  bowLift: number;
  /** Sounding point 0 fingerboard … 1 bridge. */
  bowContact: number;
  /** 0 playing/ready … 1 resting with the bow away from the instrument. */
  rest: number;
  /** Hand frame: 1st-finger place in semitones above the open string. */
  lhBase: number;
  /** String the left hand and elbow are set up for. */
  lhString: number;
  /** Per finger (index 0 = 1st finger): place, string and pressure 0 hover … 1 stopped. */
  fStop: number[];
  fString: number[];
  fPress: number[];
  /** Signed vibrato oscillation, −1..1 scaled by depth. */
  vib: number;
  lean: number;
  sway: number;
  twist: number;
  nod: number;
  breath: number;
  gaze: number;
  /** Slow average of the bow position, for the torso to follow. */
  bowFollow: number;
}

export function emptySample(): ControlSample {
  return {
    bowPos: 0.3, bowLevel: 1.5, bowLift: 0.04, bowContact: 0.4, rest: 0, lhBase: 2, lhString: 1.5,
    fStop: [2, 4, 5, 7], fString: [1.5, 1.5, 1.5, 1.5], fPress: [0, 0, 0, 0],
    vib: 0, lean: 0, sway: 0, twist: 0, nod: 0, breath: 0, gaze: 0, bowFollow: 0.4,
  };
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export class Controls {
  constructor(
    readonly t0: number,
    readonly t1: number,
    private tr: Record<string, Track>,
    private fingers: { stop: Track; string: Track; press: Track }[],
  ) {}

  sample(t: number, out: ControlSample): ControlSample {
    const tr = this.tr;
    out.bowPos = tr.bowPos.sample(t);
    out.bowLevel = tr.bowLevel.sample(t);
    out.bowLift = Math.max(0, tr.bowLift.sample(t));
    out.bowContact = tr.bowContact.sample(t);
    out.rest = clamp(tr.rest.sample(t), 0, 1);
    out.lhBase = tr.lhBase.sample(t);
    out.lhString = tr.lhString.sample(t);
    for (let f = 0; f < 4; f++) {
      // finger places are kept relative to the hand frame, so fingers ride along in a shift
      out.fStop[f] = Math.max(0.5, out.lhBase + this.fingers[f].stop.sample(t));
      out.fString[f] = this.fingers[f].string.sample(t);
      out.fPress[f] = clamp(this.fingers[f].press.sample(t), 0, 1);
    }
    out.vib = tr.vibAmp.sample(t) * Math.sin(tr.vibPhase.sample(t));
    out.lean = tr.lean.sample(t);
    out.sway = tr.sway.sample(t);
    out.twist = tr.twist.sample(t);
    out.nod = tr.nod.sample(t);
    out.breath = tr.breath.sample(t);
    out.gaze = clamp(tr.gaze.sample(t), 0, 1);
    out.bowFollow = tr.bowFollow.sample(t);
    return out;
  }
}

/** Where an idle finger waits while note `i` is played: over the place it is needed next. */
function fingerSpot(N: NotePlan[], i: number, f: number, pp: PartPlan, handString: number) {
  const c = N[i];
  if (c.finger === f) return { stop: c.stop, string: c.string, press: 1 };
  const spec = pp.spec;
  let found: NotePlan | undefined;
  for (let j = i + 1; j < Math.min(N.length, i + 7) && !found; j++) {
    if (N[j].base !== c.base) break;
    if (N[j].finger === f) found = N[j];
  }
  for (let j = i - 1; j >= Math.max(0, i - 5) && !found; j--) {
    if (N[j].base !== c.base) break;
    if (N[j].finger === f) found = N[j];
  }
  const offs = c.extended && spec.extendedOffsets[f - 1].length ? spec.extendedOffsets[f - 1][0] : spec.defaultOffsets[f - 1];
  let stop = found ? found.stop : c.base + offs;
  let string = found ? found.string : c.finger > 0 ? c.string : handString;
  if (c.finger > 0 && string === c.string) {
    // on the playing string the fingers must stay in order
    const ordered = f < c.finger ? stop < c.stop : stop > c.stop;
    if (!ordered) stop = c.stop + (spec.defaultOffsets[f - 1] - spec.defaultOffsets[c.finger - 1]);
  }
  // fingers below the playing finger stay down on the same string
  const press = c.finger > 0 && f < c.finger && string === c.string ? 0.8 : 0;
  if (c.finger === 0) string = found ? found.string : handString;
  return { stop: Math.max(0.6, stop), string, press };
}

/**
 * Turn a part's performance plan into smooth control curves.
 * Each curve starts as the literal plan (steps and ramps placed where a player would
 * move) and is then filtered forward-and-backward, which rounds the motion and lets it
 * begin before the event — the anticipation that makes playing look intentional.
 */
export function bakeControls(pp: PartPlan, score: Score, params: AnimParams): Controls {
  const fs = params.sampleRate;
  const tA = -PRE_ROLL;
  const tB = score.duration + POST_ROLL;
  const mk = (fill = 0) => new Track(tA, tB, fs, fill);
  const sm = params.smoothness;
  const ant = params.anticipation;
  const N = pp.notes;
  const S = pp.strokes;
  const spec = pp.spec;
  const firstStart = N[0].note.start;
  const lastNote = N[N.length - 1].note;
  const lastEnd = lastNote.start + lastNote.dur;

  // ---------------------------------------------------------------- bow: position on the hair
  let keys: Key[] = [{ t: tA, v: S[0].from }];
  S.forEach((s, k) => {
    const prev = S[k - 1];
    if (prev && Math.abs(prev.to - s.from) > 1e-3) {
      const gap = s.t0 - prev.t1;
      const a = prev.t1 + gap * 0.2;
      const b = s.t0 - Math.min(0.14, gap * 0.25);
      keys.push({ t: a, v: prev.to }, { t: Math.max(a + 0.02, b), v: s.from, ease: 'smooth' });
    }
    for (const seg of s.segments) keys.push({ t: seg.t0, v: seg.from }, { t: seg.t1, v: seg.to, ease: 'linear' });
  });
  const lastStroke = S[S.length - 1];
  keys.push({ t: lastStroke.t1 + 0.6, v: clamp(lastStroke.to + lastStroke.dir * 0.04, 0.02, 0.98), ease: 'smooth' });
  const bowPos = mk().keys(keys).smooth(0.012 + 0.03 * sm);
  const bowFollow = mk().keys(keys).smooth(0.22);

  // ---------------------------------------------------------------- bow: string level
  keys = [{ t: tA, v: N[0].string }];
  for (let i = 1; i < N.length; i++) {
    if (N[i].string === N[i - 1].string) continue;
    const rest = N[i].note.restBefore;
    const slurred = N[i - 1].note.slurToNext;
    const lead = rest > 0.3 ? Math.min(0.6, rest * 0.6) : 0.015 + 0.03 * ant;
    const span = Math.abs(N[i].string - N[i - 1].string);
    // inside a slur the bow rolls over to the next string early and gently
    const T = rest > 0.3 ? 0.3 : Math.min((slurred ? 0.2 : 0.09) * Math.pow(span, 0.8), N[i - 1].note.dur * (slurred ? 0.5 : 0.7));
    const t = N[i].note.start - lead;
    keys.push({ t: t - T, v: N[i - 1].string }, { t, v: N[i].string, ease: 'smooth' });
  }
  const bowLevel = mk().keys(keys).smooth(0.012 + 0.03 * sm);

  // ---------------------------------------------------------------- bow: lift off the string
  const hover = 0.045;
  keys = [{ t: tA, v: hover }, { t: S[0].t0 - 0.55, v: hover }, { t: S[0].t0 - 0.04, v: 0, ease: 'smooth' }];
  S.forEach((s, k) => {
    const next = S[k + 1];
    if (!next) {
      keys.push({ t: s.t1 + 0.1, v: 0 }, { t: s.t1 + 1.1, v: 0.085, ease: 'smooth' });
      return;
    }
    const gap = next.t0 - s.t1;
    if (gap > 0.28) {
      const h = 0.02 + Math.min(0.05, 0.035 * gap);
      const up = Math.min(0.35, gap * 0.4);
      keys.push(
        { t: s.t1 + 0.02, v: 0 },
        { t: s.t1 + 0.02 + up, v: h, ease: 'smooth' },
        { t: next.t0 - 0.03 - up, v: h },
        { t: next.t0 - 0.03, v: 0, ease: 'smooth' },
      );
    } else if (gap > 0.05 && (s.style === 'spiccato' || next.style === 'spiccato')) {
      // the bow leaves the string between bounced notes
      keys.push({ t: s.t1, v: 0 }, { t: (s.t1 + next.t0) / 2, v: 0.008 + 0.02 * gap, ease: 'smooth' }, { t: next.t0 - 0.006, v: 0, ease: 'smooth' });
    }
  });
  const bowLift = mk().keys(keys).smooth(0.01 + 0.012 * sm);

  // ---------------------------------------------------------------- long rests: bow away
  keys = [];
  if (firstStart - tA > 3.2) keys.push({ t: tA, v: 1 }, { t: firstStart - 1.9, v: 1 }, { t: firstStart - 0.8, v: 0, ease: 'smooth' });
  else keys.push({ t: tA, v: 0 });
  S.forEach((s, k) => {
    const next = S[k + 1];
    if (!next) keys.push({ t: s.t1 + 1.3, v: 0 }, { t: s.t1 + 2.6, v: 1, ease: 'smooth' });
    else if (next.t0 - s.t1 > 3.6) {
      keys.push({ t: s.t1 + 0.6, v: 0 }, { t: s.t1 + 1.6, v: 1, ease: 'smooth' }, { t: next.t0 - 1.9, v: 1 }, { t: next.t0 - 0.8, v: 0, ease: 'smooth' });
    }
  });
  const rest = mk().keys(keys).smooth(0.12);

  // ---------------------------------------------------------------- bow: sounding point
  keys = [{ t: tA, v: S[0].contact }];
  S.forEach((s, k) => {
    if (k > 0) keys.push({ t: s.t0 - 0.05, v: S[k - 1].contact }, { t: s.t0 + 0.1, v: s.contact, ease: 'smooth' });
  });
  const bowContact = mk().keys(keys).smooth(0.12);

  // ---------------------------------------------------------------- left hand: position (shifts)
  keys = [{ t: tA, v: N[0].base }];
  for (let i = 1; i < N.length; i++) {
    const p = N[i - 1];
    const c = N[i];
    if (c.base === p.base) continue;
    const d = Math.abs(c.base - p.base);
    let a: number;
    let b: number;
    if (c.finger === 0) {
      // travel while the open string sounds
      a = c.note.start + 0.02;
      b = a + Math.min(0.35, c.note.dur * 0.7);
    } else if (p.finger === 0 || c.note.restBefore > 0.15) {
      const avail = (p.finger === 0 ? p.note.dur : 0) + c.note.restBefore;
      b = c.note.start - 0.03;
      a = b - clamp(avail * 0.6, 0.08, 0.4);
    } else {
      // an audible shift: late, quick, and just in time
      const T = Math.min(clamp(0.08 + 0.03 * d, 0.08, 0.3) * (0.7 + 0.6 * sm), p.note.dur * 0.6);
      b = c.note.start - 0.008;
      a = b - T;
    }
    keys.push({ t: a, v: p.base }, { t: b, v: c.base, ease: 'smooth' });
  }
  const lhBase = mk().keys(keys).smooth(0.008 + 0.012 * sm);

  // ---------------------------------------------------------------- left hand: string level of the arm
  const firstStopped = N.find((n) => n.finger > 0) ?? N[0];
  let handString = firstStopped.string;
  keys = [{ t: tA, v: handString }];
  const handStringAt: number[] = [];
  N.forEach((n) => {
    if (n.finger > 0 && n.string !== handString) {
      const restGap = n.note.restBefore;
      const t = n.note.start - (restGap > 0.3 ? Math.min(0.5, restGap * 0.6) : 0.03 + 0.05 * ant);
      const T = restGap > 0.3 ? 0.25 : 0.09;
      keys.push({ t: t - T, v: handString }, { t, v: n.string, ease: 'smooth' });
      handString = n.string;
    }
    handStringAt.push(handString);
  });
  const lhString = mk().keys(keys).smooth(0.03 + 0.05 * sm);

  // ---------------------------------------------------------------- left hand: the four fingers
  const fingers = [1, 2, 3, 4].map((f) => {
    const stopK: Key[] = [];
    const strK: Key[] = [];
    const pressK: Key[] = [];
    const spot = (i: number) => {
      const sp = fingerSpot(N, i, f, pp, handStringAt[i]);
      sp.stop -= N[i].base;
      return sp;
    };
    let prev = spot(0);
    stopK.push({ t: tA, v: prev.stop });
    strK.push({ t: tA, v: prev.string });
    pressK.push({ t: tA, v: 0 }, { t: firstStart - 0.42, v: 0 }, { t: firstStart - 0.22, v: prev.press, ease: 'smooth' });
    for (let i = 1; i < N.length; i++) {
      const cur = spot(i);
      const tOn = N[i].note.start;
      const room = N[i - 1].note.dur + N[i].note.restBefore;
      const leadPress = Math.min(0.018 + 0.03 * ant, room * 0.3);
      const moved = cur.stop !== prev.stop || cur.string !== prev.string;
      const releasing = cur.press < prev.press - 0.01;
      const held = cur.press > 0.9 && prev.press > 0.9;
      if (moved) {
        let t: number;
        let T: number;
        if (held) {
          // same finger, new place: slide (or hop) right on the change of note
          t = tOn - 0.005;
          T = Math.min(0.07, room * 0.4);
          if (cur.string !== prev.string) {
            pressK.push({ t: t - T, v: 1 }, { t: t - T * 0.5, v: 0.15, ease: 'smooth' }, { t, v: 1, ease: 'smooth' });
          }
        } else if (releasing) {
          // let go first, then travel to the next place
          T = Math.min(0.09, room * 0.4);
          t = tOn - leadPress + 0.03 + T;
        } else {
          T = Math.min(0.07, room * 0.3);
          t = tOn - Math.min(0.06 + 0.06 * ant, room * 0.5);
        }
        if (cur.stop !== prev.stop) stopK.push({ t: t - T, v: prev.stop }, { t, v: cur.stop, ease: 'smooth' });
        if (cur.string !== prev.string) strK.push({ t: t - T, v: prev.string }, { t, v: cur.string, ease: 'smooth' });
      }
      if (cur.press !== prev.press) {
        const T = Math.min(0.03, room * 0.2);
        pressK.push({ t: tOn - leadPress - T, v: prev.press }, { t: tOn - leadPress, v: cur.press, ease: 'smooth' });
      }
      prev = cur;
    }
    pressK.push({ t: lastEnd + 0.5, v: prev.press }, { t: lastEnd + 1.1, v: 0, ease: 'smooth' });
    return {
      stop: mk().keys(stopK).smooth(0.01 + 0.02 * sm),
      string: mk().keys(strK).smooth(0.01 + 0.02 * sm),
      press: mk().keys(pressK).smooth(0.006 + 0.012 * sm),
    };
  });

  // ---------------------------------------------------------------- vibrato
  keys = [{ t: tA, v: 0 }];
  N.forEach((n) => {
    if (n.vibrato <= 0) return;
    const { start, dur } = n.note;
    const depth = n.vibrato * params.vibrato;
    const a = start + Math.min(0.15, dur * 0.25);
    keys.push(
      { t: a, v: 0 },
      { t: a + Math.min(0.3, dur * 0.35), v: depth, ease: 'smooth' },
      { t: start + dur - 0.13, v: depth },
      { t: start + dur - 0.02, v: 0, ease: 'smooth' },
    );
  });
  const vibAmp = mk().keys(keys).smooth(0.03);
  const vibPhase = mk();
  {
    let ni = 0;
    let phase = 0;
    for (let i = 0; i < vibPhase.length; i++) {
      const t = vibPhase.time(i);
      while (ni + 1 < N.length && t >= N[ni + 1].note.start) ni++;
      const rate = spec.vibratoRate * (1 + 0.07 * Math.sin(ni * 12.9898 + 1.7));
      phase += (2 * Math.PI * rate) / fs;
      vibPhase.data[i] = phase;
    }
  }

  // ---------------------------------------------------------------- body
  const expr = params.expressiveness;
  const ph = spec.kind === 'cello' ? 1.1 : 0;
  const dyn = mk().keys(N.map((n) => ({ t: n.note.start, v: n.note.dynamic }))).smooth(0.5);
  const measure = (t: number) => score.timeToBeat(t) / score.beatsPerMeasure;
  const lean = mk().map((_, t, i) => expr * (0.16 * (dyn.data[i] - 0.42) + 0.028 * Math.sin(Math.PI * measure(t) + ph)));
  const sway = mk().map((_, t) => {
    const m = measure(t);
    return expr * (0.04 * Math.sin(Math.PI * m + ph * 1.7 + 0.4) + 0.018 * Math.sin(2 * Math.PI * 0.37 * m + 1.3 + ph));
  });
  const twist = mk().map((_, t) => expr * 0.045 * Math.sin(Math.PI * 0.5 * measure(t) + 0.7 + ph));

  const breath = mk();
  const nod = mk();
  const gaze = mk();
  N.forEach((n, i) => {
    const t = n.note.start;
    const beat = score.beatToTime(n.note.startBeat + 1) - t;
    if (i === 0 || n.note.restBefore >= 1.2) {
      // breathe in during the beat before an entry, land on it with a small nod
      breath.bump(t - 0.55 * beat, 0.6 * beat, expr);
      nod.bump(t + 0.1, 0.3, 0.8 * expr);
    } else if (n.note.accent) nod.bump(t + 0.05, 0.2, 0.45 * expr);
    else if (n.note.beatInMeasure < 1e-6) nod.bump(t + 0.06, 0.4, 0.3 * n.note.dynamic * expr);
  });
  gaze.bump(tA + 1.0, 1.0, 1);
  if (firstStart > 3) gaze.bump(firstStart - 1.7, 1.0, 1);
  gaze.bump(lastEnd - 0.1, 1.4, 1);
  const bodySigma = 0.1 + 0.14 * sm;
  [lean, sway, twist, breath, nod, gaze].forEach((t) => t.smooth(bodySigma));
  // quiet breathing never stops: about 14 breaths a minute, the rate drifting a little.
  // It is the one thing a player cannot hold still, and the springs in the solver carry
  // it out into the shoulders, arms and head.
  breath.map((v, t) => v + expr * 0.3 * Math.sin(2 * Math.PI * 0.23 * t + 0.9 * Math.sin(0.13 * t + ph) + ph * 2));

  return new Controls(
    tA,
    tB,
    { bowPos, bowFollow, bowLevel, bowLift, bowContact, rest, lhBase, lhString, vibAmp, vibPhase, lean, sway, twist, breath, nod, gaze },
    fingers,
  );
}
