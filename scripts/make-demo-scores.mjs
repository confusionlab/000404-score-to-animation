// Generates the demo MusicXML scores in public/scores from a compact text notation.
//
//   node scripts/make-demo-scores.mjs
//
// Token grammar (whitespace separated):
//   F#5:1        note, duration in quarter notes        r:2    rest
//   (F#5:1 E5:1) slur from "(" to ")"
//   suffix flags after the duration:  .  staccato   >  accent   -  tenuto   ^  fermata
//   !mf          dynamic mark          cresc / dim / endw      hairpins
//   @56          tempo (quarter = 56)  |  optional barline (checked against the meter)

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIV = 4; // divisions per quarter note
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../public/scores');

const TYPES = { 16: ['whole'], 12: ['half', 1], 8: ['half'], 6: ['quarter', 1], 4: ['quarter'], 3: ['eighth', 1], 2: ['eighth'], 1: ['16th'] };

function parseTokens(src, beatsPerMeasure) {
  const measures = [[]];
  let pos = 0; // in divisions within the measure
  const perMeasure = beatsPerMeasure * DIV;
  const push = (ev) => measures[measures.length - 1].push(ev);
  for (const tok of src.split(/\s+/).filter(Boolean)) {
    if (tok === '|') {
      if (pos !== 0) throw new Error(`barline in the middle of a measure (measure ${measures.length}, pos ${pos})`);
      continue;
    }
    if (tok[0] === '!') { push({ kind: 'dyn', mark: tok.slice(1) }); continue; }
    if (tok[0] === '@') { push({ kind: 'tempo', bpm: Number(tok.slice(1)) }); continue; }
    if (tok === 'cresc') { push({ kind: 'wedge', type: 'crescendo' }); continue; }
    if (tok === 'dim') { push({ kind: 'wedge', type: 'diminuendo' }); continue; }
    if (tok === 'endw') { push({ kind: 'wedge', type: 'stop' }); continue; }
    const m = /^(\()?([A-Gr])([#b]?)(\d?):(\d*\.?\d+)([.>\-^]*)(\))?$/.exec(tok);
    if (!m) throw new Error(`bad token "${tok}"`);
    const dur = Math.round(Number(m[5]) * DIV);
    if (!TYPES[dur]) throw new Error(`unsupported duration in "${tok}"`);
    if (pos + dur > perMeasure) throw new Error(`"${tok}" crosses a barline (measure ${measures.length})`);
    push({
      kind: 'note', rest: m[2] === 'r', step: m[2], alter: m[3] === '#' ? 1 : m[3] === 'b' ? -1 : 0,
      octave: Number(m[4]), dur, slurStart: !!m[1], slurStop: !!m[7], flags: m[6] || '',
    });
    pos += dur;
    if (pos === perMeasure) { measures.push([]); pos = 0; }
  }
  if (pos !== 0) throw new Error('last measure is incomplete');
  if (measures[measures.length - 1].length === 0) measures.pop();
  return measures;
}

function noteXml(ev) {
  const [type, dot] = TYPES[ev.dur];
  let x = '      <note>\n';
  if (ev.rest) x += '        <rest/>\n';
  else {
    x += `        <pitch><step>${ev.step}</step>${ev.alter ? `<alter>${ev.alter}</alter>` : ''}<octave>${ev.octave}</octave></pitch>\n`;
  }
  x += `        <duration>${ev.dur}</duration>\n        <voice>1</voice>\n        <type>${type}</type>\n`;
  if (dot) x += '        <dot/>\n';
  const art = [];
  if (ev.flags.includes('.')) art.push('<staccato/>');
  if (ev.flags.includes('>')) art.push('<accent/>');
  if (ev.flags.includes('-')) art.push('<tenuto/>');
  const nots = [];
  if (ev.slurStop) nots.push('<slur type="stop" number="1"/>');
  if (ev.slurStart) nots.push('<slur type="start" number="1"/>');
  if (art.length) nots.push(`<articulations>${art.join('')}</articulations>`);
  if (ev.flags.includes('^')) nots.push('<fermata type="upright"/>');
  if (nots.length) x += `        <notations>${nots.join('')}</notations>\n`;
  return x + '      </note>\n';
}

function partXml(id, part, meta) {
  const measures = parseTokens(part.music, meta.beats);
  let x = `  <part id="${id}">\n`;
  measures.forEach((evs, i) => {
    x += `    <measure number="${i + 1}">\n`;
    if (i === 0) {
      const clef = part.clef === 'F' ? '<sign>F</sign><line>4</line>' : '<sign>G</sign><line>2</line>';
      x += `      <attributes><divisions>${DIV}</divisions><key><fifths>${meta.fifths}</fifths></key>` +
        `<time><beats>${meta.beats}</beats><beat-type>4</beat-type></time><clef>${clef}</clef></attributes>\n`;
    }
    for (const ev of evs) {
      if (ev.kind === 'note') x += noteXml(ev);
      else if (ev.kind === 'dyn') x += `      <direction placement="below"><direction-type><dynamics><${ev.mark}/></dynamics></direction-type></direction>\n`;
      else if (ev.kind === 'wedge') x += `      <direction placement="below"><direction-type><wedge type="${ev.type}"/></direction-type></direction>\n`;
      else if (ev.kind === 'tempo') x += `      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${ev.bpm}</per-minute></metronome></direction-type><sound tempo="${ev.bpm}"/></direction>\n`;
    }
    x += '    </measure>\n';
  });
  return { xml: x + '  </part>\n', measures: measures.length };
}

function scoreXml(meta, parts) {
  let x = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n' +
    '<score-partwise version="4.0">\n' +
    `  <work><work-title>${meta.title}</work-title></work>\n` +
    `  <identification><creator type="composer">${meta.composer}</creator></identification>\n  <part-list>\n`;
  parts.forEach((p, i) => { x += `    <score-part id="P${i + 1}"><part-name>${p.name}</part-name></score-part>\n`; });
  x += '  </part-list>\n';
  let count = -1;
  parts.forEach((p, i) => {
    const r = partXml(`P${i + 1}`, p, meta);
    if (count >= 0 && r.measures !== count) throw new Error(`${meta.title}: parts have different lengths (${count} vs ${r.measures})`);
    count = r.measures;
    x += r.xml;
  });
  return x + '</score-partwise>\n';
}

// ---------------------------------------------------------------------------------------------
// 1. Canon in D (Pachelbel, public domain) — a short duet arrangement written for this demo.
// ---------------------------------------------------------------------------------------------
const canon = {
  meta: { title: 'Canon in D — duet for violin and cello', composer: 'Johann Pachelbel (arr. for this demo)', beats: 4, fifths: 2 },
  parts: [
    {
      name: 'Violin', clef: 'G',
      music: `
        @56 r:4 | r:4 |
        !p F#5:1- E5:1- D5:1- C#5:1- | B4:1- A4:1- B4:1- C#5:1- |
        !mp (D5:1 C#5:1) (B4:1 A4:1) | (G4:1 F#4:1) cresc (G4:1 E4:1) endw |
        !mf (D4:.5 F#4:.5) (A4:.5 G4:.5) (F#4:.5 D4:.5) (F#4:.5 E4:.5) | (D4:.5 B3:.5) (D4:.5 A4:.5) (G4:.5 B4:.5) (A4:.5 G4:.5) |
        (F#4:.5 D4:.5) (E4:.5 C#5:.5) (D5:.5 F#5:.5) A5:.5 A4:.5 | cresc (B4:.5 G4:.5) (A4:.5 F#4:.5) D4:.5 D5:.5 D5:.75 endw C#5:.25 |
        !f A5:.5 (F#5:.25 G5:.25) A5:.5 (F#5:.25 G5:.25) (A5:.25 A4:.25 B4:.25 C#5:.25) (D5:.25 E5:.25 F#5:.25 G5:.25) |
        F#5:.5 (D5:.25 E5:.25) F#5:.5 (F#4:.25 G4:.25) (A4:.25 B4:.25 A4:.25 G4:.25) (A4:.25 F#4:.25 G4:.25 A4:.25) |
        G4:.5 (B4:.25 A4:.25) G4:.5 (F#4:.25 E4:.25) (F#4:.25 E4:.25 D4:.25 E4:.25) (F#4:.25 G4:.25 A4:.25 B4:.25) |
        G4:.5 (B4:.25 A4:.25) B4:.5 (C#5:.25 D5:.25) cresc (A4:.25 B4:.25 C#5:.25 D5:.25) (E5:.25 F#5:.25 G5:.25 A5:.25) endw |
        !ff @50 F#5:1- dim E5:1- D5:1- @44 C#5:1- endw | !p @38 D5:4^
      `,
    },
    {
      name: 'Violoncello', clef: 'F',
      music: `
        !p D3:1- A2:1- B2:1- F#2:1- | G2:1- D2:1- G2:1- A2:1- |
        D3:1- A2:1- B2:1- F#2:1- | G2:1- D2:1- G2:1- A2:1- |
        !mp (D3:1 A2:1) (B2:1 F#2:1) | (G2:1 D2:1) cresc (G2:1 A2:1) endw |
        !mf (D3:.5 A3:.5) (A2:.5 E3:.5) (B2:.5 F#3:.5) (F#2:.5 C#3:.5) | (G2:.5 D3:.5) (D3:.5 A3:.5) (G2:.5 B2:.5) (A2:.5 E3:.5) |
        (F#4:1 E4:1) (D4:1 C#4:1) | cresc (B3:1 A3:1) (B3:1 C#4:1) endw |
        !f D3:.5. D3:.5. A2:.5. A2:.5. B2:.5. B2:.5. F#2:.5. F#2:.5. | G2:.5. G2:.5. D2:.5. D2:.5. G2:.5. G2:.5. A2:.5. A2:.5. |
        (D3:.5 A3:.5) (A2:.5 E3:.5) (B2:.5 F#3:.5) (F#2:.5 C#3:.5) | (G2:.5 D3:.5) (D3:.5 A3:.5) cresc (G2:.5 B2:.5) (A2:.5 E3:.5) endw |
        !ff D3:1- dim A2:1- G2:1- A2:1- endw | !p D2:4^
      `,
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 2. Scale study — G major, to show shifting, string crossings and bow distribution.
// ---------------------------------------------------------------------------------------------
const SCALE = ['G', 'A', 'B', 'C', 'D', 'E', 'F#'];
function scaleRun(startOctave, steps) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const name = SCALE[i % 7];
    // octave numbers change at C
    const octave = startOctave + Math.floor((i + 4) / 7) ;
    out.push(`${name}${octave}`);
  }
  return out;
}
function slurred(names, dur, group) {
  return names.map((n, i) => {
    const open = i % group === 0 && i + 1 < names.length ? '(' : '';
    const close = (i % group === group - 1 || i === names.length - 1) && !(i % group === 0) ? ')' : '';
    return `${open}${n}:${dur}${close}`;
  }).join(' ');
}
const vUp = scaleRun(3, 21); // G3..G6
const vAll = [...vUp, ...vUp.slice(0, -1).reverse()]; // 43 notes
const cUp = scaleRun(2, 14); // G2..G4
const cAll = [...cUp, ...cUp.slice(0, -1).reverse()]; // 29 notes
const scale = {
  meta: { title: 'Scale study in G major', composer: 'Demo exercise', beats: 4, fifths: 1 },
  parts: [
    { name: 'Violin', clef: 'G', music: `@72 !mf ${slurred(vAll.slice(0, 42), '.5', 4)} !p G3:3-` },
    {
      name: 'Violoncello', clef: 'F',
      music: `!mf ${slurred(cAll.slice(0, 28), '.5', 2)} G2:2- ` +
        `(G2:.5 B2:.5) (D3:.5 G3:.5) (B3:.5 D4:.5) (G4:.5 D4:.5) (B3:.5 G3:.5) (D3:.5 B2:.5) !p G2:2-`,
    },
  ],
};

mkdirSync(OUT, { recursive: true });
for (const [file, s] of [['canon-in-d-duet.musicxml', canon], ['scale-study-g-major.musicxml', scale]]) {
  writeFileSync(resolve(OUT, file), scoreXml(s.meta, s.parts));
  console.log('wrote', file);
}
