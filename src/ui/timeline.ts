import type { PerformancePlan } from '../perform/plan';
import { PRE_ROLL } from '../motion/bake';

const DOWN = '#e8a45c';
const UP = '#7fb4e6';

/**
 * The performance plan drawn the way a player reads it: one line per string, a pill per
 * note with its finger number, position changes written above, bow strokes underneath
 * (⊓ down-bow, V up-bow) with the slur spanning the notes taken in one bow.
 */
export class Timeline {
  private ctx: CanvasRenderingContext2D;
  private plan: PerformancePlan | null = null;
  /** Seconds visible left and right of the playhead. */
  private before = 2.5;
  private after = 8;
  onSeek: (t: number) => void = () => {};

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    let dragging = false;
    let lastX = 0;
    let time = 0;
    canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      lastX = e.clientX;
      time = this.time;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const perPx = (this.before + this.after) / canvas.clientWidth;
      time -= (e.clientX - lastX) * perPx;
      lastX = e.clientX;
      this.onSeek(time);
    });
    const end = () => (dragging = false);
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  private time = 0;

  setPlan(plan: PerformancePlan) {
    this.plan = plan;
  }

  draw(t: number) {
    this.time = t;
    const c = this.canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const g = this.ctx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const plan = this.plan;
    if (!plan) return;

    const t0 = t - this.before;
    const t1 = t + this.after;
    const X = (time: number) => ((time - t0) / (t1 - t0)) * w;
    const label = 58;

    // bar lines
    g.font = '10px ui-sans-serif, system-ui, sans-serif';
    g.textBaseline = 'middle';
    plan.score.measureStarts.forEach((beat, i) => {
      const x = X(plan.score.beatToTime(beat));
      if (x < label || x > w) return;
      g.fillStyle = 'rgba(255,255,255,0.07)';
      g.fillRect(x, 0, 1, h);
      g.fillStyle = 'rgba(255,255,255,0.28)';
      g.fillText(String(i + 1), x + 4, 6);
    });

    const laneH = (h - 12) / plan.parts.length;
    plan.parts.forEach((part, pi) => {
      const top = 12 + pi * laneH;
      const strings = part.spec.strings.length;
      const gridTop = top + 14;
      const gridH = laneH - 14 - 20;
      const row = gridH / strings;
      const yOf = (s: number) => gridTop + (strings - 1 - s + 0.5) * row;

      for (let s = 0; s < strings; s++) {
        g.fillStyle = 'rgba(255,255,255,0.1)';
        g.fillRect(label, yOf(s), w - label, 1);
      }

      // notes
      g.textAlign = 'center';
      for (const n of part.notes) {
        const a = n.note.start;
        const b = a + n.note.dur;
        if (b < t0 || a > t1) continue;
        const stroke = part.strokes[n.stroke];
        const x = Math.max(X(a), -20);
        const x2 = X(b);
        const y = yOf(n.string);
        const ph = Math.min(13, row - 1.5);
        const active = t >= a && t < b;
        const col = stroke.dir === 1 ? DOWN : UP;
        g.globalAlpha = active ? 1 : 0.62;
        g.fillStyle = col;
        g.beginPath();
        g.roundRect(x + 0.5, y - ph / 2, Math.max(3, x2 - x - 1.5), ph, Math.min(ph / 2, 5));
        g.fill();
        g.globalAlpha = 1;
        if (x2 - x > 11 && x > label - 6) {
          g.fillStyle = '#15120c';
          g.font = '600 10px ui-sans-serif, system-ui, sans-serif';
          g.fillText(String(n.finger), x + Math.min(8, (x2 - x) / 2), y + 0.5);
        }
        if (n.shift && x > label) {
          g.fillStyle = 'rgba(255,255,255,0.85)';
          g.font = '10px ui-sans-serif, system-ui, sans-serif';
          g.textAlign = 'left';
          g.fillText(`${n.shift.semitones > 0 ? '↗' : '↘'} ${n.shift.to} pos.`, x, top + 7);
          g.textAlign = 'center';
        }
      }

      // bow strokes
      const by = top + laneH - 12;
      for (const s of part.strokes) {
        const endNote = part.notes[s.last].note;
        const a = s.t0;
        const b = endNote.start + endNote.dur;
        if (b < t0 || a > t1) continue;
        const xa = X(a);
        const xb = X(b);
        const col = s.dir === 1 ? DOWN : UP;
        g.strokeStyle = col;
        g.fillStyle = col;
        g.lineWidth = 1.2;
        g.globalAlpha = t >= a && t < b ? 1 : 0.6;
        if (s.last > s.first && xb - xa > 10) {
          g.beginPath();
          g.moveTo(xa + 9, by);
          g.quadraticCurveTo((xa + xb) / 2 + 4, by + 9, xb - 3, by);
          g.stroke();
        }
        if (xa > label - 4 && xb - xa > 7) {
          g.beginPath();
          if (s.dir === 1) {
            g.moveTo(xa + 1, by + 4);
            g.lineTo(xa + 1, by - 3);
            g.lineTo(xa + 7, by - 3);
            g.lineTo(xa + 7, by + 4);
          } else {
            g.moveTo(xa + 1, by - 3);
            g.lineTo(xa + 4, by + 4);
            g.lineTo(xa + 7, by - 3);
          }
          g.stroke();
        }
        g.globalAlpha = 1;
      }

      // lane labels, drawn over a fade so notes slide underneath
      const fade = g.createLinearGradient(0, 0, label + 6, 0);
      fade.addColorStop(0, 'rgba(24,26,32,1)');
      fade.addColorStop(0.8, 'rgba(24,26,32,0.94)');
      fade.addColorStop(1, 'rgba(24,26,32,0)');
      g.fillStyle = fade;
      g.fillRect(0, top, label + 6, laneH);
      g.textAlign = 'left';
      g.font = '600 10.5px ui-sans-serif, system-ui, sans-serif';
      g.fillStyle = 'rgba(255,255,255,0.9)';
      g.fillText(part.spec.label, 2, top + 7);
      g.font = '10px ui-sans-serif, system-ui, sans-serif';
      g.fillStyle = 'rgba(255,255,255,0.5)';
      for (let s = 0; s < strings; s++) g.fillText(part.spec.strings[s].name, 40, yOf(s) + 0.5);
      g.fillText('bow', 2, by);
    });

    // playhead
    const px = X(t);
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.fillRect(px - 0.75, 0, 1.5, h);
    if (t < 0) {
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.textAlign = 'left';
      g.fillText(t < -PRE_ROLL + 0.4 ? 'ready' : 'breathe', px + 6, h - 6);
    }
  }
}
