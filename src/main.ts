import savedSettings from '../settings.json';
import * as THREE from 'three';
import { StringSynth } from './audio/synth';
import { download, exportGLB } from './export';
import { bakeControls, DEFAULT_PARAMS, POST_ROLL, PRE_ROLL, type AnimParams } from './motion/bake';
import { specFor } from './perform/instruments';
import { bowRegion } from './perform/bowing';
import { buildPlan, describeLeftHand, planToJSON, type PartPlan, type PerformancePlan } from './perform/plan';
import { Avatar } from './rig/avatar';
import { Performer } from './rig/performer';
import { Stage, type View } from './scene/stage';
import { parseMusicXML } from './score/musicxml';
import { midiName, type Score } from './score/types';
import { Timeline } from './ui/timeline';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const DEMOS = [
  { file: 'canon-in-d-duet.musicxml', label: 'Canon in D — duet' },
  { file: 'scale-study-g-major.musicxml', label: 'Scale study in G major' },
];

const QUALITY = {
  Draft: { sampleRate: 30, pixelRatio: 1, shadows: false },
  Standard: { sampleRate: 60, pixelRatio: 1.5, shadows: true },
  High: { sampleRate: 120, pixelRatio: 2, shadows: true },
};
type QualityName = keyof typeof QUALITY;

const SLIDERS: { key: keyof AnimParams; label: string; min: number; max: number; hint: string }[] = [
  { key: 'smoothness', label: 'Smoothness', min: 0, max: 1, hint: 'How rounded every change of direction is' },
  { key: 'anticipation', label: 'Anticipation', min: 0, max: 1, hint: 'How early fingers and bow prepare the next note' },
  { key: 'expressiveness', label: 'Body movement', min: 0, max: 1.5, hint: 'Breathing, sway, leaning into the phrase' },
  { key: 'vibrato', label: 'Vibrato', min: 0, max: 1.5, hint: 'Width of the left-hand vibrato' },
  { key: 'bowAmount', label: 'Bow length', min: 0.5, max: 1.5, hint: 'How much bow each stroke uses' },
  { key: 'fingerLift', label: 'Finger lift', min: 0, max: 1.5, hint: 'How high idle fingers rise off the string' },
  { key: 'inertia', label: 'Inertia', min: 0, max: 1.5, hint: 'Weight of body, arms and fingers: lag, follow-through and settle (0 = rigid)' },
];

// ------------------------------------------------------------------------------------ state

const stage = new Stage($<HTMLCanvasElement>('stage'));
const timeline = new Timeline($<HTMLCanvasElement>('timeline'));
const synth = new StringSynth();
const params: AnimParams = { ...DEFAULT_PARAMS };
let quality: QualityName = 'Standard';
let score: Score | null = null;
let plan: PerformancePlan | null = null;
let performers: { performer: Performer; part: PartPlan; helper: THREE.SkeletonHelper }[] = [];
let time = -PRE_ROLL;
let playing = false;
let speed = 1;
let wallStart = 0;
let timeStart = 0;
let audioClock = false;

const COLORS = { violin: 0xb9c4d6, cello: 0xd6c4b0 };
let realisticBodies = false;
let ghost = false;

/** Show either the realistic avatar or the mannequin the solver works on. */
function applyBody(performer: Performer) {
  const real = realisticBodies && !!performer.avatar;
  if (performer.avatar) {
    performer.avatar.root.visible = real;
    performer.avatar.setGhost(ghost);
  }
  performer.rig.mesh.visible = !real;
  const mat = performer.rig.mesh.material as THREE.MeshStandardMaterial;
  mat.transparent = ghost;
  mat.opacity = ghost ? 0.45 : 1;
}

/** Load the realistic body for a performer; the mannequin stands in until it arrives. */
function attachAvatar(performer: Performer) {
  Avatar.create(performer.spec.kind, performer.rig)
    .then((avatar) => {
      if (!performers.some((p) => p.performer === performer)) return; // cast changed meanwhile
      performer.avatar = avatar;
      performer.rig.group.add(avatar.root);
      applyBody(performer);
      performer.update(time);
    })
    .catch((e) => console.warn('Could not load the avatar, keeping the mannequin', e));
}

