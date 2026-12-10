/**
 * Secondary motion: every loose degree of freedom is a damped spring chasing the value the
 * plan asks for. A body part therefore carries its momentum, overshoots a little and settles,
 * instead of stopping dead the instant it arrives. Parts can also push on each other through
 * an acceleration input (the bow arm swinging turns the torso; the head lags the torso).
 *
 *   x'' = ω²·(target − x) − 2ζω·x' + push          ω = 2π·hz / √mass
 *
 * `mass` is the global inertia knob: heavier ⇒ slower, larger follow-through. The static
 * response to a push is push·mass/ω₀², so pushes grow with mass the way they should.
 */
export class Spring {
  x = 0;
  v = 0;
  /** Acceleration from the last step (usable as a push on a child part). */
  a = 0;

  constructor(
    readonly hz: number,
    readonly zeta: number,
    /** Hard stops, e.g. a fingertip cannot go through the fingerboard. */
    readonly min = -Infinity,
    readonly max = Infinity,
  ) {}

  reset(x: number) {
    this.x = x;
    this.v = 0;
    this.a = 0;
  }

  step(target: number, dt: number, mass: number, push = 0) {
    const w = (2 * Math.PI * this.hz) / Math.sqrt(mass);
    this.a = w * w * (target - this.x) - 2 * this.zeta * w * this.v + push;
    // semi-implicit Euler: stable for the small steps we take
    this.v += this.a * dt;
    this.x += this.v * dt;
    if (this.x > this.max) {
      this.x = this.max;
      if (this.v > 0) this.v = 0;
    } else if (this.x < this.min) {
      this.x = this.min;
      if (this.v < 0) this.v = 0;
    }
  }
}

/**
 * A first-order filtered derivative: the velocity and acceleration of a planned curve,
 * used to turn "the bow changed direction" into a push on the arm and body.
 */
export class Derivative {
  private prev = NaN;
  private vel = 0;
  private prevVel = 0;
  acc = 0;

  constructor(private tau = 0.025) {}

  reset(x: number) {
    this.prev = x;
    this.vel = 0;
    this.prevVel = 0;
    this.acc = 0;
  }

  step(x: number, dt: number) {
    if (Number.isNaN(this.prev)) this.reset(x);
    const raw = (x - this.prev) / dt;
    this.prev = x;
    this.prevVel = this.vel;
    this.vel += (raw - this.vel) * Math.min(1, dt / this.tau);
    this.acc = (this.vel - this.prevVel) / dt;
  }
}
