import { describe, it, expect } from 'vitest';
import {
  DIM_IN, DIM_OUT, LIGHT_REACH, MAX_THROW, MAX_ZOOM, REST, cameraPose, dimAt, lightOver, shakeFor, shakePose,
} from '@/ui/effects/fx/stage/camera';

/** The stage's camera work is pure: pin the shake a blow gives the table, how
 *  shakes pile up, and the way the scene's light comes down and lifts. */

describe('camera shake', () => {
  it('a harder blow shakes further, longer, and punches in closer', () => {
    const graze = shakeFor(0.2, 0, 0.3);
    const blow = shakeFor(1, 0, 0.3);
    expect(blow.amp).toBeGreaterThan(graze.amp * 2);
    expect(blow.dur).toBeGreaterThan(graze.dur);
    expect(blow.zoom).toBeGreaterThan(graze.zoom);
    // Out-of-range strengths are held to the range.
    expect(shakeFor(7, 0, 0.3)).toEqual(blow);
    expect(shakeFor(-1, 0, 0.3)).toEqual(shakeFor(0, 0, 0.3));
  });

  it('is at rest before it begins and once it is over', () => {
    const s = shakeFor(1, 1000, 0.42);
    expect(shakePose(s, 999)).toEqual(REST);
    expect(shakePose(s, 1000 + s.dur)).toEqual(REST);
    expect(shakePose(s, 5000)).toEqual(REST);
  });

  it('throws the table no further than its reach, and dies away', () => {
    const s = shakeFor(1, 0, 0.42);
    let early = 0;
    let late = 0;
    for (let t = 0; t < s.dur; t += 4) {
      const p = shakePose(s, t);
      const far = Math.hypot(p.x, p.y);
      expect(far).toBeLessThanOrEqual(s.amp * Math.SQRT2 + 1e-9);
      expect(p.scale).toBeGreaterThanOrEqual(1);
      expect(p.scale).toBeLessThanOrEqual(1 + s.zoom + 1e-9);
      if (t < s.dur * 0.3) early = Math.max(early, far); else if (t > s.dur * 0.7) late = Math.max(late, far);
    }
    expect(early).toBeGreaterThan(1);
    expect(late).toBeLessThan(early * 0.4);
  });

  it('punches in at once and lets go slowly', () => {
    const s = shakeFor(1, 0, 0.1);
    const at = (u: number) => shakePose(s, s.dur * u).scale - 1;
    expect(at(0.12)).toBeCloseTo(s.zoom, 5);
    expect(at(0.06)).toBeGreaterThan(s.zoom * 0.4);
    expect(at(0.5)).toBeLessThan(at(0.12));
    expect(at(0.9)).toBeLessThan(at(0.5));
  });

  it('two shakes with different seeds do not move alike', () => {
    const a = shakePose(shakeFor(1, 0, 0.11), 40);
    const b = shakePose(shakeFor(1, 0, 0.67), 40);
    expect(a.x === b.x && a.y === b.y).toBe(false);
  });

  it('shakes pile up, to a limit', () => {
    expect(cameraPose([], 10)).toEqual({ x: 0, y: 0, scale: 1 });
    const one = shakeFor(1, 0, 0.2);
    expect(cameraPose([one], 30)).toEqual(shakePose(one, 30));
    // A volley's worth at once is still a shake the eye can follow.
    const many = Array.from({ length: 12 }, (_, i) => shakeFor(1, 0, 0.2 + i * 0.001));
    for (let t = 0; t < one.dur; t += 6) {
      const p = cameraPose(many, t);
      expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(MAX_THROW + 1e-9);
      expect(p.scale - 1).toBeLessThanOrEqual(MAX_ZOOM + 1e-9);
    }
  });
});

describe('scene light', () => {
  it('comes down fast, holds, and lifts more slowly', () => {
    expect(DIM_OUT).toBeGreaterThan(DIM_IN);
    expect(dimAt(0.5, 100, 900, 100)).toBe(0);
    expect(dimAt(0.5, 100, 900, 100 + DIM_IN / 2)).toBeCloseTo(0.25);
    expect(dimAt(0.5, 100, 900, 100 + DIM_IN)).toBeCloseTo(0.5);
    expect(dimAt(0.5, 100, 900, 600)).toBe(0.5);
    expect(dimAt(0.5, 100, 900, 900)).toBe(0.5);
    expect(dimAt(0.5, 100, 900, 900 + DIM_OUT / 2)).toBeCloseTo(0.25);
    expect(dimAt(0.5, 100, 900, 900 + DIM_OUT)).toBe(0);
    expect(dimAt(0.5, 100, 900, 50)).toBe(0);
  });

  it('a card stands wholly inside its pool of light', () => {
    const box = { left: 400, top: 290, width: 165, height: 239 };
    const l = lightOver(box);
    expect(l.x).toBeCloseTo(482.5);
    expect(l.y).toBeCloseTo(409.5);
    // Every corner is inside the lit ellipse; the dark is not far outside it.
    for (const [x, y] of [[400, 290], [565, 290], [400, 529], [565, 529]]) {
      expect(((x - l.x) / l.rx) ** 2 + ((y - l.y) / l.ry) ** 2).toBeLessThan(1);
    }
    expect(l.rx).toBeLessThan(box.width);
    expect(l.ry).toBeLessThan(box.height);
    expect(LIGHT_REACH).toBeGreaterThan(1.5);
  });
});
