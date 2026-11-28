/**
 * The FX stage's world — the table, with height.
 *
 * Everything the stage draws lives in three dimensions: x / y are viewport
 * pixels on the table (the same space the slots' bounding boxes are in) and
 * z is height above it, toward the viewer. The camera hangs over the player's
 * seat — below the table's middle, looking across it with its film held
 * parallel to the table (a shifted lens). So the table itself is drawn exactly
 * where it is — a card stays a rectangle, a ring on the paper a circle — while
 * anything with height climbs up the screen and grows as it comes at the lens:
 * a spark arcs up and falls back, a column of light leans away from the seat,
 * and each thing drags its shadow across the paper below.
 *
 * Pure: no DOM, no canvas, no clock. `step` advances a world by `dt` seconds
 * and `project` is the camera, so both are pinned by tests; draw.ts paints a
 * world and FxStage.tsx owns the loop.
 */
import type { Pt } from '../geometry';

export interface Camera {
  /** The point on the table directly under the camera (viewport px). */
  cx: number;
  cy: number;
  /** Camera height above the table, px. Lower = stronger perspective. */
  f: number;
}

export const CAMERA_HEIGHT = 820;
/** How far down the screen from the table's middle the camera hangs — the
 *  player's seat. Height then reads as a climb up the screen: about
 *  `CAMERA_SEAT / CAMERA_HEIGHT` px per px at the middle of the table. */
export const CAMERA_SEAT = 600;

/** The camera for a table whose middle is `table` (viewport px). */
export function seatCamera(table: Pt): Camera {
  return { cx: table.x, cy: table.y + CAMERA_SEAT, f: CAMERA_HEIGHT };
}
/** Shadow offset per pixel of height — the light the tiles' own drop
 *  shadows imply: overhead, a little behind the top edge of the screen. */
export const LIGHT = { x: 0.1, y: 0.3 } as const;
/** The same light as a direction, pointing from a surface toward it: what a
 *  face is shaded against (stage/solid.ts). */
export const LIGHT_DIR: readonly [number, number, number] = (() => {
  const v = [-0.34, -0.5, 0.8];
  const n = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / n, v[1] / n, v[2] / n] as const;
})();

interface Projected { x: number; y: number; k: number }

/** Table space → screen. `k` is the magnification at that height. */
export function project(cam: Camera, x: number, y: number, z: number): Projected {
  const k = cam.f / (cam.f - Math.min(Math.max(z, 0), cam.f * 0.75));
  return { x: cam.cx + (x - cam.cx) * k, y: cam.cy + (y - cam.cy) * k, k };
}

/** Where something at height `z` drops its shadow on the table. */
export function shadowOf(x: number, y: number, z: number): Pt {
  return { x: x + z * LIGHT.x, y: y + z * LIGHT.y };
}

// ---------------------------------------------------------------------------
// Entities.
// ---------------------------------------------------------------------------

interface Timed {
  /** Seconds lived / to live, and seconds still to wait before appearing. */
  age: number;
  life: number;
  delay: number;
}

export type ParticleKind =
  | 'spark'    // a hot streak along its own velocity
  | 'ember'    // a glowing mote that floats
  | 'scrap'    // a chad of paper: two-sided, tumbling
  | 'shard'    // a splinter of glass or crystal
  | 'casing'   // a spent brass shell
  | 'drop'     // a bead of ink; leaves a splat where it lands
  | 'puff'     // smoke or dust
  | 'cross'    // the healing plus
  | 'star'     // a four-point glint
  | 'flame';   // a tongue of fire: it burns hot, cools as it climbs, and turns to smoke

export interface Particle extends Timed {
  t: 'particle';
  kind: ParticleKind;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  /** px/s² toward the table; negative lifts. */
  gravity: number;
  /** Share of velocity the air takes per second. */
  drag: number;
  /** Energy kept bouncing off the table (0 sticks). */
  bounce: number;
  /** In-plane angle and its rate; flip is the tumble that shows the back. */
  rot: number; spin: number;
  flip: number; tumble: number;
  size: number;
  color: string;
  /** Back face of a scrap, core of a spark or an ember. */
  alt: string;
  /** 0..1 — picks a silhouette and a twinkle phase. */
  shape: number;
  landed: boolean;
  /** Circles a vertical axis through (x, y) at `w` rad/s, drawn in by
   *  `pull` of its radius per second. */
  orbit?: { x: number; y: number; w: number; pull: number };
}

