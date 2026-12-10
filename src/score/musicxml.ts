import type { InstrumentKind, Score, ScoreNote, ScorePart, TempoMark } from './types';

const DYNAMICS: Record<string, number> = {
  pppp: 0.08, ppp: 0.13, pp: 0.22, p: 0.34, mp: 0.46, mf: 0.58, f: 0.72, ff: 0.86, fff: 0.95, ffff: 1,
  sf: 0.82, sfz: 0.82, fz: 0.82, fp: 0.5, rf: 0.78, rfz: 0.78,
};
const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

interface DynEvent {
  beat: number;
  kind: 'mark' | 'wedgeStart' | 'wedgeStop';
  value?: number;
  dir?: 1 | -1;
}

const child = (el: Element, tag: string): Element | null => {
  for (const c of Array.from(el.children)) if (c.tagName === tag) return c;
  return null;
};
const num = (el: Element | null, fallback = 0): number => {
  if (!el || el.textContent == null) return fallback;
  const v = Number(el.textContent.trim());
  return Number.isFinite(v) ? v : fallback;
};

function guessInstrument(name: string, notes: { midi: number }[]): InstrumentKind {
  const n = name.toLowerCase();
  if (/cello|vc\b|violoncell/.test(n)) return 'cello';
  if (/violin|vln|fiddle|geige/.test(n)) return 'violin';
  if (!notes.length) return 'violin';
  const mean = notes.reduce((s, x) => s + x.midi, 0) / notes.length;
  return mean < 59 ? 'cello' : 'violin';
}

/** Turn dynamic marks and hairpins into a piecewise-linear loudness curve over beats. */
function dynamicCurve(events: DynEvent[]): (beat: number) => number {
  events.sort((a, b) => a.beat - b.beat);
  const pts: [number, number][] = [];
  let cur = DYNAMICS.mf;
  const firstMark = events.find((e) => e.kind === 'mark');
  if (firstMark) cur = firstMark.value!;
  pts.push([-1e9, cur]);
  let wedge: { beat: number; dir: 1 | -1; from: number } | null = null;
  events.forEach((e, i) => {
    if (e.kind === 'mark') {
      if (!wedge) pts.push([e.beat - 1e-6, cur]);
      cur = e.value!;
      pts.push([e.beat, cur]);
      wedge = null;
    } else if (e.kind === 'wedgeStart') {
      wedge = { beat: e.beat, dir: e.dir!, from: cur };
      pts.push([e.beat, cur]);
    } else if (wedge) {
      const next = events.slice(i + 1).find((x) => x.kind === 'mark' && x.beat <= e.beat + 1.01);
      const target = next ? next.value! : Math.min(1, Math.max(0.1, wedge.from + 0.16 * wedge.dir));
      pts.push([e.beat, target]);
      cur = target;
      wedge = null;
    }
  });
  pts.push([1e9, cur]);
  return (beat: number) => {
    for (let i = pts.length - 2; i >= 0; i--) {
      if (beat >= pts[i][0]) {
        const [b0, v0] = pts[i];
        const [b1, v1] = pts[i + 1];
        const u = b1 - b0 < 1e-9 ? 1 : (beat - b0) / (b1 - b0);
        return v0 + (v1 - v0) * Math.min(1, Math.max(0, u));
      }
    }
    return pts[0][1];
  };
}

function makeTempoMap(marks: TempoMark[]) {
  const tempo = marks.slice().sort((a, b) => a.beat - b.beat);
  if (!tempo.length || tempo[0].beat > 1e-6) tempo.unshift({ beat: 0, bpm: tempo[0]?.bpm ?? 90 });
  const times: number[] = [0];
  for (let i = 1; i < tempo.length; i++) {
    times.push(times[i - 1] + ((tempo[i].beat - tempo[i - 1].beat) * 60) / tempo[i - 1].bpm);
  }
  const beatToTime = (beat: number) => {
    let i = tempo.length - 1;
    while (i > 0 && beat < tempo[i].beat) i--;
    return times[i] + ((beat - tempo[i].beat) * 60) / tempo[i].bpm;
  };
  const timeToBeat = (time: number) => {
    let i = tempo.length - 1;
    while (i > 0 && time < times[i]) i--;
    return tempo[i].beat + ((time - times[i]) * tempo[i].bpm) / 60;
  };
  return { tempo, beatToTime, timeToBeat };
}

