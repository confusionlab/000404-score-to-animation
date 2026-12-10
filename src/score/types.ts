export type InstrumentKind = 'violin' | 'cello';

/** One sounding note of a (monophonic) string part. Rests are implicit: see `restBefore`. */
export interface ScoreNote {
  index: number;
  midi: number;
  /** Position and length in quarter-note beats. */
  startBeat: number;
  durBeats: number;
  /** Position and length in seconds (after the tempo map). */
  start: number;
  dur: number;
  /** 1-based measure number and 0-based beat inside it. */
  measure: number;
  beatInMeasure: number;
  /** True when a slur connects this note to the next one (same bow). */
  slurToNext: boolean;
  staccato: boolean;
  accent: boolean;
  tenuto: boolean;
  fermata: boolean;
  /** Loudness 0..1 resolved from dynamic marks and hairpins. */
  dynamic: number;
  /** Silence in seconds between the previous note's end and this note. */
  restBefore: number;
}

export interface ScorePart {
  id: string;
  name: string;
  instrument: InstrumentKind;
  notes: ScoreNote[];
}

export interface TempoMark {
  beat: number;
  bpm: number;
}

export interface Score {
  title: string;
  composer: string;
  parts: ScorePart[];
  tempo: TempoMark[];
  beatsPerMeasure: number;
  /** Start beat of every measure. */
  measureStarts: number[];
  durationBeats: number;
  /** Total duration in seconds. */
  duration: number;
  beatToTime(beat: number): number;
  timeToBeat(time: number): number;
}

export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];
export function midiName(midi: number): string {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}
