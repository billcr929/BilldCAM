// The shape of a bit as 3D carving sees it: how high its cutting surface is
// above the tip at each distance from its centre. The surface only ever curves
// upward, so for any flat face or straight edge there is one spot where the bit
// touches first, and it can be worked out exactly instead of searched for.

import type { Tool } from '../../core/model';

export class Cutter {
  /** Radius of the rounded tip, mm (0 for a flat end mill). */
  readonly tip: number;
  /** Rise per mm outward on the straight side above the tip; Infinity when the sides are upright. */
  readonly side: number;
  /** Where the round tip runs into the side: distance from the centre, and height. */
  private readonly joinD: number;
  private readonly joinZ: number;

  /** `r` is the widest radius; `tip` the ball's radius (r for a plain ball nose, 0 for flat); `taper` in degrees per side. */
  constructor(
    readonly r: number,
    tip: number,
    taper = 0,
  ) {
    this.tip = tip;
    const a = (taper * Math.PI) / 180;
    this.side = tip > 0 && tip < r ? 1 / Math.tan(a) : Infinity;
    this.joinD = tip > 0 && tip < r ? tip * Math.cos(a) : tip;
    this.joinZ = tip > 0 && tip < r ? tip - tip * Math.sin(a) : tip;
  }

  static flat(r: number): Cutter {
    return new Cutter(r, 0);
  }

  static ball(r: number): Cutter {
    return new Cutter(r, r);
  }

  /** The cutter for a bit, or null for a type 3D carving doesn't use. */
  static of(t: Pick<Tool, 'type' | 'diameter' | 'tip' | 'taper'>): Cutter | null {
    const r = t.diameter / 2;
    if (t.type === 'flat') return Cutter.flat(r);
    if (t.type === 'ball') return Cutter.ball(r);
    if (t.type === 'taperball') return new Cutter(r, t.tip! / 2, t.taper!);
    return null;
  }

  /** Height of the cutting surface above the tip, `d` mm from the centre (0 ≤ d ≤ r). */
  rise(d: number): number {
    if (this.tip === 0) return 0;
    if (d <= this.joinD) return this.tip - Math.sqrt(Math.max(0, this.tip * this.tip - d * d));
    return this.joinZ + (d - this.joinD) * this.side;
  }

  /** How far from its centre the bit touches a face that climbs `s` mm per mm. */
  faceContact(s: number): number {
    if (this.tip === 0 || s >= this.side) return this.r;
    return (this.tip * s) / Math.sqrt(1 + s * s);
  }

  /**
   * An edge passes `off` mm from the bit's centre and climbs `m` mm per mm
   * (m ≥ 0). How far along it, uphill from the spot nearest the centre, the
   * bit touches first.
   */
  edgeContact(off: number, m: number): number {
    const { r, tip } = this;
    const rim = Math.sqrt(Math.max(0, r * r - off * off));
    if (tip === 0) return m > 0 ? rim : 0;
    if (off < this.joinD) {
      const u = (Math.sqrt(tip * tip - off * off) * m) / Math.sqrt(1 + m * m);
      if (tip === r || u * u + off * off <= this.joinD * this.joinD) return u;
    }
    if (m >= this.side) return rim;
    return Math.min(rim, (off * m) / Math.sqrt(this.side * this.side - m * m));
  }
}
