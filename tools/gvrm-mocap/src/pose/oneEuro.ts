// One Euro Filter (Casiez et al. 2012)
// ゆっくりした動きでは強く平滑化して震えを消し、速い動きでは平滑化を弱めて遅れを減らす。
// minCutoff を下げると静止時がより滑らかに、beta を上げると速い動きへの追従が良くなる。

class LowPass {
  private y: number | null = null;
  filter(x: number, alpha: number): number {
    this.y = this.y === null ? x : alpha * x + (1 - alpha) * this.y;
    return this.y;
  }
  last(): number | null {
    return this.y;
  }
  reset() {
    this.y = null;
  }
}

const alphaFor = (cutoff: number, dt: number) => {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
};

export class OneEuroFilter {
  private x = new LowPass();
  private dx = new LowPass();
  private lastT: number | null = null;

  constructor(
    public minCutoff = 1.0,
    public beta = 0.0,
    public dCutoff = 1.0,
  ) {}

  filter(value: number, t: number): number {
    if (this.lastT === null || t <= this.lastT) {
      this.lastT = t;
      this.dx.filter(0, 1);
      return this.x.filter(value, 1);
    }
    const dt = t - this.lastT;
    this.lastT = t;
    const prev = this.x.last() ?? value;
    const derivative = (value - prev) / dt;
    const edx = this.dx.filter(derivative, alphaFor(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    return this.x.filter(value, alphaFor(cutoff, dt));
  }

  reset() {
    this.x.reset();
    this.dx.reset();
    this.lastT = null;
  }
}

/** 複数の値(点の座標など)をまとめて平滑化する */
export class VectorFilter {
  private filters: OneEuroFilter[] = [];
  constructor(
    private size: number,
    private minCutoff: number,
    private beta: number,
  ) {
    for (let i = 0; i < size; i++) this.filters.push(new OneEuroFilter(minCutoff, beta));
  }
  filter(values: number[], t: number): number[] {
    return values.map((v, i) => this.filters[i].filter(v, t));
  }
  reset() {
    this.filters.forEach((f) => f.reset());
  }
}