// ------------------------------------------------------------------------------------ building

function endTime() {
  return (score?.duration ?? 0) + POST_ROLL - 0.05;
}

function rebuildPerformers() {
  if (!plan) return;
  performers.forEach(({ performer, helper }) => {
    stage.scene.remove(performer.group, helper);
  });
  performers = [];
  const n = plan.parts.length;
  // players sit in a shallow arc, turned toward each other; high voices on the audience's left
  const order = plan.parts.map((p, i) => ({ p, i })).sort((a, b) => (a.p.spec.kind === b.p.spec.kind ? a.i - b.i : a.p.spec.kind === 'violin' ? -1 : 1));
  order.forEach(({ p }, slot) => {
    // solve with the avatar's own arm and hand measurements so its fingertips land on the strings
    const performer = new Performer(p.spec, COLORS[p.spec.kind], Avatar.proportions(p.spec.kind));
    const u = n === 1 ? 0 : slot / (n - 1) - 0.5;
    performer.group.position.set(u * 1.35 * Math.max(1, n - 1), 0, -Math.abs(u) * 0.1);
    performer.group.rotation.y = -u * 0.8;
    stage.scene.add(performer.group);
    const helper = new THREE.SkeletonHelper(performer.rig.bones.root);
    helper.visible = $<HTMLInputElement>('show-skeleton').checked;
    stage.scene.add(helper);
    performers.push({ performer, part: p, helper });
    applyBody(performer);
    attachAvatar(performer);
  });
  buildViews();
  applyPalm();
  applySimpleInstrument();
}

function rebake() {
  if (!score || !plan) return;
  const q = QUALITY[quality];
  performers.forEach(({ performer, part }) => {
    performer.fingerLift = params.fingerLift;
    performer.inertia = params.inertia;
    performer.setControls(bakeControls(part, score!, { ...params, sampleRate: q.sampleRate }));
  });
}

function replan() {
  if (!score) return;
  const fresh = buildPlan(score, { bowAmount: params.bowAmount });
  const sameCast = plan && plan.score === score && performers.length === fresh.parts.length;
  plan = fresh;
  if (sameCast) performers.forEach((p, i) => (p.part = fresh.parts.find((x) => x.part.id === p.part.part.id) ?? fresh.parts[i]));
  else rebuildPerformers();
  timeline.setPlan(plan);
  rebake();
  buildCards();
}

function loadScore(xml: string) {
  const err = $('error');
  try {
    const parsed = parseMusicXML(xml);
    pause();
    score = parsed;
    plan = null;
    time = -PRE_ROLL;
    $('title').textContent = parsed.title;
    $('composer').textContent = parsed.composer;
    err.hidden = true;
    replan();
  } catch (e) {
    err.textContent = e instanceof Error ? e.message : String(e);
    err.hidden = false;
  }
}

async function loadDemo(file: string) {
  const res = await fetch(`${import.meta.env.BASE_URL}scores/${file}`);
  loadScore(await res.text());
}

// ------------------------------------------------------------------------------------ transport

async function play() {
  if (!plan || playing) return;
  if (time >= endTime() - 0.1) time = -PRE_ROLL;
  playing = true;
  $('play').classList.add('playing');
  timeStart = time;
  wallStart = performance.now();
  audioClock = false;
  let ok = false;
  try {
    ok = await synth.play(plan, time, speed, params.vibrato);
  } catch (e) {
    console.warn('Audio unavailable, playing silently.', e);
    synth.stop();
  }
  if (!playing) {
    synth.stop();
    return;
  }
  audioClock = ok;
  if (!ok) {
    timeStart = time;
    wallStart = performance.now();
  }
}

function pause() {
  playing = false;
  audioClock = false;
  synth.stop();
  $('play').classList.remove('playing');
}

function seek(t: number) {
  const was = playing;
  pause();
  time = Math.min(endTime(), Math.max(-PRE_ROLL, t));
  if (was) void play();
}

