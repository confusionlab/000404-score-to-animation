/** A uniformly sampled control curve. Keyframes are rasterised, then low-pass filtered. */
export interface Key {
  t: number;
  v: number;
  /** Interpolation used to arrive at this key from the previous one. */
  ease?: 'hold' | 'linear' | 'smooth';
}

const minJerk = (u: number) => u * u * u * (10 + u * (-15 + 6 * u));

export class Track {
  readonly data: Float32Array;

  constructor(
    readonly t0: number,
    readonly t1: number,
    readonly fs: number,
    fill = 0,
  ) {
    this.data = new Float32Array(Math.max(2, Math.ceil((t1 - t0) * fs) + 2)).fill(fill);
  }

  get length() {
    return this.data.length;
  }
  time(i: number) {
    return this.t0 + i / this.fs;
  }

  /** Rasterise keyframes. Before the first key the first value holds; after the last, the last. */
  keys(keys: Key[]): this {
    if (!keys.length) return this;
    // keep keys in time order even if a caller's lead times overlapped
    const ks = keys.slice();
    for (let i = 1; i < ks.length; i++) if (ks[i].t < ks[i - 1].t) ks[i] = { ...ks[i], t: ks[i - 1].t };
    const d = this.data;
    let k = 0;
    for (let i = 0; i < d.length; i++) {
      const t = this.time(i);
      while (k + 1 < ks.length && t >= ks[k + 1].t) k++;
      if (t < ks[0].t) d[i] = ks[0].v;
      else if (k + 1 >= ks.length) d[i] = ks[k].v;
      else {
        const a = ks[k];
        const b = ks[k + 1];
        const mode = b.ease ?? 'hold';
        if (mode === 'hold') d[i] = a.v;
        else {
          const u = (t - a.t) / Math.max(1e-6, b.t - a.t);
          d[i] = a.v + (b.v - a.v) * (mode === 'smooth' ? minJerk(u) : u);
        }
      }
    }
    return this;
  }

  /** Zero-phase Gaussian-like smoothing (three box passes): rounds corners and adds anticipation. */
  smooth(sigma: number): this {
    const s = sigma * this.fs;
    if (s < 0.35) return this;
    const r = Math.max(1, Math.round((Math.sqrt(4 * s * s + 1) - 1) / 2));
    const n = this.data.length;
    let src: Float32Array = this.data;
    let dst: Float32Array = new Float32Array(n);
    for (let pass = 0; pass < 3; pass++) {
      let acc = 0;
      for (let j = -r; j <= r; j++) acc += src[Math.min(n - 1, Math.max(0, j))];
      const w = 1 / (2 * r + 1);
      for (let i = 0; i < n; i++) {
        dst[i] = acc * w;
        acc += src[Math.min(n - 1, i + r + 1)] - src[Math.max(0, i - r)];
      }
      const tmp = src;
      src = dst;
      dst = tmp;
    }
    if (src !== this.data) this.data.set(src);
    return this;
  }

  /** Add a smooth bump (raised cosine) centred on `t`. */
  bump(t: number, width: number, amp: number): this {
    const i0 = Math.max(0, Math.floor((t - width - this.t0) * this.fs));
    const i1 = Math.min(this.data.length - 1, Math.ceil((t + width - this.t0) * this.fs));
    for (let i = i0; i <= i1; i++) {
      const u = (this.time(i) - t) / width;
      if (Math.abs(u) < 1) this.data[i] += amp * 0.5 * (1 + Math.cos(Math.PI * u));
    }
    return this;
  }

  map(fn: (v: number, t: number, i: number) => number): this {
    for (let i = 0; i < this.data.length; i++) this.data[i] = fn(this.data[i], this.time(i), i);
    return this;
  }

  sample(t: number): number {
    const x = (t - this.t0) * this.fs;
    const n = this.data.length;
    if (x <= 0) return this.data[0];
    if (x >= n - 1) return this.data[n - 1];
    const i = Math.floor(x);
    const u = x - i;
    return this.data[i] * (1 - u) + this.data[i + 1] * u;
  }
}
