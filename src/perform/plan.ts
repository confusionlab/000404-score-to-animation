import type { Score, ScoreNote, ScorePart } from '../score/types';
import { midiName } from '../score/types';
import { bowRegion, contactName, planBowing, type BowStroke } from './bowing';
import { planFingering, type Fingering } from './fingering';
import { specFor, type InstrumentSpec } from './instruments';

/** The musician's decisions for one note. */
export interface NotePlan extends Fingering {
  note: ScoreNote;
  /** Index into `PartPlan.strokes`. */
  stroke: number;
  /** A change of hand position made to reach this note. */
  shift: { from: string; to: string; semitones: number } | null;
  /** Vibrato depth 0..1 (0 on open strings and short notes). */
  vibrato: number;
}

export interface PartPlan {
  part: ScorePart;
  spec: InstrumentSpec;
  notes: NotePlan[];
  strokes: BowStroke[];
}

export interface PerformancePlan {
  score: Score;
  parts: PartPlan[];
}

const ORDINAL = ['open', '1st', '2nd', '3rd', '4th'];

export function buildPlan(score: Score, opts: { bowAmount: number }): PerformancePlan {
  const parts = score.parts.map((part): PartPlan => {
    const spec = specFor(part.instrument);
    const fingering = planFingering(part.notes, spec);
    const strokes = planBowing(part.notes, score.beatsPerMeasure, opts.bowAmount);
    const strokeOf = new Array<number>(part.notes.length).fill(0);
    strokes.forEach((s) => {
      for (let i = s.first; i <= s.last; i++) strokeOf[i] = s.index;
    });

    let lastStopped: Fingering | null = null;
    const notes = part.notes.map((note, i): NotePlan => {
      const f = fingering[i];
      let shift: NotePlan['shift'] = null;
      if (f.finger > 0) {
        if (lastStopped && Math.abs(lastStopped.base - f.base) >= 2) {
          shift = {
            from: spec.positionNames[lastStopped.base],
            to: spec.positionNames[f.base],
            semitones: f.base - lastStopped.base,
          };
        }
        lastStopped = f;
      }
      // vibrato belongs to notes long enough to sing; it deepens with length and loudness
      let vibrato = 0;
      if (f.finger > 0 && note.dur >= 0.4 && !note.staccato) {
        vibrato = Math.min(1, Math.max(0.3, (note.dur - 0.25) / 0.9)) * (0.6 + 0.55 * note.dynamic);
        if (f.finger === 4) vibrato *= 0.8;
      }
      return { ...f, note, stroke: strokeOf[i], shift, vibrato: Math.min(1, vibrato) };
    });
    return { part, spec, notes, strokes };
  });
  return { score, parts };
}

/** "A string · 3rd position · 2nd finger" */
export function describeLeftHand(p: NotePlan, spec: InstrumentSpec): string {
  const str = `${spec.strings[p.string].name} string`;
  if (p.finger === 0) return `${str} · open`;
  return `${str} · ${spec.positionNames[p.base]} position · ${ORDINAL[p.finger]} finger${p.extended ? ' (extended)' : ''}`;
}

export function describeBow(s: BowStroke): string {
  return `${s.dir === 1 ? 'down-bow' : 'up-bow'} · ${s.style} · ${bowRegion(s)}`;
}

/** A plain, human-readable version of the plan (what you would pencil into the part). */
export function planToJSON(plan: PerformancePlan) {
  return {
    title: plan.score.title,
    composer: plan.score.composer,
    parts: plan.parts.map((pp) => ({
      name: pp.part.name,
      instrument: pp.spec.kind,
      tuning: pp.spec.strings.map((s) => `${s.name} (${midiName(s.openMidi)})`),
      notes: pp.notes.map((n) => {
        const stroke = pp.strokes[n.stroke];
        return {
          measure: n.note.measure,
          beat: +(n.note.beatInMeasure + 1).toFixed(3),
          timeSeconds: +n.note.start.toFixed(3),
          durationSeconds: +n.note.dur.toFixed(3),
          pitch: midiName(n.note.midi),
          dynamic: +n.note.dynamic.toFixed(2),
          leftHand: {
            string: pp.spec.strings[n.string].name,
            stringNumber: pp.spec.strings[n.string].roman,
            finger: n.finger,
            position: n.finger === 0 ? null : pp.spec.positionNames[n.base],
            handFrame: { firstFingerSemitonesAboveOpen: n.base, shape: n.extended ? 'extended' : 'closed' },
            shift: n.shift,
            vibrato: +n.vibrato.toFixed(2),
          },
          bow: {
            stroke: n.stroke,
            direction: stroke.dir === 1 ? 'down' : 'up',
            startsStroke: stroke.first === n.note.index,
            style: stroke.style,
          },
        };
      }),
      bowStrokes: pp.strokes.map((s) => ({
        stroke: s.index,
        direction: s.dir === 1 ? 'down' : 'up',
        style: s.style,
        notes: [s.first, s.last],
        timeSeconds: [+s.t0.toFixed(3), +s.t1.toFixed(3)],
        bowFrom: +s.from.toFixed(3),
        bowTo: +s.to.toFixed(3),
        region: bowRegion(s),
        soundingPoint: contactName(s.contact),
        retakeBefore: s.retake,
      })),
    })),
  };
}