// ------------------------------------------------------------------------------------ UI

function segmented<T extends string>(host: HTMLElement, names: T[], current: T | null, pick: (n: T) => void) {
  host.innerHTML = '';
  names.forEach((n) => {
    const b = document.createElement('button');
    b.textContent = n;
    if (n === current) b.classList.add('on');
    b.onclick = () => {
      host.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      pick(n);
    };
    host.appendChild(b);
  });
}

let viewRegistry: Record<string, View> = {};
function buildViews() {
  const views: Record<string, View> = {
    Ensemble: {
      offset: new THREE.Vector3(0, 0.4, 3.5 + performers.length * 0.45),
      target: (o) => o.set(0, 0.6, 0),
    },
  };
  const bone = (p: Performer, name: string, lift = 0) => (o: THREE.Vector3) => {
    p.rig.bones[name].getWorldPosition(o);
    o.y += lift;
    return o;
  };
  performers.forEach(({ performer: p, part }, i) => {
    const many = performers.filter((x) => x.part.spec.kind === part.spec.kind).length > 1;
    const name = many ? `${part.spec.label} ${i + 1}` : part.spec.label;
    const face = new THREE.Vector3(0, 0, 1).applyQuaternion(p.group.quaternion);
    const left = new THREE.Vector3(1, 0, 0).applyQuaternion(p.group.quaternion);
    const off = (f: number, l: number, up: number) => new THREE.Vector3().addScaledVector(face, f).addScaledVector(left, l).setY(up);
    views[name] = { offset: off(2.3, 0.5, 0.25), target: bone(p, 'spine_03', p.spec.kind === 'cello' ? 0.05 : 0.12) };
    views[`${name} · left hand`] =
      part.spec.kind === 'cello'
        ? { offset: off(0.62, 0.3, 0.12), target: bone(p, 'hand_l') }
        : { offset: off(0.3, 0.52, 0.22), target: bone(p, 'hand_l') };
    views[`${name} · bow`] =
      part.spec.kind === 'cello'
        ? { offset: off(1.0, -0.55, 0.3), target: bone(p, 'hand_r') }
        : { offset: off(0.95, -0.5, 0.25), target: bone(p, 'hand_r', 0.05) };
  });
  viewRegistry = views;
  const names = Object.keys(views);
  segmented($('views'), names, 'Ensemble', (n) => stage.setView(views[n]));
  stage.setView(views.Ensemble);
}

// ------------------------------------------------------------------------------------ palm test

const PALM_AXES = [
  { key: 'wrap', label: 'Wrap', hint: 'Rotate the palm around the neck (more/less of the hand under it)' },
  { key: 'tilt', label: 'Tilt', hint: 'Lean the palm toward the scroll or toward the body' },
  { key: 'roll', label: 'Roll', hint: 'Roll the palm about the knuckle line' },
] as const;
type PalmKind = 'violin' | 'cello';
type PalmAxis = (typeof PALM_AXES)[number]['key'];
const PALM_KINDS: { kind: PalmKind; label: string }[] = [
  { kind: 'violin', label: 'Violin' },
  { kind: 'cello', label: 'Cello' },
];
/** Palm sliders go well past what a hand can do, on purpose: they are for testing limits. */
const PALM_LIMIT = 60;
/** Let the hand slide (keeping its angle) so pressed fingers reach their notes. */
let palmSlide = true;
/**
 * How each instrument's left palm turns with the hand's position, in degrees: per axis, an
 * angle at each end of the neck (1st position → top) and of the strings (lowest → highest).
 */
type PalmDims = { neck: [number, number]; strings: [number, number] };
const zeroRange = (): Record<PalmAxis, PalmDims> => ({
  wrap: { neck: [0, 0], strings: [0, 0] },
  tilt: { neck: [0, 0], strings: [0, 0] },
  roll: { neck: [0, 0], strings: [0, 0] },
});
const palmDeg: Record<PalmKind, Record<PalmAxis, PalmDims>> = { violin: zeroRange(), cello: zeroRange() };
const clampDeg = (v: number) => Math.min(PALM_LIMIT, Math.max(-PALM_LIMIT, Math.round(v)));