/** A shockwave: a circle on the table (or rising off it) that widens. */
export interface Ring extends Timed {
  t: 'ring';
  x: number; y: number; z: number;
  /** px/s the ring climbs. */
  rise: number;
  r0: number; r1: number;
  width: number;
  color: string;
  dashed: boolean;
}

/** The comic-book star at an impact, over a soft bloom of light. */
export interface Flash extends Timed {
  t: 'flash';
  x: number; y: number; z: number;
  r: number;
  spikes: number;
  rot: number;
  /** How much further the spike along `rot` reaches — a muzzle flash
   *  stabbing down the line of the shot. */
  lance: number;
  color: string; alt: string;
}

/** A stain left on the table that dries away: an ink splat, the scorch a
 *  blast burns into the paper, or frost spreading over it. */
export interface Decal extends Timed {
  t: 'decal';
  x: number; y: number;
  r: number;
  color: string;
  seed: number;
  style?: 'splat' | 'scorch' | 'frost';
  /** A splat: the way the drop was going when it struck, and how fast across
   *  the table (0 a drip, 1 a fling) — a pool drawn out that way, its spatter
   *  thrown ahead of it. */
  angle?: number;
  stretch?: number;
}

/** A projectile on a scripted arc: sideways bow (a quadratic through `c`)
 *  and a rise of `arc` px at mid-flight, with a comet tail behind it. */
export interface Bolt extends Timed {
  t: 'bolt';
  a: Pt; b: Pt; c: Pt;
  z0: number; z1: number; arc: number;
  size: number;
  color: string; alt: string;
  /** Flight time in seconds; `life` runs a little longer so the tail can
   *  collapse into the impact. */
  dur: number;
  /** u^ease — above 1 the bolt starts slow and arrives fast. */
  ease: number;
  /** Embers shed per second of flight. */
  embers: number;
  acc: number;
  x: number; y: number; z: number;
  /** x, y, z triples, oldest first. */
  tail: number[];
  /** What flies at the head: a point of light (the default), a ball of
   *  plasma, or a thing — a grenade, a chunk of ice — tumbling end over end
   *  at `spin` rad/s with only a little light about it. */
  head?: 'glow' | 'plasma' | 'ball' | 'crystal' | 'grenade' | 'flask' | 'glob';
  spin?: number;
  /** Seconds the head waits at `a` before it flies, swelling into being (a
   *  glob of blood balled over the thrower), and seconds it sits on `b` once
   *  it has landed (a bomb's arm time). Both 0 unless given. */
  lead?: number;
  rest?: number;
  /** What it sheds in flight: motes of light, or beads of ink that splash
   *  where they land. */
  shed?: 'ember' | 'drop';
}

/** A bullet: a short bright streak flying level from `a` to `b`. */
export interface Tracer extends Timed {
  t: 'tracer';
  a: Pt; b: Pt;
  z: number;
  len: number;
  width: number;
  color: string; alt: string;
}

/** A ball of energy hanging over a card: a lit sphere with hoops turning
 *  round it. It swells out of the print, holds, and collapses. */
export interface Orb extends Timed {
  t: 'orb';
  x: number; y: number; z: number;
  /** px/s the orb climbs. */
  rise: number;
  r: number;
  color: string; alt: string;
  /** How many hoops circle it, and how fast they turn (rad/s). */
  hoops: number;
  spin: number;
  /** 0..1 — the hoops' starting tilt and phase. */
  seed: number;
}

/** A shock dome: a hemisphere of force standing on the table, swelling from
 *  `r0` to `r1` and thinning as it goes. */
export interface Dome extends Timed {
  t: 'dome';
  x: number; y: number;
  r0: number; r1: number;
  color: string; alt: string;
}

/** A column of light standing on the table: it shoots up to `h`, then thins
 *  away. */
