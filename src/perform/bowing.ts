import type { ScoreNote } from '../score/types';

export type BowStyle = 'legato' | 'sustained' | 'détaché' | 'staccato' | 'spiccato' | 'portato';

/** One bow stroke: everything played in a single direction of the bow. */
export interface BowStroke {
  index: number;
  /** +1 down-bow (frog → tip), −1 up-bow (tip → frog). */
  dir: 1 | -1;
  /** First and last note index covered by this stroke. */
  first: number;
  last: number;
  t0: number;
  t1: number;
  /** Contact point along the hair, 0 = frog, 1 = tip. */
  from: number;
  to: number;
  style: BowStyle;
  /** The bow was lifted and re-placed before this stroke. */
  retake: boolean;
  /** Sounding point: 0 = over the fingerboard, 1 = next to the bridge. */
  contact: number;
  dynamic: number;
  /** Bow travel per note (the bow stops between the notes of a portato stroke). */
  segments: { note: number; t0: number; t1: number; from: number; to: number }[];
}

const FROG = 0.05;
const TIP = 0.95;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

interface Draft {
  first: number;
  last: number;
  style: BowStyle;
  t0: number;
  t1: number;
  sounding: number;
  dynamic: number;
  gapBefore: number;
  want: number;
}

/** How much bow would a player like to spend on this stroke (fraction of the hair)? */
function wantedBow(d: Draft, amount: number): number {
  let w = 0.5 * Math.pow(d.sounding, 0.7) * (0.55 + 0.9 * d.dynamic) * amount;
  if (d.style === 'spiccato') w *= 0.45;
  else if (d.style === 'staccato') w *= 0.8;
  return clamp(w, 0.03, TIP - FROG);
}

/**
 * Plan bow direction and bow distribution the way a player marks a part:
 * slurs share a bow, phrases start down-bow on strong beats and up-bow on pickups,
 * otherwise the bow alternates; each stroke gets as much bow as its length and
 * dynamic deserve, corrected so the bow never runs out before the next stroke.
 */
export function planBowing(notes: ScoreNote[], beatsPerMeasure: number, bowAmount = 1): BowStroke[] {
  const drafts: Draft[] = [];
  for (let i = 0; i < notes.length; ) {
    let j = i;
    while (j + 1 < notes.length && notes[j].slurToNext) j++;
    const group = notes.slice(i, j + 1);
    const allStacc = group.every((n) => n.staccato);
    let style: BowStyle;
    if (group.length > 1) style = allStacc ? 'portato' : 'legato';
    else if (group[0].staccato) style = group[0].dur < 0.34 ? 'spiccato' : 'staccato';
    else style = group[0].tenuto || group[0].dur > 0.9 ? 'sustained' : 'détaché';
    const frac = style === 'spiccato' ? 0.42 : style === 'staccato' ? 0.55 : style === 'portato' ? 0.7 : 1;
    const lastNote = group[group.length - 1];
    const d: Draft = {
      first: i,
      last: j,
      style,
      t0: group[0].start,
      t1: lastNote.start + lastNote.dur * frac,
      sounding: group.reduce((s, n) => s + n.dur * frac, 0),
      dynamic: group.reduce((s, n) => s + n.dynamic * n.dur, 0) / group.reduce((s, n) => s + n.dur, 0),
      gapBefore: group[0].restBefore,
      want: 0,
    };
    d.want = wantedBow(d, bowAmount);
    drafts.push(d);
    i = j + 1;
  }

  const strokes: BowStroke[] = [];
  let x = 0.3;
  let dir: 1 | -1 = -1;
  drafts.forEach((d, k) => {
    const firstNote = notes[d.first];
    const fresh = k === 0 || d.gapBefore > 0.3;
    const next = drafts[k + 1];
    const nextJoined = next && next.gapBefore <= 0.3;

    if (fresh) {
      // a new entry: down-bow on a beat, up-bow for a short pickup into a barline
      const beats = notes[d.last].startBeat + notes[d.last].durBeats - firstNote.startBeat;
      const pickup = firstNote.beatInMeasure + beats >= beatsPerMeasure - 1e-6 && beats <= 1 && firstNote.beatInMeasure > 0 && !!next;
      dir = pickup ? -1 : 1;
      // re-place the bow where this stroke wants to live
      const centre = d.style === 'spiccato' ? 0.33 : 0.45;
      if (d.want > 0.6) x = dir === 1 ? FROG : TIP;
      else x = dir === 1 ? Math.max(FROG, centre - d.want / 2) : Math.min(TIP, centre + d.want / 2);
    } else {
      dir = dir === 1 ? -1 : 1;
    }

    let len = d.want;
    if (dir === 1) {
      const room = TIP - x;
      // leave (or make) enough bow for the coming up-bow
      if (nextJoined) len = Math.max(len, Math.min(next.want + FROG - x, len * 1.7));
      len = Math.min(len, room);
    } else {
      const room = x - FROG;
      if (nextJoined) len = Math.max(len, Math.min(next.want - TIP + x, len * 1.7));
      len = Math.min(len, room);
    }
    // short notes that have drifted toward one end creep back to the middle
    if (d.want < 0.3 && !fresh) {
      const mid = 0.45;
      const drift = x + (dir * len) / 2 - mid;
      len = clamp(len - dir * drift * 0.35, len * 0.6, len * 1.4);
      len = Math.min(len, dir === 1 ? TIP - x : x - FROG);
    }
    len = Math.max(len, 0.01);
    const from = x;
    const to = clamp(x + dir * len, FROG * 0.6, 1 - FROG * 0.6);

    // split the travel between the notes of the stroke in proportion to their length
    const frac = d.style === 'spiccato' ? 0.42 : d.style === 'staccato' ? 0.55 : d.style === 'portato' ? 0.7 : 1;
    const segments: BowStroke['segments'] = [];
    let acc = 0;
    for (let i = d.first; i <= d.last; i++) {
      const n = notes[i];
      const share = (n.dur * frac) / d.sounding;
      segments.push({
        note: i,
        t0: n.start,
        t1: n.start + n.dur * frac,
        from: from + (to - from) * acc,
        to: from + (to - from) * (acc + share),
      });
      acc += share;
    }

    const speed = len / Math.max(0.05, d.sounding);
    strokes.push({
      index: k,
      dir,
      first: d.first,
      last: d.last,
      t0: d.t0,
      t1: d.t1,
      from,
      to,
      style: d.style,
      retake: fresh && k > 0,
      contact: clamp(0.2 + 0.75 * d.dynamic - 0.12 * Math.min(1, speed), 0, 1),
      dynamic: d.dynamic,
      segments,
    });
    x = to;
  });
  return strokes;
}

export function bowRegion(s: BowStroke): string {
  const span = Math.abs(s.to - s.from);
  if (span > 0.62) return 'whole bow';
  const mid = (s.from + s.to) / 2;
  if (span > 0.4) return mid < 0.47 ? 'lower two thirds' : mid > 0.53 ? 'upper two thirds' : 'middle of the bow';
  if (mid < 0.27) return 'at the frog';
  if (mid < 0.43) return 'lower half';
  if (mid < 0.57) return 'middle';
  if (mid < 0.73) return 'upper half';
  return 'at the tip';
}

export function contactName(c: number): string {
  if (c < 0.33) return 'over the fingerboard';
  if (c < 0.66) return 'normal lane';
  return 'near the bridge';
}