// saved values become the starting point (everything above this line is declared by now)
loadSavedSettings();

// ------------------------------------------------------------------------------------ settings.json

/**
 * Tuned values live in `settings.json` at the project root. It is read here at startup and
 * written by the Save button through the dev server (see `vite.config.ts`).
 */
function loadSavedSettings() {
  const s = savedSettings as unknown as {
    quality?: string;
    animation?: Record<string, unknown>;
    palm?: Record<string, unknown>;
  };
  if (typeof s.palm?.slide === 'boolean') palmSlide = s.palm.slide;
  if (s.quality && s.quality in QUALITY) quality = s.quality as QualityName;
  for (const sl of SLIDERS) {
    const v = s.animation?.[sl.key];
    if (typeof v === 'number' && Number.isFinite(v)) params[sl.key] = Math.min(sl.max, Math.max(sl.min, v));
  }
  const pair = (v: unknown): [number, number] | null =>
    Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? [clampDeg(v[0]), clampDeg(v[1])] : null;
  for (const { kind } of PALM_KINDS) {
    for (const a of PALM_AXES) {
      const v = (s.palm?.[kind] as Record<string, unknown> | undefined)?.[a.key];
      const r = palmDeg[kind][a.key];
      if (typeof v === 'number' && Number.isFinite(v)) {
        // older files held one fixed angle: the same at both ends of the neck
        r.neck = [clampDeg(v), clampDeg(v)];
      } else if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        r.neck = pair(o.neck) ?? r.neck;
        r.strings = pair(o.strings) ?? r.strings;
      }
    }
  }
}

function currentSettings() {
  return {
    quality,
    animation: Object.fromEntries(SLIDERS.map((sl) => [sl.key, +params[sl.key].toFixed(2)])),
    palm: { slide: palmSlide, violin: structuredClone(palmDeg.violin), cello: structuredClone(palmDeg.cello) },
  };
}

function initSaveButton() {
  const btn = $<HTMLButtonElement>('save-settings');
  const status = $('save-status');
  if (!import.meta.env.DEV) {
    // a built site has no server that can write into the code base
    btn.disabled = true;
    btn.title = 'Saving needs the dev server (npm run dev)';
    return;
  }
  btn.onclick = async () => {
    btn.disabled = true;
    status.textContent = 'Saving…';
    status.className = 'save-status';
    try {
      const res = await fetch('/__settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(currentSettings()),
      });
      const out = await res.json();
      if (!res.ok || !out.ok) throw new Error(out.error || res.statusText);
      status.textContent = 'Saved to settings.json';
      status.className = 'save-status ok';
    } catch (e) {
      status.textContent = `Not saved: ${e instanceof Error ? e.message : e}`;
      status.className = 'save-status bad';
    } finally {
      btn.disabled = false;
    }
  };
}

function applyPalm() {
  const rad = Math.PI / 180;
  performers.forEach(({ performer }) => {
    const deg = palmDeg[performer.spec.kind];
    for (const a of PALM_AXES) {
      const r = performer.palmRange[a.key];
      r.neck = [deg[a.key].neck[0] * rad, deg[a.key].neck[1] * rad];
      r.strings = [deg[a.key].strings[0] * rad, deg[a.key].strings[1] * rad];
    }
    performer.palmAdapt = palmSlide;
  });
}

/** Re-reads every palm slider from `palmDeg` (after a reset or a fit). */
const palmRefresh: Record<PalmKind, () => void> = { violin: () => {}, cello: () => {} };