/** Parse a partwise MusicXML document into monophonic string parts. */
export function parseMusicXML(xml: string): Score {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('This file is not valid XML.');
  const root = doc.documentElement;
  if (root.tagName !== 'score-partwise') {
    throw new Error('Only uncompressed partwise MusicXML (.musicxml / .xml) is supported.');
  }

  const title =
    doc.querySelector('work > work-title')?.textContent?.trim() ||
    doc.querySelector('movement-title')?.textContent?.trim() ||
    'Untitled';
  const composer = doc.querySelector('identification > creator[type="composer"]')?.textContent?.trim() || '';

  const names = new Map<string, string>();
  doc.querySelectorAll('part-list > score-part').forEach((sp) => {
    names.set(sp.getAttribute('id') || '', child(sp, 'part-name')?.textContent?.trim() || '');
  });

  const tempoMarks: TempoMark[] = [];
  const measureStarts: number[] = [];
  let beatsPerMeasure = 4;
  let durationBeats = 0;

  type Raw = Omit<ScoreNote, 'index' | 'start' | 'dur' | 'dynamic' | 'restBefore' | 'measure' | 'beatInMeasure'> & {
    tieStart: boolean;
    measure: number;
    beatInMeasure: number;
  };
  const rawParts: { id: string; name: string; notes: Raw[]; dyn: DynEvent[] }[] = [];

  Array.from(root.children)
    .filter((el) => el.tagName === 'part')
    .forEach((partEl, partIndex) => {
      const id = partEl.getAttribute('id') || `P${partIndex + 1}`;
      const notes: Raw[] = [];
      const dyn: DynEvent[] = [];
      let divisions = 1;
      let cursor = 0;
      let openSlurs = 0;
      let voice: string | null = null;
      let partBeats = 4;

      Array.from(partEl.children)
        .filter((el) => el.tagName === 'measure')
        .forEach((measureEl, mi) => {
          const mStart = cursor;
          let pos = mStart;
          let maxPos = mStart;
          if (partIndex === 0) measureStarts.push(mStart);

          const direction = (el: Element) => {
            el.querySelectorAll('dynamics > *').forEach((d) => {
              const v = DYNAMICS[d.tagName];
              if (v !== undefined) dyn.push({ beat: pos, kind: 'mark', value: v });
            });
            el.querySelectorAll('wedge').forEach((w) => {
              const type = w.getAttribute('type');
              if (type === 'crescendo') dyn.push({ beat: pos, kind: 'wedgeStart', dir: 1 });
              else if (type === 'diminuendo') dyn.push({ beat: pos, kind: 'wedgeStart', dir: -1 });
              else if (type === 'stop') dyn.push({ beat: pos, kind: 'wedgeStop' });
            });
            const sound = el.tagName === 'sound' ? el : el.querySelector('sound[tempo]');
            const bpm = Number(sound?.getAttribute('tempo'));
            if (bpm > 0) tempoMarks.push({ beat: pos, bpm });
          };

          for (const el of Array.from(measureEl.children)) {
            switch (el.tagName) {
              case 'attributes': {
                const d = child(el, 'divisions');
                if (d) divisions = num(d, 1) || 1;
                const time = child(el, 'time');
                if (time) {
                  partBeats = (num(child(time, 'beats'), 4) * 4) / (num(child(time, 'beat-type'), 4) || 4);
                  if (partIndex === 0 && mi === 0) beatsPerMeasure = partBeats;
                }
                break;
              }
              case 'direction':
              case 'sound':
                direction(el);
                break;
              case 'backup':
                pos -= num(child(el, 'duration')) / divisions;
                break;
              case 'forward':
                pos += num(child(el, 'duration')) / divisions;
                break;
              case 'note': {
                if (child(el, 'grace')) break;
                const dur = num(child(el, 'duration')) / divisions;
                if (child(el, 'chord')) break; // monophonic reading: keep the first note of a chord
                const v = child(el, 'voice')?.textContent?.trim() ?? '1';
                const isRest = !!child(el, 'rest');
                if (voice === null && !isRest) voice = v;
                const pitch = child(el, 'pitch');
                if (!isRest && pitch && (voice === null || v === voice)) {
                  const step = child(pitch, 'step')?.textContent?.trim() ?? 'C';
                  const midi = (num(child(pitch, 'octave'), 4) + 1) * 12 + STEPS[step] + num(child(pitch, 'alter'));
                  const ties = Array.from(el.children).filter((c) => c.tagName === 'tie').map((c) => c.getAttribute('type'));
                  const notations = child(el, 'notations');
                  let starts = 0;
                  let stops = 0;
                  notations?.querySelectorAll('slur').forEach((s) => {
                    if (s.getAttribute('type') === 'start') starts++;
                    else if (s.getAttribute('type') === 'stop') stops++;
                  });
                  openSlurs = Math.max(0, openSlurs + starts - stops);
                  const art = notations?.querySelector('articulations');
                  const last = notes[notes.length - 1];
                  if (ties.includes('stop') && last && last.tieStart && last.midi === midi) {
                    last.durBeats = pos + dur - last.startBeat;
                    last.tieStart = ties.includes('start');
                    last.slurToNext = openSlurs > 0;
                  } else {
                    notes.push({
                      midi,
                      startBeat: pos,
                      durBeats: dur,
                      measure: mi + 1,
                      beatInMeasure: pos - mStart,
                      slurToNext: openSlurs > 0,
                      staccato: !!art?.querySelector('staccato, staccatissimo, spiccato'),
                      accent: !!art?.querySelector('accent, strong-accent'),
                      tenuto: !!art?.querySelector('tenuto'),
                      fermata: !!notations?.querySelector('fermata'),
                      tieStart: ties.includes('start'),
                    });
                  }
                }
                pos += dur;
                break;
              }
            }
            maxPos = Math.max(maxPos, pos);
          }
          // an empty or under-filled measure still lasts a full bar
          cursor = maxPos > mStart + 1e-6 ? maxPos : mStart + partBeats;
        });
      durationBeats = Math.max(durationBeats, cursor);
      rawParts.push({ id, name: names.get(id) || id, notes, dyn });
    });

  const { tempo, beatToTime, timeToBeat } = makeTempoMap(tempoMarks);

  const parts: ScorePart[] = rawParts
    .filter((p) => p.notes.length > 0)
    .map((p) => {
      const loud = dynamicCurve(p.dyn);
      const notes: ScoreNote[] = p.notes.map((r, index) => {
        const start = beatToTime(r.startBeat);
        // a fermata is held a little longer than written
        const end = beatToTime(r.startBeat + r.durBeats);
        return {
          index,
          midi: r.midi,
          startBeat: r.startBeat,
          durBeats: r.durBeats,
          start,
          dur: end - start,
          measure: r.measure,
          beatInMeasure: r.beatInMeasure,
          slurToNext: r.slurToNext,
          staccato: r.staccato,
          accent: r.accent,
          tenuto: r.tenuto,
          fermata: r.fermata,
          dynamic: loud(r.startBeat),
          restBefore: 0,
        };
      });
      notes.forEach((n, i) => {
        const prevEnd = i === 0 ? 0 : notes[i - 1].start + notes[i - 1].dur;
        n.restBefore = Math.max(0, n.start - prevEnd);
        if (i + 1 < notes.length && notes[i + 1].start - (n.start + n.dur) > 0.02) n.slurToNext = false;
        if (i + 1 === notes.length) n.slurToNext = false;
      });
      return { id: p.id, name: p.name, instrument: guessInstrument(p.name, notes), notes };
    });

  if (!parts.length) throw new Error('No playable notes found in this score.');

  return {
    title,
    composer,
    parts,
    tempo,
    beatsPerMeasure,
    measureStarts,
    durationBeats,
    duration: beatToTime(durationBeats),
    beatToTime,
    timeToBeat,
  };
}
