/**
 * The stage's camera work — what the whole table does when a blow lands: it
 * shakes, and it punches in. Pure, so the shapes can be pinned by tests;
 * FxStage.tsx applies the result to the table and to everything the FX layer
 * has drawn on it, together, so the prints stay on their cards as it moves.
 */
import type { Pt } from '../geometry';

export interface Shake {
  /** When it began, on the frame loop's clock (ms), and how long it runs. */
  t0: number;
  dur: number;
  /** The furthest the table is thrown, px. */
  amp: number;
  /** How far it punches in: 0.03 is 3% closer at the peak. */
  zoom: number;
  /** 0..1 — where in its rattle it starts, so no two shakes move alike. */
  seed: number;
}

export interface CameraPose { x: number; y: number; scale: number }

export const REST: CameraPose = { x: 0, y: 0, scale: 1 };

/** The furthest any pile of shakes may throw the table, px, and punch in. */
export const MAX_THROW = 16;
export const MAX_ZOOM = 0.07;

/** A shake for a blow of `strength` 0..1: a graze barely tells, a knockout
 *  rattles the table for a third of a second. */
export function shakeFor(strength: number, t0: number, seed: number): Shake {
  const s = Math.max(0, Math.min(1, strength));
  return { t0, dur: 170 + 190 * s, amp: 1.5 + 8.5 * s * s, zoom: 0.006 + 0.03 * s * s, seed: seed - Math.floor(seed) };
}

/** Where one shake has the camera at `t`: a rattle of two tones on each axis
 *  that dies away, and a punch in that lands at once and lets go slowly. */
export function shakePose(s: Shake, t: number): CameraPose {
  const u = (t - s.t0) / s.dur;
  if (!(u >= 0 && u < 1)) return REST;
  const decay = (1 - u) * (1 - u);
  const p = s.seed * Math.PI * 2;
  const rattle = (a: number, b: number, pa: number, pb: number) =>
    ((Math.sin(t * a + pa) + 0.6 * Math.sin(t * b + pb)) / 1.6) * s.amp * decay;
  const punch = u < 0.12 ? u / 0.12 : Math.pow(1 - (u - 0.12) / 0.88, 2);
  return { x: rattle(0.083, 0.191, p, p * 1.7), y: rattle(0.097, 0.173, p * 2.3, p * 0.7), scale: 1 + s.zoom * punch };
}

/** Every live shake at once: their throws add up, to a limit. */
export function cameraPose(shakes: readonly Shake[], t: number): CameraPose {
  let x = 0, y = 0, zoom = 0;
  for (const s of shakes) {
    const p = shakePose(s, t);
    x += p.x; y += p.y; zoom += p.scale - 1;
  }
  const far = Math.hypot(x, y);
  const k = far > MAX_THROW ? MAX_THROW / far : 1;
  return { x: x * k, y: y * k, scale: 1 + Math.min(MAX_ZOOM, zoom) };
}

/** A pool of light the scene is dimmed around: its centre and the half-axes
 *  of the ellipse it keeps fully lit; the dark closes in softly beyond it. */
export interface Light extends Pt { rx: number; ry: number }

/** How far past its lit ellipse a pool's light reaches before it is all dark. */
export const LIGHT_REACH = 2.1;

/** The pool of light a card of this box stands in: an ellipse through its
 *  corners, so the whole card is lit and the dark starts just outside it. */
export function lightOver(box: { left: number; top: number; width: number; height: number }): Light {
  return {
    x: box.left + box.width / 2, y: box.top + box.height / 2,
    rx: (box.width / Math.SQRT2) * 1.04, ry: (box.height / Math.SQRT2) * 1.04,
  };
}

/** How dark the scene is `t` ms into being dimmed to `strength` until `end`:
 *  it comes down fast, holds, and lifts more slowly. */
export function dimAt(strength: number, start: number, end: number, t: number): number {
  if (t <= start || t >= end + DIM_OUT) return 0;
  if (t < start + DIM_IN) return strength * ((t - start) / DIM_IN);
  if (t <= end) return strength;
  return strength * (1 - (t - end) / DIM_OUT);
}
export const DIM_IN = 130;
export const DIM_OUT = 320;
