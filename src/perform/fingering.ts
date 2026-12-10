import type { ScoreNote } from '../score/types';
import type { InstrumentSpec } from './instruments';

/**
 * A left-hand decision for one note, in the terms a string player uses:
 * which string, which finger, and where the hand frame sits on the neck.
 */
export interface Fingering {
  /** String index, 0 = lowest. */
  string: number;
  /** 0 = open string, 1..4 = index..little finger. */
  finger: number;
  /** Semitones above the open string. */
  stop: number;
  /** Hand frame: where the 1st finger sits, in semitones above the open string. */
  base: number;
  /** Stretched hand shape (violin 4th-finger extension, cello extended position). */
  extended: boolean;
}

interface Ctx {
  slurred: boolean;
  prevDur: number;
  gap: number;
}

function candidates(note: ScoreNote, spec: InstrumentSpec): Fingering[] {
  const out: Fingering[] = [];
  const top = spec.strings.length - 1;
  // fold pitches that are off the instrument back into range so we always have an answer
  let midi = note.midi;
  while (midi < spec.strings[0].openMidi) midi += 12;
  while (midi > spec.strings[top].openMidi + spec.maxBase + 5) midi -= 12;

  spec.strings.forEach((str, s) => {
    const stop = midi - str.openMidi;
    if (stop < 0) return;
    if (stop === 0) {
      // the open string leaves the hand free to be anywhere
      for (let base = 1; base <= spec.maxBase; base++) out.push({ string: s, finger: 0, stop, base, extended: false });
      return;
    }
    for (let f = 0; f < 4; f++) {
      for (const off of spec.fingerOffsets[f]) {
        const base = stop - off;
        if (base >= 1 && base <= spec.maxBase) out.push({ string: s, finger: f + 1, stop, base, extended: false });
      }
      for (const off of spec.extendedOffsets[f]) {
        const base = stop - off;
        if (base >= 1 && base <= spec.maxBase) out.push({ string: s, finger: f + 1, stop, base, extended: true });
      }
    }
  });
  return out;
}

/** How comfortable is this choice on its own? */
function noteCost(c: Fingering, note: ScoreNote, spec: InstrumentSpec): number {
  const strings = spec.strings.length;
  if (c.finger === 0) {
    // open strings ring without vibrato: fine in passing, avoided on long expressive notes
    return note.dur > 0.45 ? spec.openStringCost * Math.min(1.6, note.dur / 0.8) : 0;
  }
  let cost = spec.positionCost[Math.min(c.base, spec.positionCost.length - 1)];
  if (c.finger === 4) cost += spec.fourthFingerCost * (note.dur > 0.6 ? 2 : 1);
  if (c.extended) cost += 1.1;
  // high positions sound veiled on the lower strings and are a long reach around the body
  if (c.base >= 5) cost += 0.3 * (strings - 1 - c.string);
  return cost;
}

/** How awkward is it to get from the previous choice to this one? */
function moveCost(p: Fingering, c: Fingering, ctx: Ctx, spec: InstrumentSpec): number {
  let cost = 0;
  const shift = Math.abs(c.base - p.base);
  if (shift > 0) {
    // a one-semitone change is just a re-shaping of the hand, anything more is a real shift
    let s = shift === 1 ? 0.7 : 2.3 + 0.5 * shift;
    if (p.finger === 0 || c.finger === 0 || ctx.gap > 0.15) s *= 0.3; // time to travel
    else {
      if (ctx.slurred) s *= 1.35; // audible slide inside a slur
      if (ctx.prevDur < 0.2) s *= 1.8; // no time to move
    }
    cost += s;
  }
  const cross = Math.abs(c.string - p.string);
  if (cross > 0) {
    // a neighbouring string is easy; skipping strings is only comfortable on a bow change
    const table = ctx.slurred ? [0, spec.kind === 'cello' ? 1.15 : 1.4, 5, 9] : [0, 0.9, 1.9, 3.4];
    cost += table[cross] * (ctx.prevDur < 0.2 ? 1.3 : 1);
  }
  if (p.finger > 0 && c.finger === p.finger && (c.stop !== p.stop || c.string !== p.string)) {
    if (c.string === p.string) cost += shift >= 2 ? 0.3 : 1.6; // sliding one finger a semitone/tone
    // a fifth lies under one finger laid across two strings; any other hop is awkward
    else cost += c.stop === p.stop && cross === 1 ? (spec.kind === 'cello' ? 0.5 : 0.9) : 2.6;
  }
  if (p.finger > 0 && c.finger > 0 && p.extended !== c.extended) cost += 0.4;
  if (spec.kind === 'cello' && c.finger === 3 && p.finger === 4 && c.string === p.string) cost += 0.1;
  return cost;
}

/**
 * Choose a string / position / finger for every note with a Viterbi search over the
 * choices a player would actually consider. Costs encode ordinary habits: stay in a
 * position, shift on open strings or in rests, keep slurs on one string, prefer the
 * comfortable positions, avoid long open strings and weak fingers on long notes.
 */
export function planFingering(notes: ScoreNote[], spec: InstrumentSpec): Fingering[] {
  if (!notes.length) return [];
  const cands = notes.map((n) => candidates(n, spec));
  const cost: number[][] = [];
  const back: number[][] = [];

  cands.forEach((cs, i) => {
    cost.push(new Array(cs.length).fill(Infinity));
    back.push(new Array(cs.length).fill(-1));
    const note = notes[i];
    for (let k = 0; k < cs.length; k++) {
      const own = noteCost(cs[k], note, spec);
      if (i === 0) {
        cost[i][k] = own + 0.2 * Math.abs(cs[k].base - 2);
        continue;
      }
      const prev = notes[i - 1];
      const ctx: Ctx = { slurred: prev.slurToNext, prevDur: prev.dur, gap: note.restBefore };
      let best = Infinity;
      let arg = -1;
      const ps = cands[i - 1];
      for (let j = 0; j < ps.length; j++) {
        const v = cost[i - 1][j] + moveCost(ps[j], cs[k], ctx, spec);
        if (v < best) {
          best = v;
          arg = j;
        }
      }
      cost[i][k] = best + own;
      back[i][k] = arg;
    }
  });

  const result: Fingering[] = new Array(notes.length);
  let k = 0;
  const last = cost[notes.length - 1];
  for (let j = 1; j < last.length; j++) if (last[j] < last[k]) k = j;
  for (let i = notes.length - 1; i >= 0; i--) {
    result[i] = cands[i][k];
    k = back[i][k];
  }
  return result;
}
