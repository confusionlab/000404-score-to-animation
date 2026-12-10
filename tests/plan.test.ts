// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bakeControls, DEFAULT_PARAMS, emptySample } from '../src/motion/bake';
import { buildPlan, describeBow, describeLeftHand } from '../src/perform/plan';
import { parseMusicXML } from '../src/score/musicxml';
import { midiName } from '../src/score/types';

const load = (f: string) => parseMusicXML(readFileSync(`public/scores/${f}`, 'utf8'));

describe('canon duet', () => {
  const score = load('canon-in-d-duet.musicxml');
  const plan = buildPlan(score, { bowAmount: 1 });

  it('parses both parts', () => {
    expect(score.parts.map((p) => p.instrument)).toEqual(['violin', 'cello']);
    expect(score.measureStarts.length).toBe(16);
    expect(score.duration).toBeGreaterThan(60);
  });

  it('every note is playable where the plan says', () => {
    for (const pp of plan.parts) {
      for (const n of pp.notes) {
        expect(pp.spec.strings[n.string].openMidi + n.stop).toBe(n.note.midi);
        if (n.finger === 0) expect(n.stop).toBe(0);
        else expect(n.stop).toBeGreaterThan(0);
      }
    }
  });

  it('bow stays on the hair and alternates inside a phrase', () => {
    for (const pp of plan.parts) {
      pp.strokes.forEach((s, i) => {
        expect(s.from).toBeGreaterThanOrEqual(0);
        expect(s.to).toBeLessThanOrEqual(1);
        expect(Math.sign(s.to - s.from)).toBe(s.dir);
        if (i > 0 && !s.retake) expect(s.dir).toBe(-pp.strokes[i - 1].dir);
      });
    }
  });

  it('bakes finite control curves', () => {
    for (const pp of plan.parts) {
      const c = bakeControls(pp, score, { ...DEFAULT_PARAMS, sampleRate: 60 });
      const s = emptySample();
      for (let t = c.t0; t < c.t1; t += 0.05) {
        c.sample(t, s);
        for (const v of [s.bowPos, s.bowLevel, s.bowLift, s.lhBase, s.lhString, s.vib, s.lean, ...s.fStop, ...s.fPress]) {
          expect(Number.isFinite(v)).toBe(true);
        }
        expect(s.bowPos).toBeGreaterThan(-0.01);
        expect(s.bowPos).toBeLessThan(1.01);
      }
    }
  });

  it('prints the plan', () => {
    if (!process.env.PRINT) return;
    for (const pp of plan.parts) {
      console.log(`\n== ${pp.part.name}`);
      let last = -1;
      for (const n of pp.notes) {
        const s = pp.strokes[n.stroke];
        const bow = n.stroke !== last ? `${describeBow(s)} ${s.from.toFixed(2)}→${s.to.toFixed(2)}${s.retake ? ' (retake)' : ''}` : '  〃';
        last = n.stroke;
        console.log(`m${String(n.note.measure).padStart(2)} ${midiName(n.note.midi).padEnd(4)} ${describeLeftHand(n, pp.spec).padEnd(44)} ${bow}`);
      }
    }
  });
});

describe('scale study', () => {
  it('shifts up the E string for the third octave', () => {
    const score = load('scale-study-g-major.musicxml');
    const plan = buildPlan(score, { bowAmount: 1 });
    const violin = plan.parts[0];
    const top = violin.notes.reduce((a, b) => (b.note.midi > a.note.midi ? b : a));
    expect(violin.spec.strings[top.string].name).toBe('E');
    expect(top.base).toBeGreaterThan(4);
    expect(violin.notes.some((n) => n.shift)).toBe(true);
  });
});