function buildPalmSliders() {
  const slide = $<HTMLInputElement>('palm-slide');
  slide.checked = palmSlide;
  slide.onchange = () => {
    palmSlide = slide.checked;
    applyPalm();
  };
  const host = $('palm-sliders');
  PALM_KINDS.forEach(({ kind, label }) => {
    const spec = specFor(kind);
    const strings = spec.strings;
    const dims = [
      { dim: 'neck' as const, label: 'Neck', ends: ['1st', spec.positionNames[spec.maxBase]], hint: 'from 1st position to the top position' },
      { dim: 'strings' as const, label: 'Strings', ends: [strings[0].name, strings[strings.length - 1].name], hint: `from the ${strings[0].name} string to the ${strings[strings.length - 1].name} string` },
    ];
    const group = document.createElement('div');
    group.className = 'palm-group';
    group.innerHTML =
      `<div class="palm-head"><span>${label}</span><span>` +
      `<button class="link fit" title="Find the ranges that keep the wrist relaxed and the fingers on their notes everywhere on the neck">fit natural</button> · ` +
      `<button class="link reset">reset</button></span></div><div class="palm-status"></div>`;
    const status = group.querySelector<HTMLElement>('.palm-status')!;
    const refreshers: (() => void)[] = [];
    PALM_AXES.forEach((a) => {
      const box = document.createElement('div');
      box.className = 'palm-axis';
      box.title = `${label}: ${a.hint.toLowerCase()}`;
      box.innerHTML = `<div class="palm-axis-head"><span>${a.label}</span><output class="now" id="palm-now-${kind}-${a.key}"></output></div>`;
      for (const d of dims) {
        const row = document.createElement('div');
        row.className = 'palm-range';
        row.title = `${label} ${a.label.toLowerCase()} ${d.hint}`;
        row.innerHTML =
          `<span class="dim">${d.label}</span>` +
          `<input type="range" min="${-PALM_LIMIT}" max="${PALM_LIMIT}" step="1" aria-label="${label} ${a.label} at ${d.ends[0]}">` +
          `<input type="range" min="${-PALM_LIMIT}" max="${PALM_LIMIT}" step="1" aria-label="${label} ${a.label} at ${d.ends[1]}">` +
          `<output></output>`;
        const [lo, hi] = Array.from(row.querySelectorAll('input'));
        const out = row.querySelector('output')!;
        const show = () => {
          const v = palmDeg[kind][a.key][d.dim];
          lo.value = String(v[0]);
          hi.value = String(v[1]);
          out.innerHTML = `<small>${d.ends[0]}</small> ${v[0]}° <small>${d.ends[1]}</small> ${v[1]}°`;
        };
        [lo, hi].forEach((input, end) => {
          input.oninput = () => {
            palmDeg[kind][a.key][d.dim][end] = Number(input.value);
            show();
            applyPalm();
          };
        });
        refreshers.push(show);
        box.appendChild(row);
      }
      group.appendChild(box);
    });
    const miss = document.createElement('div');
    miss.className = 'miss';
    miss.id = `palm-miss-${kind}`;
    group.appendChild(miss);
    palmRefresh[kind] = () => refreshers.forEach((f) => f());
    palmRefresh[kind]();
    group.querySelector<HTMLButtonElement>('.reset')!.onclick = () => {
      palmDeg[kind] = zeroRange();
      palmRefresh[kind]();
      applyPalm();
      status.textContent = '';
    };
    const fit = group.querySelector<HTMLButtonElement>('.fit')!;
    fit.onclick = async () => {
      const players = performers.filter(({ performer }) => performer.spec.kind === kind);
      if (!players.length) return;
      status.textContent = 'Fitting…';
      status.className = 'palm-status';
      await new Promise((r) => setTimeout(r, 30)); // let the label paint before the search blocks
      const performer = players[0].performer;
      applyPalm();
      const res = performer.fitNaturalPalm();
      const deg = 180 / Math.PI;
      for (const a of PALM_AXES) {
        const r = performer.palmRange[a.key];
        palmDeg[kind][a.key] = {
          neck: [clampDeg(r.neck[0] * deg), clampDeg(r.neck[1] * deg)],
          strings: [clampDeg(r.strings[0] * deg), clampDeg(r.strings[1] * deg)],
        };
      }
      palmRefresh[kind]();
      applyPalm();
      const pct = res.before > 0 ? Math.round(100 * (1 - res.after / res.before)) : 0;
      status.textContent = `Fitted: ${pct}% less strain than before. Save to keep it.`;
      status.className = 'palm-status ok';
    };
    host.appendChild(group);
  });
}