export interface Pillar extends Timed {
  t: 'pillar';
  x: number; y: number;
  r: number; h: number;
  color: string; alt: string;
}

/** A curtain of light standing on the line `a`–`b` of the table, `h` high —
 *  the sheet a cut leaves in the air. */
export interface Wall extends Timed {
  t: 'wall';
  a: Pt; b: Pt;
  h: number;
  color: string; alt: string;
}

/** Lightning: a jagged path through the air (x, y, z triples) with thinner
 *  branches forking off it. It flickers for its whole short life. */
export interface Lightning extends Timed {
  t: 'lightning';
  pts: number[];
  branches: number[][];
  width: number;
  color: string; alt: string;
}

/** Djinn's Mark, painted on the air — one of three things (`form`):
 *
 *   eye     the mark itself, as the game draws it: an eye under a heavy brow,
 *           a four-point star for its pupil, a pointed tear below. It hangs at
 *           (x, y, z), `r` its half-width; it may fly there (`move`), open its
 *           lids over `open` seconds, and go off at `burst` — blaze, and be
 *           carried up out of the card, swelling as it goes.
 *   ring    an art-deco ring on the table (or level over it): two circles with
 *           a sunburst of rays between them and stepped chevrons at its
 *           quarters, turning. It opens out, burns, and goes out.
 *   column  the djinn let out: a twisting column of sand and fire `h` high,
 *           `r` wide at its foot and flaring above, its bands wound round it
 *           and turning at `spin`.
 */
export interface Sigil extends Timed {
  t: 'sigil';
  form?: 'ring' | 'eye' | 'column';
  x: number; y: number; z: number;
  r: number;
  /** rad/s: a ring's turning, a column's twist. */
  spin: number;
  color: string; alt: string;
  /** 0..1 — where the turning starts, and how a column's bands lie. */
  seed: number;
  /** eye: it hangs at (x, y, z) of `move` until `at` seconds into its life,
   *  then flies to its own (x, y, z) over `dur`. */
  move?: { x: number; y: number; z: number; at: number; dur: number };
  /** eye: seconds its lids take to open (none: it blinks open at once). */
  open?: number;
  /** eye: seconds into its life at which it goes off. */
  burst?: number;
  /** column: its height, px. */
  h?: number;
}

/** Dynamo's singularity hanging over the table: a globe of dark glass with
 *  his night inside it — a nebula of `color` and stars turning at their own
 *  depths — lit at its rim, and broken arcs of matter wheeling round it, each
 *  at its own tilt and speed. It opens over `open` seconds, falls in on
 *  itself over `close`, and in its last `burst` seconds, the globe gone, its
 *  arcs are flung out. */
export interface Hole extends Timed {
  t: 'hole';
  x: number; y: number; z: number;
  r: number;
  open: number; close: number; burst: number;
  color: string; alt: string;
  seed: number;
}

/** Vortex Web: a spiral web thrown over the table — curved arms winding out
 *  of its middle with threads strung between them — that shoots out over its
 *  first `pop` seconds, winds itself tight until `tight` (turning, its arms
 *  curling in, the whole drawn smaller), snaps, and fades. `deep` is the
 *  indigo it darkens the table to. */
export interface Web extends Timed {
  t: 'web';
  x: number; y: number;
  r: number;
  strands: number;
  pop: number; tight: number;
  color: string; alt: string; deep: string;
  seed: number;
}

/** Blood erupting out of a card (Essence Bomb): a column of it shot up out
 *  of the print, and a crown of it thrown up in a ring round its foot, its rim
 *  torn into points, both falling back as it dies. `r` is the crown's reach on
 *  the table, `h` the column's height. */
export interface Gush extends Timed {
  t: 'gush';
  x: number; y: number;
  r: number; h: number;
  color: string; alt: string;
  seed: number;
}

export type Ent = Particle | Ring | Flash | Decal | Bolt | Tracer | Orb | Dome | Pillar | Wall | Lightning | Sigil | Hole | Web | Gush;

export interface World {
  ents: Ent[];
  /** State of the world's own PRNG (trail embers, splat shapes). */
  seed: number;
}

