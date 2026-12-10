import type { PerformancePlan } from '../perform/plan';

/**
 * A small bowed-string synthesiser so the animation can be heard: one filtered sawtooth
 * per note, shaped by the same plan the animation uses (dynamics, articulation, vibrato).
 */
export class StringSynth {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private session: GainNode | null = null;
  private nodes: AudioScheduledSourceNode[] = [];
  private startedAt = 0;
  private from = 0;
  private rate = 1;
  muted = false;

  private ensure(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    try {
      this.ctx = new AC();
    } catch {
      return null;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    // a short synthetic room
    const len = Math.floor(ctx.sampleRate * 1.9);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    const verb = ctx.createConvolver();
    verb.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.22;
    this.master.connect(comp);
    this.master.connect(verb);
    verb.connect(wet);
    wet.connect(comp);
    comp.connect(ctx.destination);
    return ctx;
  }

  /** True while an audio clock is driving playback. */
  get running() {
    return !!this.ctx && !!this.session && this.ctx.state === 'running';
  }

  /** Current score time according to the audio clock. */
  time(): number {
    return this.from + (this.ctx!.currentTime - this.startedAt) * this.rate;
  }

  async play(plan: PerformancePlan, from: number, rate: number, vibratoScale: number): Promise<boolean> {
    this.stop();
    const ctx = this.ensure();
    if (!ctx || !this.master) return false;
    try {
      if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 400))]);
    } catch {
      return false;
    }
    if (ctx.state !== 'running') return false;

    const session = ctx.createGain();
    session.gain.value = this.muted ? 0 : 1;
    session.connect(this.master);
    this.session = session;
    this.from = from;
    this.rate = rate;
    this.startedAt = ctx.currentTime + 0.06;
    const now = ctx.currentTime;
    // score time → audio clock; anything already in the past starts right away
    const at = (t: number) => Math.max(now, this.startedAt + (t - from) / rate);

    for (const part of plan.parts) {
      const cello = part.spec.kind === 'cello';
      const bus = ctx.createGain();
      bus.gain.value = cello ? 0.95 : 0.7;
      // crude body resonances
      const body1 = ctx.createBiquadFilter();
      body1.type = 'peaking';
      body1.frequency.value = cello ? 180 : 480;
      body1.Q.value = 1.2;
      body1.gain.value = 5;
      const body2 = ctx.createBiquadFilter();
      body2.type = 'peaking';
      body2.frequency.value = cello ? 900 : 2600;
      body2.Q.value = 1.4;
      body2.gain.value = 4;
      const pan = ctx.createStereoPanner();
      pan.pan.value = cello ? 0.3 : -0.3;
      bus.connect(body1).connect(body2).connect(pan).connect(session);

      for (const n of part.notes) {
        const stroke = part.strokes[n.stroke];
        const seg = stroke.segments.find((s) => s.note === n.note.index);
        const t0 = n.note.start;
        const t1 = seg ? seg.t1 : t0 + n.note.dur;
        if (t1 <= from) continue;
        const a = at(t0);
        const e = at(t1);
        if (e <= a + 0.01) continue;
        const freq = 440 * Math.pow(2, (n.note.midi - 69) / 12);
        const dyn = n.note.dynamic;
        const firstOfStroke = stroke.first === n.note.index;

        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = freq;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.Q.value = 0.7;
        lp.frequency.value = (cello ? 600 : 1100) + (cello ? 2600 : 4200) * dyn;
        const env = ctx.createGain();
        const peak = 0.05 + 0.3 * Math.pow(dyn, 1.4);
        const attack = (firstOfStroke ? (n.note.accent ? 0.025 : 0.06) : 0.03) / rate;
        const release = (stroke.style === 'spiccato' ? 0.12 : 0.07) / rate;
        env.gain.setValueAtTime(0, a);
        env.gain.linearRampToValueAtTime(peak * (n.note.accent ? 1.25 : 1), a + attack);
        env.gain.setTargetAtTime(peak * 0.85, a + attack, 0.15);
        env.gain.setValueAtTime(peak * 0.85, Math.max(a + attack, e - 0.01));
        env.gain.linearRampToValueAtTime(0, e + release);
        osc.connect(lp).connect(env).connect(bus);

        if (n.vibrato > 0 && vibratoScale > 0) {
          const lfo = ctx.createOscillator();
          lfo.frequency.value = part.spec.vibratoRate * (1 + 0.07 * Math.sin(n.note.index * 12.9898 + 1.7)) * rate;
          const depth = ctx.createGain();
          const cents = 16 * n.vibrato * vibratoScale;
          const hz = freq * (Math.pow(2, cents / 1200) - 1);
          const dur = n.note.dur;
          depth.gain.setValueAtTime(0, a);
          depth.gain.setValueAtTime(0, at(t0 + Math.min(0.15, dur * 0.25)));
          depth.gain.linearRampToValueAtTime(hz, at(t0 + Math.min(0.15, dur * 0.25) + Math.min(0.3, dur * 0.35)));
          lfo.connect(depth).connect(osc.frequency);
          lfo.start(a);
          lfo.stop(e + release + 0.05);
          this.nodes.push(lfo);
        }
        osc.start(a);
        osc.stop(e + release + 0.05);
        this.nodes.push(osc);
      }
    }
    return true;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.session && this.ctx) this.session.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.03);
  }

  stop() {
    if (this.session && this.ctx) {
      const s = this.session;
      s.gain.cancelScheduledValues(this.ctx.currentTime);
      s.gain.setTargetAtTime(0, this.ctx.currentTime, 0.015);
      const nodes = this.nodes;
      setTimeout(() => {
        nodes.forEach((n) => {
          try {
            n.stop();
          } catch {
            /* already stopped */
          }
        });
        s.disconnect();
      }, 120);
    }
    this.nodes = [];
    this.session = null;
  }
}