/** Worst pressed-fingertip miss over the last half second, per instrument. */
const missHold = new Map<Performer, { v: number; t: number }>();
/** Typical active range of a human wrist, degrees. */
const WRIST_RANGE = { flex: 80, ext: 70, radial: 20, ulnar: 35 };

function updatePalmMiss() {
  const now = performance.now();
  for (const { kind } of PALM_KINDS) {
    const el = document.getElementById(`palm-miss-${kind}`);
    if (!el) continue;
    const players = performers.filter(({ performer }) => performer.spec.kind === kind);
    el.hidden = players.length === 0;
    let worst = 0;
    let moved = 0;
    let neck = 0;
    let overlap = 0;
    const wrist: string[] = [];
    for (const { performer } of players) {
      const d = performer.debug;
      const m = d.pressedMiss * 1000;
      const h = missHold.get(performer);
      const v = !h || m >= h.v || now - h.t > 500 ? { v: m, t: now } : h;
      missHold.set(performer, v);
      worst = Math.max(worst, v.v);
      moved = Math.max(moved, d.palmShift * 1000);
      neck = Math.max(neck, d.palmInNeck * 1000);
      overlap = Math.max(overlap, d.fingerOverlap * 1000);
      if (d.wristFlex > WRIST_RANGE.flex) wrist.push(`flexed ${Math.round(d.wristFlex)}°`);
      if (-d.wristFlex > WRIST_RANGE.ext) wrist.push(`extended ${Math.round(-d.wristFlex)}°`);
      if (d.wristDev > WRIST_RANGE.radial) wrist.push(`bent to the thumb ${Math.round(d.wristDev)}°`);
      if (-d.wristDev > WRIST_RANGE.ulnar) wrist.push(`bent to the little finger ${Math.round(-d.wristDev)}°`);
    }
    if (players[0]) {
      const po = players[0].performer.palmOffset;
      for (const a of PALM_AXES) {
        const o = document.getElementById(`palm-now-${kind}-${a.key}`);
        if (o) o.textContent = `now ${Math.round((po[a.key] * 180) / Math.PI)}°`;
      }
    }
    const cls = worst < 2 ? 'ok' : worst < 6 ? 'warn' : 'bad';
    let html = `Fingertip miss <b class="${cls}">${worst.toFixed(1)} mm</b> · hand moved ${moved.toFixed(0)} mm`;
    // things a real hand could not do, which the solver does not prevent
    if (neck > 3) html += `<br><b class="bad">Not humanly possible:</b> knuckles ${neck.toFixed(0)} mm inside the neck`;
    // neighbouring fingers may touch and squash a little (about 2 mm), not pass through
    if (overlap > 4) html += `<br><b class="bad">Not humanly possible:</b> fingers pass ${overlap.toFixed(0)} mm into each other`;
    if (wrist.length) html += `<br><b class="bad">Not humanly possible:</b> wrist ${wrist.join(', ')}`;
    el.innerHTML = html;
  }
}

function applySimpleInstrument() {
  const on = $<HTMLInputElement>('show-targets').checked;
  performers.forEach(({ performer }) => performer.setSimpleInstrument(on));
}

function buildSliders() {
  const host = $('sliders');
  let timer = 0;
  SLIDERS.forEach((s) => {
    const el = document.createElement('label');
    el.className = 'slider';
    el.title = s.hint;
    el.innerHTML = `<span>${s.label}</span><output></output><input type="range" min="${s.min}" max="${s.max}" step="0.05">`;
    const input = el.querySelector('input')!;
    const out = el.querySelector('output')!;
    input.value = String(params[s.key]);
    out.textContent = params[s.key].toFixed(2);
    input.oninput = () => {
      params[s.key] = Number(input.value);
      out.textContent = params[s.key].toFixed(2);
      clearTimeout(timer);
      timer = window.setTimeout(() => (s.key === 'bowAmount' ? replan() : rebake()), 60);
    };
    host.appendChild(el);
  });
}