export function createWorld(seed = 0x9e3779b9): World {
  return { ents: [], seed };
}

function rand(world: World): number {
  world.seed = (Math.imul(world.seed, 1664525) + 1013904223) >>> 0;
  return world.seed / 4294967296;
}

const PARTICLE_DEFAULTS = {
  t: 'particle' as const,
  z: 0, vx: 0, vy: 0, vz: 0,
  gravity: 1500, drag: 0, bounce: 0,
  rot: 0, spin: 0, flip: 0, tumble: 0,
  size: 4, color: '#ffffff', alt: '#ffffff', shape: 0,
  age: 0, life: 0.6, delay: 0, landed: false,
};

export function particle(p: Partial<Particle> & Pick<Particle, 'kind' | 'x' | 'y'>): Particle {
  return { ...PARTICLE_DEFAULTS, ...p };
}

/** Below this fall speed a bounce is not worth drawing — the thing settles. */
const SETTLE_SPEED = 70;
const TAIL_POINTS = 14;

export function quadAt(a: Pt, c: Pt, b: Pt, u: number): Pt {
  const v = 1 - u;
  return { x: v * v * a.x + 2 * v * u * c.x + u * u * b.x, y: v * v * a.y + 2 * v * u * c.y + u * u * b.y };
}

function stepParticle(p: Particle, dt: number, world: World, born: Ent[]): boolean {
  if (p.landed) {
    // At rest on the table: a last short slide, then it lies still.
    const f = Math.exp(-9 * dt);
    p.vx *= f; p.vy *= f;
    p.x += p.vx * dt; p.y += p.vy * dt;
    return true;
  }
  p.vz -= p.gravity * dt;
  if (p.drag > 0) {
    const d = Math.exp(-p.drag * dt);
    p.vx *= d; p.vy *= d; p.vz *= d;
  }
  p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
  p.rot += p.spin * dt;
  p.flip += p.tumble * dt;
  if (p.orbit) {
    const o = p.orbit;
    const dx = p.x - o.x;
    const dy = p.y - o.y;
    const a = o.w * dt;
    const s = Math.max(0, 1 - o.pull * dt);
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    p.x = o.x + (dx * cos - dy * sin) * s;
    p.y = o.y + (dx * sin + dy * cos) * s;
  }
  if (p.z <= 0 && p.vz < 0) {
    p.z = 0;
    if (p.kind === 'drop') {
      // A splat drawn out the way the drop was going — a flung drop lands
      // long and throws its spatter ahead; a drip lands round — that spreads
      // a moment as a pool, and dries.
      born.push({
        t: 'decal', x: p.x, y: p.y, r: p.size * (1.7 + rand(world) * 1.3), color: p.color,
        seed: rand(world), age: 0, life: 2.2, delay: 0,
        angle: Math.atan2(p.vy, p.vx), stretch: Math.min(1, Math.hypot(p.vx, p.vy) / 260),
      });
      return false;
    }
    if (p.bounce > 0 && -p.vz > SETTLE_SPEED) {
      p.vz = -p.vz * p.bounce;
      p.vx *= 0.62; p.vy *= 0.62;
      p.spin *= 0.7; p.tumble *= 0.75;
    } else {
      p.landed = true;
      p.vz = 0;
      p.vx *= 0.35; p.vy *= 0.35;
      p.spin = 0; p.tumble = 0;
      // Lies flat, whichever face is up.
      p.flip = Math.round(p.flip / Math.PI) * Math.PI;
    }
  }
  return true;
}

function stepBolt(b: Bolt, dt: number, world: World, born: Ent[]): void {
  const t = b.age - (b.lead ?? 0);
  if (t < 0) {
    // Still gathering in the thrower's hand.
    b.x = b.a.x; b.y = b.a.y; b.z = b.z0;
    return;
  }
  const u = Math.min(1, t / b.dur);
  if (u >= 1) {
    // Arrived: the head is gone (or sits where it landed, armed) and the
    // tail runs into the impact.
    b.x = b.b.x; b.y = b.b.y; b.z = b.z1;
    b.tail.splice(0, 6);
    return;
  }
  const e = Math.pow(u, b.ease);
  const p = quadAt(b.a, b.c, b.b, e);
  b.x = p.x; b.y = p.y;
  b.z = b.z0 + (b.z1 - b.z0) * e + b.arc * Math.sin(Math.PI * e);
  b.tail.push(b.x, b.y, b.z);
  if (b.tail.length > TAIL_POINTS * 3) b.tail.splice(0, 3);
  b.acc += b.embers * dt;
  while (b.acc >= 1) {
    b.acc -= 1;
    const a = rand(world) * Math.PI * 2;
    const s = 20 + rand(world) * 60;
    if (b.shed === 'drop') {
      // A bead shaken off, falling away under the throw.
      born.push(particle({
        kind: 'drop', x: b.x, y: b.y, z: b.z,
        vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: -20 - rand(world) * 60,
        gravity: 1400, size: b.size * (0.16 + rand(world) * 0.12), color: b.color, alt: b.alt,
        shape: rand(world), life: 1.2,
      }));
      continue;
    }
    born.push(particle({
      kind: 'ember', x: b.x, y: b.y, z: b.z,
      vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: 30 + rand(world) * 90,
      gravity: 520, drag: 1.4,
      size: b.size * (0.2 + rand(world) * 0.2), color: b.color, alt: b.alt,
      shape: rand(world), life: 0.3 + rand(world) * 0.3,
    }));
  }
}

/** Advance the world by `dt` seconds: age, move, bounce, retire. */
export function step(world: World, dt: number): void {
  if (dt <= 0 || world.ents.length === 0) return;
  const kept: Ent[] = [];
  const born: Ent[] = [];
  for (const e of world.ents) {
    if (e.delay > 0) {
      e.delay -= dt;
      kept.push(e);
      continue;
    }
    e.age += dt;
    if (e.age >= e.life) continue;
    if (e.t === 'particle') {
      if (!stepParticle(e, dt, world, born)) continue;
    } else if (e.t === 'bolt') {
      stepBolt(e, dt, world, born);
    } else if (e.t === 'ring' || e.t === 'orb') {
      e.z += e.rise * dt;
    }
    kept.push(e);
  }
  world.ents = born.length ? kept.concat(born) : kept;
}

// ---------------------------------------------------------------------------
// Pacing — the world keeps the clock's time, however the frames come.
// ---------------------------------------------------------------------------

/** The longest single step the world takes: a longer frame is walked in
 *  several, so a bounce is not stepped over. */
export const MAX_STEP = 1 / 30;
/** A gap this long between frames (seconds) was not a slow frame but a tab
 *  asleep: the world picks up where it left off instead of jumping ahead. */
export const STALL = 0.25;

/** Advance the world by a frame that took `dt` seconds — in real time. A slow
 *  machine sees fewer frames of a burst, not a longer burst: were the world
 *  to slow down with the frames, what is in the air would stay there, the
 *  next burst would land on top of it, and the frames would get slower still. */
export function advance(world: World, dt: number): void {
  let left = dt > STALL ? MAX_STEP : dt;
  while (left > 1e-6) {
    const h = Math.min(MAX_STEP, left);
    step(world, h);
    left -= h;
  }
}

/** How hard the stage is finding it to keep up: a running mean of its frame
 *  times, in ms. `strained` folds one more frame in. */
export const EASY_FRAME = 1000 / 60;
export function strained(strain: number, frameMs: number): number {
  return strain + (Math.min(frameMs, 120) - strain) * 0.2;
}

/** The frames have been slow for long enough that thinning the bursts is not
 *  enough: the stage should draw fewer pixels (FxStage drops its canvas to one
 *  backing pixel per CSS pixel). About 30 frames a second, held. */
export function overworked(strain: number): boolean {
  return strain > 31;
}

/** The share of a burst to throw at this strain: all of it while the frames
 *  come in time, thinning as they slip, down to under half at 20 a second. */
export function relief(strain: number): number {
  return Math.max(0.45, Math.min(1, 1 - ((strain - 22) / 28) * 0.55));
}