let cards: { root: HTMLElement; pitch: HTMLElement; lh: HTMLElement; rh: HTMLElement; last: number }[] = [];
function buildCards() {
  const host = $('now');
  host.innerHTML = '';
  cards = performers.map(({ part }) => {
    const root = document.createElement('div');
    root.className = 'card';
    root.innerHTML = `<div class="who"><span>${part.part.name}</span><b></b></div><div class="lh"></div><div class="rh"></div>`;
    host.appendChild(root);
    return { root, pitch: root.querySelector('b')!, lh: root.querySelector('.lh')!, rh: root.querySelector('.rh')!, last: -2 };
  });
}

function updateCards() {
  performers.forEach(({ part }, i) => {
    const card = cards[i];
    if (!card) return;
    // the note sounding now (or −1 while resting)
    let idx = -1;
    const N = part.notes;
    let lo = 0;
    let hi = N.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (N[mid].note.start <= time) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (idx >= 0 && time > N[idx].note.start + N[idx].note.dur + 0.05) idx = -1;
    if (idx === card.last) return;
    card.last = idx;
    if (idx < 0) {
      card.pitch.textContent = '—';
      card.lh.textContent = 'resting';
      card.rh.textContent = ' ';
      return;
    }
    const n = N[idx];
    const s = part.strokes[n.stroke];
    card.pitch.textContent = midiName(n.note.midi);
    card.lh.textContent = describeLeftHand(n, part.spec) + (n.vibrato > 0 ? ' · vibrato' : '') + (n.shift ? ` · shift from ${n.shift.from}` : '');
    const dir = s.dir === 1 ? '<span class="down">⊓ down-bow</span>' : '<span class="up">V up-bow</span>';
    const slur = s.last > s.first ? ` · ${s.last - s.first + 1} notes in one bow` : '';
    card.rh.innerHTML = `${dir} · ${s.style} · ${bowRegion(s)}${slur}`;
  });
}

function fmt(t: number) {
  const sign = t < 0 ? '−' : '';
  const a = Math.abs(t);
  return `${sign}${Math.floor(a / 60)}:${String(Math.floor(a % 60)).padStart(2, '0')}`;
}

function initUI() {
  const select = $<HTMLSelectElement>('score-select');
  DEMOS.forEach((d) => select.add(new Option(d.label, d.file)));
  select.onchange = () => void loadDemo(select.value);

  const readFile = (file: File | undefined) => {
    if (!file) return;
    void file.text().then((text) => {
      loadScore(text);
      if ($('error').hidden) {
        const opt = new Option(file.name, '');
        opt.disabled = true;
        select.add(opt);
        opt.selected = true;
      }
    });
  };
  $<HTMLInputElement>('file').onchange = (e) => readFile((e.target as HTMLInputElement).files?.[0]);
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    readFile(e.dataTransfer?.files?.[0]);
  });

  segmented($('quality'), Object.keys(QUALITY) as QualityName[], quality, (q) => {
    quality = q;
    stage.setQuality(QUALITY[q]);
    rebake();
  });
  buildSliders();
  buildPalmSliders();
  initSaveButton();

  $('play').onclick = () => (playing ? pause() : void play());
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !(e.target instanceof HTMLSelectElement) && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      if (playing) pause();
      else void play();
    }
  });
  $<HTMLSelectElement>('speed').onchange = (e) => {
    speed = Number((e.target as HTMLSelectElement).value);
    if (playing) seek(time);
  };
  $<HTMLInputElement>('show-targets').onchange = applySimpleInstrument;
  $<HTMLInputElement>('show-skeleton').onchange = (e) => {
    const on = (e.target as HTMLInputElement).checked;
    ghost = on;
    performers.forEach(({ helper, performer }) => {
      helper.visible = on;
      applyBody(performer);
    });
  };
  $<HTMLInputElement>('show-avatar').onchange = (e) => {
    realisticBodies = (e.target as HTMLInputElement).checked;
    performers.forEach(({ performer }) => applyBody(performer));
  };
  $<HTMLInputElement>('sound').onchange = (e) => synth.setMuted(!(e.target as HTMLInputElement).checked);

  $('export-plan').onclick = () => {
    if (plan) download('performance-plan.json', JSON.stringify(planToJSON(plan), null, 2), 'application/json');
  };
  $('export-glb').onclick = async () => {
    if (!score) return;
    pause();
    for (const { performer, part } of performers) {
      // the export carries the MetaHuman-named skeleton and its mannequin mesh
      if (performer.avatar) performer.avatar.root.visible = false;
      performer.rig.mesh.visible = true;
      try {
        const data = await exportGLB(performer, score.duration);
        download(`${part.spec.kind}-performance.glb`, data, 'model/gltf-binary');
      } finally {
        applyBody(performer);
      }
    }
  };

  timeline.onSeek = seek;
  window.addEventListener('resize', () => stage.resize());
}

// ------------------------------------------------------------------------------------ loop

let frozen = false;

/**
 * Debug contact sheet: pose everyone at time `t` and render several views side by side.
 * A view is a preset name or { p: performer index, bone, o: [x, y, z] camera offset }.
 */
function contactSheet(t: number, views: (string | { p: number; bone: string; o: number[] })[], cols = 2) {
  frozen = true;
  document.body.classList.add('bare');
  time = t;
  performers.forEach(({ performer }) => performer.update(t));
  stage.scene.updateMatrixWorld(true);
  const r = stage.renderer;
  const size = r.getSize(new THREE.Vector2());
  const rows = Math.ceil(views.length / cols);
  const cw = size.x / cols;
  const ch = size.y / rows;
  r.setScissorTest(true);
  views.forEach((v, i) => {
    const cam = stage.camera.clone();
    const target = new THREE.Vector3();
    let offset: THREE.Vector3;
    if (typeof v === 'string') {
      viewRegistry[v].target(target);
      offset = viewRegistry[v].offset;
    } else {
      const p = performers[v.p].performer;
      p.rig.bones[v.bone].getWorldPosition(target);
      offset = new THREE.Vector3(...(v.o as [number, number, number])).applyQuaternion(p.group.quaternion);
    }
    cam.position.copy(target).add(offset);
    cam.lookAt(target);
    cam.aspect = cw / ch;
    cam.updateProjectionMatrix();
    const x = (i % cols) * cw;
    const y = size.y - (Math.floor(i / cols) + 1) * ch;
    r.setViewport(x, y, cw, ch);
    r.setScissor(x, y, cw, ch);
    r.render(stage.scene, cam);
  });
  r.setScissorTest(false);
  r.setViewport(0, 0, size.x, size.y);
  return performers.map(({ performer }) => ({ ...performer.debug, fingerError: [...performer.debug.fingerError] }));
}

function frame() {
  requestAnimationFrame(frame);
  if (frozen) return;
  if (playing) {
    time = audioClock && synth.running ? synth.time() : timeStart + ((performance.now() - wallStart) / 1000) * speed;
    if (time >= endTime()) {
      time = endTime();
      pause();
    }
  }
  performers.forEach(({ performer }) => performer.update(time));
  stage.render();
  timeline.draw(time);
  updateCards();
  updatePalmMiss();
  $('clock').textContent = `${fmt(time)} / ${fmt(score?.duration ?? 0)}`;
}

initUI();
stage.setQuality(QUALITY[quality]);
// the avatars are measured before the first performers are built (mannequin if they fail)
const avatarsReady = Promise.allSettled([Avatar.preload('violin'), Avatar.preload('cello')]);
void avatarsReady.then(() => loadDemo(DEMOS[0].file)).then(() => requestAnimationFrame(frame));

// handy for poking at the app from the console
Object.assign(window, {
  app: {
    stage,
    get performers() {
      return performers.map((p) => p.performer);
    },
    get plan() {
      return plan;
    },
    seek,
    play,
    pause,
    params,
    rebake,
    contactSheet,
    resume() {
      frozen = false;
      document.body.classList.remove('bare');
    },
  },
});
