/**
 * What the stage throws. Each emitter turns a point on the table and a seed
 * into a handful of entities for the world — pure and seeded, so a burst
 * scatters the same way every time and its make-up can be pinned by tests.
 *
 * The first half is the vocabulary (sparks, paper chads, glass, embers, ink
 * drops, smoke, shockwaves, projectiles); the second half is the recipes the
 * FX components fire: a bullet striking, a spirit burst, a card going down.
 *
 * Speeds are px/s and heights px above the table. Timings an FX component
 * hands over (`dur`, `gap`, `delay`) are milliseconds, like the rest of the
 * FX layer. `density` thins a burst on small screens.
 */
import { poster } from '../../../poster';
import { FX_INK } from '../fxCatalog';
import { type Pt, clamp, dist, seeded } from '../geometry';
import { type Bolt, type Ent, type Particle, type Sigil, particle } from './sim';

type Range = [number, number];

const TAU = Math.PI * 2;
const MS = 1 / 1000;
const span = (rng: () => number, [lo, hi]: Range) => lo + rng() * (hi - lo);
const count = (n: number, density = 1) => Math.max(1, Math.round(n * density));
/** A throw angle: inside a cone when the burst has a direction, all round otherwise. */
const aim = (rng: () => number, dir: number | undefined, spread: number) =>
  (dir == null ? rng() * TAU : dir + (rng() - 0.5) * spread);

interface Burst {
  at: Pt;
  seed: number;
  count: number;
  /** Throw into a cone `spread` radians wide around this angle. */
  dir?: number;
  spread?: number;
  /** Speed across the table, and the upward kick. */
  speed?: Range;
  lift?: Range;
  size?: Range;
  density?: number;
  /** ms before the first one appears, and the window the rest trickle in over. */
  delay?: number;
  stagger?: number;
}

/** The shared launch: where each of a burst's particles starts and how fast. */
function launch(o: Burst, d: { speed: Range; lift: Range; size: Range; spread: number; stagger: number },
  make: (rng: () => number, base: Pick<Particle, 'x' | 'y' | 'vx' | 'vy' | 'vz' | 'size' | 'delay' | 'shape'>, i: number) => Particle): Ent[] {
  const rng = seeded(o.seed);
  return Array.from({ length: count(o.count, o.density) }, (_, i) => {
    const a = aim(rng, o.dir, o.spread ?? d.spread);
    const v = span(rng, o.speed ?? d.speed);
    return make(rng, {
      x: o.at.x, y: o.at.y,
      vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: span(rng, o.lift ?? d.lift),
      size: span(rng, o.size ?? d.size),
      delay: ((o.delay ?? 0) + rng() * (o.stagger ?? d.stagger)) * MS,
      shape: rng(),
    }, i);
  });
}

// ---------------------------------------------------------------------------
// Vocabulary.
// ---------------------------------------------------------------------------

/** Hot streaks that arc up, fall and skip once off the table. */
export function sparks(o: Burst & { color: string; alt?: string }): Ent[] {
  return launch(o, { speed: [140, 420], lift: [220, 560], size: [2.4, 4], spread: 1.4, stagger: 30 }, (rng, base) => particle({
    kind: 'spark', ...base, z: 4,
    gravity: 1500, drag: 0.6, bounce: 0.35,
    color: o.color, alt: o.alt ?? FX_INK.cream,
    life: 0.45 + rng() * 0.35,
  }));
}

/** Chads of paper punched out of a print: they tumble, show their cream
 *  backs, flutter down and lie on the table a moment. */
export function chads(o: Burst & { colors: string[]; back?: string }): Ent[] {
  return launch(o, { speed: [50, 220], lift: [260, 560], size: [5.4, 9.5], spread: 2.2, stagger: 40 }, (rng, base, i) => particle({
    kind: 'scrap', ...base, z: 3,
    gravity: 1250, drag: 2.2, bounce: 0.18,
    rot: rng() * TAU, spin: (rng() - 0.5) * 14,
    flip: rng() * TAU, tumble: (rng() > 0.5 ? 1 : -1) * (9 + rng() * 14),
    color: o.colors[i % o.colors.length], alt: o.back ?? poster.paper,
    life: 0.95 + rng() * 0.4,
  }));
}

/** Splinters of glass or crystal. */
function shards(o: Burst & { color: string; alt?: string }): Ent[] {
  return launch(o, { speed: [90, 300], lift: [300, 600], size: [7, 12.5], spread: 2.4, stagger: 30 }, (rng, base) => particle({
    kind: 'shard', ...base, z: 4,
    gravity: 1500, drag: 0.5, bounce: 0.3,
    rot: rng() * TAU, spin: (rng() - 0.5) * 12,
    flip: rng() * TAU, tumble: (rng() > 0.5 ? 1 : -1) * (10 + rng() * 10),
    color: o.color, alt: o.alt ?? FX_INK.cream,
    life: 0.7 + rng() * 0.35,
  }));
}

/** Glowing motes that drift up toward the viewer; `swirl` winds them round
 *  the burst's centre as they climb. */
export function embers(o: Burst & {
  color: string; alt?: string; radius?: Range; swirl?: number; pull?: number; gravity?: number; life?: Range;
}): Ent[] {
  return launch(o, { speed: [20, 110], lift: [120, 330], size: [2.8, 4.6], spread: TAU, stagger: 80 }, (rng, base) => {
    const a = Math.atan2(base.vy, base.vx);
    const r = span(rng, o.radius ?? [0, 8]);
    return particle({
      kind: 'ember', ...base,
      x: o.at.x + Math.cos(a) * r, y: o.at.y + Math.sin(a) * r, z: 6,
      gravity: o.gravity ?? -90, drag: 1.3,
      spin: (rng() - 0.5) * 6,
      color: o.color, alt: o.alt ?? FX_INK.cream,
      life: span(rng, o.life ?? [0.6, 1.05]),
      orbit: o.swirl ? { x: o.at.x, y: o.at.y, w: o.swirl * (0.7 + rng() * 0.6), pull: o.pull ?? 0 } : undefined,
    });
  });
}

/** Blood: dark, so that it reads as blood on the cream sheet and not as the
 *  poster's red ink. */
export const BLOOD = '#9c1018';

/** Beads of ink: each one leaves a splat where it lands. */
export function drops(o: Burst & { color: string }): Ent[] {
  return launch(o, { speed: [40, 160], lift: [90, 260], size: [2.2, 3.8], spread: 1.2, stagger: 120 }, (_rng, base) => particle({
    kind: 'drop', ...base, z: 8,
    gravity: 1400,
    color: o.color, alt: FX_INK.cream,
    life: 1.2,
  }));
}

/** Smoke or dust: soft, slow, swelling as it thins. `ring` starts the puffs
 *  on a circle of that radius, each heading outward. */
export function puffs(o: Burst & { color?: string; ring?: number; life?: Range }): Ent[] {
  return launch(o, { speed: [20, 90], lift: [20, 70], size: [10, 20], spread: TAU, stagger: 40 }, (rng, base) => {
    const a = Math.atan2(base.vy, base.vx);
    return particle({
      kind: 'puff', ...base,
      x: o.at.x + Math.cos(a) * (o.ring ?? 0), y: o.at.y + Math.sin(a) * (o.ring ?? 0), z: 6,
      gravity: 0, drag: 2.6,
      color: o.color ?? FX_INK.smoke,
      life: span(rng, o.life ?? [0.5, 0.85]),
    });
  });
}

/** Tongues of fire thrown out from a blast: each burns `hot` at its heart
 *  and `color` round it, swells, slows in the air and climbs as it cools,
 *  and goes up as smoke. `ring` starts them on a circle of that radius. */
export function flames(o: Burst & { color: string; hot?: string; ring?: number; buoy?: number; life?: Range; z?: number }): Ent[] {
  return launch(o, { speed: [80, 300], lift: [60, 260], size: [9, 17], spread: TAU, stagger: 50 }, (rng, base) => {
    const a = Math.atan2(base.vy, base.vx);
    return particle({
      kind: 'flame', ...base,
      x: o.at.x + Math.cos(a) * (o.ring ?? 0), y: o.at.y + Math.sin(a) * (o.ring ?? 0), z: o.z ?? 10,
      gravity: -(o.buoy ?? 240), drag: 3.2,
      color: o.color, alt: o.hot ?? FX_INK.cream,
      life: span(rng, o.life ?? [0.55, 0.95]),
    });
  });
}

/** The comic-book star at an impact. */
function flash(o: { at: Pt; r: number; color: string; alt?: string; spikes?: number; seed: number; z?: number; life?: number; delay?: number; rot?: number; lance?: number }): Ent[] {
  return [{
    t: 'flash', x: o.at.x, y: o.at.y, z: o.z ?? 10, r: o.r, spikes: o.spikes ?? 6,
    rot: o.rot ?? seeded(o.seed)() * TAU, lance: o.lance ?? 0, color: o.color, alt: o.alt ?? FX_INK.cream,
    age: 0, life: (o.life ?? 170) * MS, delay: (o.delay ?? 0) * MS,
  }];
}

/** A shockwave widening from `r0` to `r1`, on the table unless it rises. */
export function ring(o: { at: Pt; r0: number; r1: number; color: string; width?: number; life?: number; z?: number; rise?: number; dashed?: boolean; delay?: number }): Ent[] {
  return [{
    t: 'ring', x: o.at.x, y: o.at.y, z: o.z ?? 0, rise: o.rise ?? 0, r0: o.r0, r1: o.r1,
    width: o.width ?? 3, color: o.color, dashed: !!o.dashed,
    age: 0, life: (o.life ?? 520) * MS, delay: (o.delay ?? 0) * MS,
  }];
}

/** A ball of energy hanging over a card with hoops turning round it. */
export function orb(o: { at: Pt; r: number; color: string; alt?: string; z?: number; rise?: number; hoops?: number; spin?: number; seed: number; life?: number; delay?: number }): Ent[] {
  return [{
    t: 'orb', x: o.at.x, y: o.at.y, z: o.z ?? o.r * 1.1, rise: o.rise ?? 0, r: o.r,
    color: o.color, alt: o.alt ?? FX_INK.cream, hoops: o.hoops ?? 2, spin: o.spin ?? 9, seed: seeded(o.seed)(),
    age: 0, life: (o.life ?? 520) * MS, delay: (o.delay ?? 0) * MS,
  }];
}

/** A shock dome swelling over the table from `r0` to `r1`. */
export function dome(o: { at: Pt; r0: number; r1: number; color: string; alt?: string; life?: number; delay?: number }): Ent[] {
  return [{
    t: 'dome', x: o.at.x, y: o.at.y, r0: o.r0, r1: o.r1, color: o.color, alt: o.alt ?? FX_INK.cream,
    age: 0, life: (o.life ?? 460) * MS, delay: (o.delay ?? 0) * MS,
  }];
}

/** A column of light shot up off the table, `h` high. */
export function pillar(o: { at: Pt; r: number; h: number; color: string; alt?: string; life?: number; delay?: number }): Ent[] {
  return [{
    t: 'pillar', x: o.at.x, y: o.at.y, r: o.r, h: o.h, color: o.color, alt: o.alt ?? FX_INK.cream,
    age: 0, life: (o.life ?? 520) * MS, delay: (o.delay ?? 0) * MS,
  }];
}

/** A curtain of light standing on the line `a`–`b`. */
export function wall(o: { a: Pt; b: Pt; h: number; color: string; alt?: string; life?: number; delay?: number }): Ent[] {
  return [{
    t: 'wall', a: o.a, b: o.b, h: o.h, color: o.color, alt: o.alt ?? FX_INK.cream,
    age: 0, life: (o.life ?? 420) * MS, delay: (o.delay ?? 0) * MS,
  }];
}

/** Lightning from `from` to `to`, each a point on the table and a height
 *  above it: a jagged path that also bows `arc` px up at mid-flight, with a
 *  thinner branch or two forking off and dying out sideways. */
export function lightning(o: {
  from: Pt & { z?: number }; to: Pt & { z?: number }; seed: number; color?: string; width?: number; arc?: number; life?: number; delay?: number;
}): Ent[] {
  const rng = seeded(o.seed);
  const z0 = o.from.z ?? 0;
  const z1 = o.to.z ?? 0;
  const d = Math.hypot(o.to.x - o.from.x, o.to.y - o.from.y, z1 - z0) || 1;
  const arc = o.arc ?? 0;
  const SEG = 9;
  const pts: number[] = [];
  for (let i = 0; i <= SEG; i++) {
    const t = i / SEG;
    const end = i === 0 || i === SEG;
    const j = end ? 0 : d * 0.07;
    pts.push(
      o.from.x + (o.to.x - o.from.x) * t + (rng() - 0.5) * 2 * j,
      o.from.y + (o.to.y - o.from.y) * t + (rng() - 0.5) * 2 * j,
      Math.max(0, z0 + (z1 - z0) * t + (end ? 0 : arc * Math.sin(Math.PI * t)) + (rng() - 0.5) * 2 * j),
    );
  }
  const branches: number[][] = [];
  for (const at of [3, 6]) {
    const b = [pts[at * 3], pts[at * 3 + 1], pts[at * 3 + 2]];
    const a = rng() * TAU;
    let [x, y, z] = b;
    for (let k = 0; k < 3; k++) {
      x += Math.cos(a) * d * 0.09 + (rng() - 0.5) * d * 0.06;
      y += Math.sin(a) * d * 0.09 + (rng() - 0.5) * d * 0.06;
      z = Math.max(0, z - d * 0.05 + (rng() - 0.5) * d * 0.08);
      b.push(x, y, z);
    }
    branches.push(b);
  }
  return [{
    t: 'lightning', pts, branches, width: o.width ?? 4.2, color: o.color ?? FX_INK.bolt, alt: '#ffffff',
    age: 0, life: (o.life ?? 300) * MS, delay: (o.delay ?? 0) * MS,
  }];
}

/** A projectile thrown from `from` to `to`: it bows sideways by `bulge` of
 *  the distance and climbs `arc` px toward the viewer at mid-flight. */
export function bolt(o: {
  from: Pt; to: Pt; color: string; alt?: string; dur: number; size?: number; arc?: number; bulge?: number;
  embers?: number; ease?: number; delay?: number; head?: Bolt['head']; spin?: number; z0?: number; z1?: number;
  /** ms it gathers at `from` before it flies, and sits on `to` after. */
  lead?: number; rest?: number; shed?: Bolt['shed'];
}): Ent[] {
  const d = dist(o.from, o.to) || 1;
  const bulge = o.bulge ?? 0.18;
  const c = {
    x: (o.from.x + o.to.x) / 2 - ((o.to.y - o.from.y) / d) * d * bulge,
    y: (o.from.y + o.to.y) / 2 + ((o.to.x - o.from.x) / d) * d * bulge,
  };
  const z0 = o.z0 ?? 18;
  return [{
    t: 'bolt', a: o.from, b: o.to, c,
    z0, z1: o.z1 ?? 10, arc: o.arc ?? clamp(d * 0.3, 50, 150),
    size: o.size ?? 9, color: o.color, alt: o.alt ?? FX_INK.cream,
    dur: o.dur * MS, ease: o.ease ?? 1.7, embers: o.embers ?? 90, acc: 0,
    x: o.from.x, y: o.from.y, z: z0, tail: [],
    age: 0, life: (o.dur + (o.lead ?? 0) + (o.rest ?? 0)) * MS + 0.12, delay: (o.delay ?? 0) * MS,
    head: o.head, spin: o.spin,
    ...(o.lead ? { lead: o.lead * MS } : {}), ...(o.rest ? { rest: o.rest * MS } : {}), ...(o.shed ? { shed: o.shed } : {}),
  }];
}

/** Something thrown — a grenade, a bomb of essence, a chunk of ice: it
 *  leaves the hand high, goes up in a lob `arc` px over the table at an even
 *  pace (so it hangs at the top) and comes down on its target, trailing
 *  `color`. */
export function lob(o: {
  from: Pt; to: Pt; color: string; alt?: string; dur: number; size?: number; arc?: number; bulge?: number;
  head?: Bolt['head']; spin?: number; embers?: number; delay?: number;
  /** ms it gathers before it is thrown, and lies armed where it lands. */
  lead?: number; rest?: number; shed?: Bolt['shed'];
}): Ent[] {
  const d = dist(o.from, o.to) || 1;
  // Height climbs the screen, so a lob straight up it would read as a line:
  // it also swings out to one side.
  return bolt({
    from: o.from, to: o.to, color: o.color, alt: o.alt, dur: o.dur, size: o.size ?? 10,
    arc: o.arc ?? clamp(d * 0.35, 100, 180), bulge: o.bulge ?? 0.22, ease: 1.08, embers: o.embers ?? 50,
    head: o.head, spin: o.spin ?? 14, z0: 40, z1: 8, delay: o.delay,
    lead: o.lead, rest: o.rest, shed: o.shed,
  });
}

/** Gunfire: `rounds` tracers leaving `from` one after another, each landing
 *  a little off the last. */
export function tracers(o: { from: Pt; to: Pt; color: string; seed: number; rounds: number; gap: number; dur: number; spread?: number }): Ent[] {
  const rng = seeded(o.seed);
  const d = dist(o.from, o.to) || 1;
  const nx = -(o.to.y - o.from.y) / d;
  const ny = (o.to.x - o.from.x) / d;
  const spread = o.spread ?? 7;
  return Array.from({ length: o.rounds }, (_, i) => {
    const off = (rng() - 0.5) * 2 * spread;
    return {
      t: 'tracer' as const, a: o.from, b: { x: o.to.x + nx * off, y: o.to.y + ny * off },
      z: 22, len: clamp(d * 0.6, 40, 150), width: 7, color: o.color, alt: FX_INK.cream,
      age: 0, life: o.dur * MS, delay: i * o.gap * MS,
    };
  });
}

// ---------------------------------------------------------------------------
// Recipes.
// ---------------------------------------------------------------------------

const off = (p: Pt, a: number, r: number): Pt => ({ x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r });

/** A gun going off: per round a flash at the muzzle, smoke drifting along
 *  the shot, a spark or two, and a brass casing thrown clear to the side. */
export function muzzleBlast(o: { at: Pt; dir: number; ink: string; seed: number; rounds: number; gap: number; density?: number }): Ent[] {
  const rng = seeded(o.seed);
  const out: Ent[] = [];
  const side = o.dir + Math.PI / 2;
  for (let i = 0; i < o.rounds; i++) {
    const delay = i * o.gap;
    out.push(...flash({ at: off(o.at, o.dir, 6), r: 28, color: o.ink, spikes: 6, seed: o.seed + i, z: 22, life: 150, delay, rot: o.dir, lance: 1.5 }));
    out.push(...sparks({ at: o.at, seed: o.seed + 31 * i + 3, count: 2, color: o.ink, dir: o.dir, spread: 0.7, speed: [220, 460], lift: [60, 200], density: o.density, delay }));
    out.push(...puffs({ at: off(o.at, o.dir, 8), seed: o.seed + 17 * i + 5, count: 1, dir: o.dir, spread: 1, speed: [40, 110], size: [7, 11], color: FX_INK.haze, density: o.density, delay: delay + 20 }));
    // The casing spins out to the shooter's side and a little back.
    const v = 110 + rng() * 70;
    const back = 30 + rng() * 50;
    out.push(particle({
      kind: 'casing', x: o.at.x, y: o.at.y, z: 14,
      vx: Math.cos(side) * v - Math.cos(o.dir) * back, vy: Math.sin(side) * v - Math.sin(o.dir) * back, vz: 330 + rng() * 130,
      gravity: 1700, drag: 0.4, bounce: 0.46,
      rot: rng() * TAU, spin: (rng() - 0.5) * 26, tumble: 14 + rng() * 8,
      size: 4.4, color: FX_INK.gold, alt: FX_INK.cream,
      life: 1.15, delay: (delay + 15) * MS, shape: rng(),
    }));
  }
  return out;
}

/** A bullet striking a print: the star, sparks carrying on past the hole,
 *  chads of the card punched up and out, a breath of dust. */
export function gunImpact(o: { at: Pt; dir: number; seed: number; power?: number; density?: number }): Ent[] {
  const p = o.power ?? 0.5;
  return [
    ...flash({ at: o.at, r: 15 + 9 * p, color: FX_INK.hot, spikes: 6, seed: o.seed, z: 8 }),
    ...sparks({ at: o.at, seed: o.seed + 1, count: 7 + 5 * p, color: FX_INK.hot, alt: FX_INK.gold, dir: o.dir, spread: 2.2, speed: [160, 540], density: o.density }),
    ...chads({ at: o.at, seed: o.seed + 2, count: 3, colors: [poster.frame, FX_INK.bullet, poster.paperBand], dir: o.dir, density: o.density }),
    ...puffs({ at: o.at, seed: o.seed + 3, count: 1, size: [9, 14], density: o.density }),
  ];
}

/** Spirit damage: a ball of the ink swells out of the print with hoops
 *  turning round it, a dome of force rolls off the card and a column of light
 *  stands up out of it; a shockwave runs along the table and a halo lifts
 *  off, embers wind up toward the viewer, and crystal is thrown clear. */
export function spiritBurst(o: { at: Pt; r: number; ink: string; seed: number; big?: boolean; density?: number }): Ent[] {
  const big = !!o.big;
  return [
    ...flash({ at: o.at, r: o.r * (big ? 0.62 : 0.5), color: o.ink, spikes: 8, seed: o.seed, z: 12, life: 200 }),
    ...pillar({ at: o.at, r: o.r * (big ? 0.5 : 0.4), h: o.r * (big ? 3.6 : 2.8), color: o.ink, life: big ? 620 : 520 }),
    ...dome({ at: o.at, r0: o.r * 0.35, r1: o.r * (big ? 1.9 : 1.45), color: o.ink, life: 480 }),
    ...orb({ at: o.at, r: o.r * (big ? 0.5 : 0.4), color: o.ink, seed: o.seed + 5, hoops: big ? 3 : 2, rise: 70, life: big ? 620 : 520, delay: 40 }),
    ...ring({ at: o.at, r0: o.r * 0.5, r1: o.r * (big ? 2.7 : 2.1), color: o.ink, width: 4, life: 560 }),
    ...embers({ at: o.at, seed: o.seed + 1, count: big ? 16 : 10, color: o.ink, radius: [o.r * 0.2, o.r * 0.8], speed: [10, 70], lift: [140, 360], swirl: 2.6, life: [0.7, 1.15], density: o.density }),
    ...shards({ at: o.at, seed: o.seed + 2, count: big ? 7 : 4, color: o.ink, speed: [90, 260], lift: [300, 560], density: o.density }),
  ];
}

/** A slash of light from `a` to `b`: one fat streak the length of the cut and
 *  a thinner, whiter one chasing it. */
export function slash(o: { a: Pt; b: Pt; color: string; delay?: number }): Ent[] {
  const len = dist(o.a, o.b);
  const delay = (o.delay ?? 0) * MS;
  return [
    { t: 'tracer', a: o.a, b: o.b, z: 14, len: len * 0.9, width: 9, color: o.color, alt: FX_INK.cream, age: 0, life: 0.13, delay },
    { t: 'tracer', a: o.a, b: o.b, z: 14, len: len * 0.6, width: 5, color: FX_INK.cream, alt: FX_INK.cream, age: 0, life: 0.15, delay: delay + 0.035 },
  ];
}

/** Pure damage cuts the print from `a` to `b`: a slash of light crosses it,
 *  a curtain of light stands in the cut, glass is thrown off either side of
 *  it and sparks race along it. */
export function pureTear(o: { a: Pt; b: Pt; seed: number; density?: number }): Ent[] {
  const rng = seeded(o.seed);
  const along = Math.atan2(o.b.y - o.a.y, o.b.x - o.a.x);
  const mid = { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 };
  const len = dist(o.a, o.b);
  const out: Ent[] = [
    ...slash({ a: o.a, b: o.b, color: FX_INK.pure }),
    ...wall({ a: o.a, b: o.b, h: len * 0.6, color: FX_INK.pure, life: 520, delay: 60 }),
    ...flash({ at: mid, r: 22, color: FX_INK.pure, spikes: 4, seed: o.seed, z: 10, rot: along, delay: 50, life: 220 }),
  ];
  for (let i = 0; i < count(9, o.density); i++) {
    const t = rng();
    const at = { x: o.a.x + (o.b.x - o.a.x) * t, y: o.a.y + (o.b.y - o.a.y) * t };
    out.push(...shards({ at, seed: o.seed + 7 * i + 1, count: 1, color: FX_INK.pure, dir: along + (rng() > 0.5 ? 1 : -1) * Math.PI / 2, spread: 0.9, speed: [60, 220], size: [4.5, 8], delay: 40 + t * 90 }));
  }
  out.push(...sparks({ at: mid, seed: o.seed + 91, count: 6, color: FX_INK.pure, dir: along, spread: 0.5, speed: [300, 640], lift: [60, 220], density: o.density, delay: 60 }));
  out.push(...sparks({ at: mid, seed: o.seed + 92, count: 4, color: FX_INK.pure, dir: along + Math.PI, spread: 0.5, speed: [240, 520], lift: [60, 200], density: o.density, delay: 60 }));
  return out;
}

/** Bleed: blood dripping off the card's lower edge onto the paper — heavy
 *  drops let go one after another, falling short. Where the runs down the
 *  print reach the edge (`xs`, a run's x each, its drips `gap` ms apart),
 *  they drip from there; otherwise from anywhere along `width`. */
export function bleedSpill(o: { at: Pt; width: number; seed: number; count: number; xs?: number[]; gap?: number; density?: number }): Ent[] {
  const rng = seeded(o.seed);
  const out: Ent[] = [];
  const n = count(o.count, o.density);
  for (let i = 0; i < n; i++) {
    const x = o.xs?.length ? o.xs[i % o.xs.length] + (rng() - 0.5) * 2 : o.at.x + (rng() - 0.5) * o.width;
    const k = o.xs?.length ? Math.floor(i / o.xs.length) : i;
    out.push(particle({
      kind: 'drop', x, y: o.at.y, z: 4,
      vx: (rng() - 0.5) * 12, vy: 20 + rng() * 30, vz: 10 + rng() * 30,
      gravity: 1400, size: 2.6 + rng() * 1.4, color: BLOOD, alt: FX_INK.cream, shape: rng(),
      delay: (k * (o.gap ?? 140) + rng() * 50) * MS, life: 1.2,
    }));
  }
  return out;
}

/** A card going down: the big star, a dome of the blast and a column of
 *  light where it stood, shockwaves, torn print thrown high, sparks, and dust
 *  rolling out along the table. */
export function koBlast(o: { at: Pt; r: number; seed: number; dir?: number; density?: number }): Ent[] {
  return [
    ...flash({ at: o.at, r: 36, color: poster.red, spikes: 9, seed: o.seed, z: 26, life: 260 }),
    ...dome({ at: o.at, r0: o.r * 0.3, r1: o.r * 1.15, color: poster.red, life: 420 }),
    ...pillar({ at: o.at, r: o.r * 0.34, h: o.r * 2.6, color: FX_INK.ko, alt: FX_INK.cream, life: 620 }),
    ...ring({ at: o.at, r0: 20, r1: o.r * 1.9, color: poster.ink, width: 5, life: 600 }),
    ...ring({ at: o.at, r0: o.r * 0.3, r1: o.r * 1.4, color: FX_INK.ko, width: 3, life: 560, delay: 50 }),
    ...chads({ at: o.at, seed: o.seed + 1, count: 16, colors: [poster.frame, FX_INK.ko, poster.paperBand, FX_INK.bullet], dir: o.dir, spread: o.dir == null ? TAU : 3.4, speed: [80, 340], lift: [300, 680], size: [5, 9], density: o.density }),
    ...sparks({ at: o.at, seed: o.seed + 2, count: 10, color: FX_INK.gold, speed: [160, 460], density: o.density }),
    ...puffs({ at: o.at, seed: o.seed + 3, count: 12, ring: o.r * 0.5, speed: [160, 300], size: [14, 24], density: o.density }),
  ];
}

/** Healing: green crosses lifting off the card toward the viewer, a halo
 *  rising with them, a few sparkles. */
export function healRise(o: { at: Pt; width: number; height: number; seed: number; count: number; quiet?: boolean; density?: number }): Ent[] {
  const rng = seeded(o.seed);
  const out: Ent[] = [];
  for (let i = 0; i < count(o.count, o.density); i++) {
    out.push(particle({
      kind: 'cross',
      x: o.at.x + (rng() - 0.5) * o.width * 0.7, y: o.at.y + (rng() - 0.2) * o.height * 0.5, z: 4,
      vx: (rng() - 0.5) * 30, vy: -20 - rng() * 40, vz: (o.quiet ? 110 : 150) + rng() * 140,
      gravity: -50, drag: 1.1,
      rot: (rng() - 0.5) * 0.5, spin: (rng() - 0.5) * 3, tumble: 3 + rng() * 2.5,
      size: 4.5 + rng() * 3, color: FX_INK.heal, alt: FX_INK.cream,
      life: 0.8 + rng() * 0.35, delay: rng() * 0.25, shape: rng(),
    }));
  }
  if (!o.quiet) {
    out.push(...ring({ at: o.at, r0: o.width * 0.3, r1: o.width * 0.62, color: FX_INK.heal, width: 3, life: 700, z: 4, rise: 220 }));
    out.push(...embers({ at: o.at, seed: o.seed + 5, count: 6, color: FX_INK.heal, radius: [0, o.width * 0.4], lift: [160, 300], size: [1.6, 2.6], density: o.density }));
  }
  return out;
}

/** A Shield taking the blow: its dome flares over the card, a green
 *  shockwave and sparks skid off low across the table; when it breaks, the
 *  shield itself comes apart. */
export function shieldSkid(o: { at: Pt; r: number; seed: number; broken?: boolean; density?: number }): Ent[] {
  return [
    ...flash({ at: o.at, r: o.r * 0.42, color: poster.green, spikes: 6, seed: o.seed, z: 14 }),
    ...dome({ at: o.at, r0: o.r * 0.95, r1: o.r * (o.broken ? 1.5 : 1.15), color: poster.green, life: o.broken ? 420 : 560 }),
    ...ring({ at: o.at, r0: o.r * 0.5, r1: o.r * 1.5, color: poster.green, width: 4, life: 450 }),
    ...sparks({ at: o.at, seed: o.seed + 1, count: 8, color: poster.green, speed: [260, 520], lift: [40, 170], density: o.density }),
    ...(o.broken ? shards({ at: o.at, seed: o.seed + 2, count: 8, color: poster.green, density: o.density }) : []),
  ];
}

/** Gold going off round a card — Unstoppable shrugging, a level gained: a
 *  column of it stands up out of the card. */
export function goldBurst(o: { at: Pt; r: number; seed: number; density?: number }): Ent[] {
  return [
    ...pillar({ at: o.at, r: o.r * 0.5, h: o.r * 3, color: FX_INK.gold, life: 640 }),
    ...ring({ at: o.at, r0: o.r * 0.5, r1: o.r * 1.7, color: FX_INK.gold, width: 4, life: 560 }),
    ...ring({ at: o.at, r0: o.r * 0.4, r1: o.r * 1.2, color: FX_INK.cream, width: 2.5, life: 600, z: 8, rise: 240, delay: 80 }),
    ...sparks({ at: o.at, seed: o.seed + 1, count: 9, color: FX_INK.gold, speed: [180, 420], lift: [120, 380], density: o.density }),
  ];
}

/** A column of glints winding up off a card — a revive, a level-up. */
export function helix(o: { at: Pt; r: number; seed: number; count: number; color: string; alt?: string; density?: number }): Ent[] {
  const rng = seeded(o.seed);
  const n = count(o.count, o.density);
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * TAU * 2;
    return particle({
      kind: 'star', x: o.at.x + Math.cos(a) * o.r, y: o.at.y + Math.sin(a) * o.r, z: 2,
      vz: 220 + rng() * 110, gravity: -20, drag: 0.6,
      rot: rng() * TAU, spin: (rng() - 0.5) * 5, tumble: 5 + rng() * 4,
      size: 4 + rng() * 2.5, color: o.color, alt: o.alt ?? FX_INK.cream,
      life: 0.8 + rng() * 0.4, delay: i * 0.03, shape: rng(),
      orbit: { x: o.at.x, y: o.at.y, w: 5.5, pull: 0.35 },
    });
  });
}

/** A caster gathering power: motes drawn down out of the air, winding in to
 *  the card over `dur` ms. */
export function castCharge(o: { at: Pt; r: number; ink: string; seed: number; dur: number; heavy?: boolean; density?: number }): Ent[] {
  const rng = seeded(o.seed);
  const T = o.dur * MS;
  return Array.from({ length: count(o.heavy ? 18 : 12, o.density) }, () => {
    const a = rng() * TAU;
    const r = o.r * (1.1 + rng() * 0.45);
    const z = 90 + rng() * 80;
    return particle({
      kind: 'ember', x: o.at.x + Math.cos(a) * r, y: o.at.y + Math.sin(a) * r, z,
      vz: -z / T, gravity: 0,
      spin: (rng() - 0.5) * 8,
      size: 2.4 + rng() * 1.4, color: o.ink, alt: FX_INK.cream,
      life: T, delay: rng() * T * 0.2, shape: rng(),
      // Wound in to a tenth of the starting radius by the time it lands.
      orbit: { x: o.at.x, y: o.at.y, w: 7, pull: 2.3 / T },
    });
  });
}

/** …and letting it go: a shockwave off the card and a ring of sparks. */
export function castRelease(o: { at: Pt; r: number; ink: string; seed: number; heavy?: boolean; density?: number }): Ent[] {
  return [
    ...ring({ at: o.at, r0: o.r * 0.6, r1: o.r * (o.heavy ? 2.1 : 1.7), color: o.ink, width: o.heavy ? 5 : 3.5, life: 500 }),
    ...sparks({ at: o.at, seed: o.seed + 1, count: o.heavy ? 10 : 6, color: o.ink, speed: [200, 440], lift: [80, 260], density: o.density }),
    ...(o.heavy ? [
      ...ring({ at: o.at, r0: o.r * 0.5, r1: o.r * 1.6, color: FX_INK.cream, width: 2.5, life: 560, z: 8, rise: 200, delay: 70 }),
      ...puffs({ at: o.at, seed: o.seed + 2, count: 8, ring: o.r * 0.7, speed: [120, 220], density: o.density }),
    ] : []),
  ];
}

/** An area effect leaving its caster: the wave along the table, dust and
 *  sparks riding its front. `dur` is how long it takes to reach `radius`. */
export function waveFront(o: { at: Pt; radius: number; color: string; dur: number; seed: number; density?: number }): Ent[] {
  const v = o.radius / (o.dur * MS);
  return [
    ...ring({ at: o.at, r0: 10, r1: o.radius, color: o.color, width: 6, life: o.dur + 180 }),
    ...ring({ at: o.at, r0: 6, r1: o.radius * 0.86, color: FX_INK.cream, width: 2.5, life: o.dur + 160, delay: 60 }),
    ...puffs({ at: o.at, seed: o.seed + 1, count: 14, ring: 24, speed: [v * 0.5, v * 0.8], size: [14, 22], life: [0.55, 0.9], density: o.density }),
    ...sparks({ at: o.at, seed: o.seed + 2, count: 12, color: o.color, speed: [v * 0.6, v], lift: [70, 240], density: o.density }),
  ];
}

/** Lightning grounding at a point: the flash, sparks, a scorch on the table. */
export function lightningStrike(o: { at: Pt; seed: number; color?: string; density?: number }): Ent[] {
  const color = o.color ?? FX_INK.lightning;
  return [
    ...flash({ at: o.at, r: 20, color, alt: '#ffffff', spikes: 7, seed: o.seed, z: 10, life: 160 }),
    ...sparks({ at: o.at, seed: o.seed + 1, count: 9, color, alt: '#ffffff', speed: [200, 520], lift: [100, 400], density: o.density }),
    { t: 'decal', x: o.at.x, y: o.at.y, r: 13, color: 'rgba(23, 20, 16, 0.5)', seed: seeded(o.seed + 2)(), age: 0, life: 1.1, delay: 0.04 },
  ];
}

/** Lifesteal on its way home: small orbs strung along one arc. */
export function drainOrbs(o: { from: Pt; to: Pt; color: string; dur: number; seed: number; count?: number; gap?: number }): Ent[] {
  const rng = seeded(o.seed);
  const out: Ent[] = [];
  for (let i = 0; i < (o.count ?? 6); i++) {
    out.push(...bolt({
      from: o.from, to: o.to, color: i % 3 === 1 ? FX_INK.cream : o.color, alt: FX_INK.cream,
      dur: o.dur + 80, size: 3 + rng() * 1.8, arc: 40 + rng() * 26, bulge: 0.16 + rng() * 0.12,
      embers: 16, ease: 1.25, delay: i * (o.gap ?? 42),
    }));
  }
  return out;
}

/** A sticker slapped down on a card: dust squeezed out from under it. */
export function stampDust(o: { at: Pt; width: number; seed: number; density?: number }): Ent[] {
  return puffs({ at: o.at, seed: o.seed, count: 5, ring: o.width * 0.4, speed: [60, 140], size: [6, 10], life: [0.3, 0.5], density: o.density });
}

// ---------------------------------------------------------------------------
// Signatures — the moves that look like nothing else: bombs, a black hole, a
// mark of runes, blood.
// ---------------------------------------------------------------------------

/** Lift a burst off the table to height `z` — sparks thrown from a thing in
 *  the air rather than from the paper. */
const raised = (ents: Ent[], z: number): Ent[] => ents.map((e) => (e.t === 'particle' ? { ...e, z: e.z + z } : e));

/** Djinn's Mark on the air (sim.ts `Sigil`): an eye of the mark, an
 *  art-deco ring (the default) on the table or level over it at `z`, or the
 *  djinn's column. `open`, `burst` and `move`'s times are seconds into its
 *  life, as the entity keeps them; `life` and `delay` are ms. */
export function sigil(o: {
  at: Pt; r: number; color: string; alt?: string; z?: number; spin?: number; seed: number; life?: number; delay?: number;
  form?: Sigil['form']; move?: Sigil['move']; open?: number; burst?: number; h?: number;
}): Ent[] {
  return [{
    t: 'sigil', form: o.form ?? 'ring', x: o.at.x, y: o.at.y, z: o.z ?? 1, r: o.r, spin: o.spin ?? 1.4,
    color: o.color, alt: o.alt ?? FX_INK.cream, seed: seeded(o.seed)(),
    move: o.move, open: o.open, burst: o.burst, h: o.h,
    age: 0, life: (o.life ?? 900) * MS, delay: (o.delay ?? 0) * MS,
  }];
}

/** A spiral web flung over the table from `at`: it shoots out over `pop` ms,
 *  winds itself tight until `tight` ms, then fades over the rest of its
 *  `life`. */
export function web(o: {
  at: Pt; r: number; color: string; alt?: string; deep?: string; strands?: number; seed: number;
  pop?: number; tight?: number; life?: number; delay?: number;
}): Ent[] {
  const life = o.life ?? 1000;
  return [{
    t: 'web', x: o.at.x, y: o.at.y, r: o.r, strands: o.strands ?? 9,
    pop: (o.pop ?? 120) * MS, tight: Math.min(o.tight ?? 360, life * 0.7) * MS,
    color: o.color, alt: o.alt ?? FX_INK.cream, deep: o.deep ?? '#16113f', seed: seeded(o.seed)(),
    age: 0, life: life * MS, delay: (o.delay ?? 0) * MS,
  }];
}

/** A bomb going off: a white-hot flash, a ball of fire that swells and
 *  climbs on a stem of flame, tongues of it thrown out low along the table,
 *  its shockwave, sparks and embers, torn print and smoke, and a scorch burnt
 *  into the paper. The fire is the blast: there is no bubble of light over it
 *  to wash it out. `r` is about half the card it lands on. */
export function fireball(o: { at: Pt; r: number; color: string; hot: string; seed: number; debris?: string[]; scorch?: boolean; delay?: number; density?: number }): Ent[] {
  const { at, r, color, hot, seed, density } = o;
  const delay = o.delay ?? 0;
  const out: Ent[] = [
    ...flash({ at, r: r * 0.42, color, alt: hot, spikes: 10, seed, z: 30, life: 170, delay }),
    // The fireball: one great ball that swells and climbs, a dense heart of
    // licks round it…
    ...flames({ at, seed: seed + 8, count: 1, color, hot, speed: [0, 0], lift: [150, 150], size: [r * 0.36, r * 0.36], buoy: 230, life: [0.8, 0.8], z: 24, delay, density: 1 }),
    ...flames({ at, seed: seed + 1, count: 7, color, hot, speed: [40, 180], lift: [90, 280], size: [r * 0.2, r * 0.3], buoy: 320, life: [0.5, 0.9], z: 22, delay, stagger: 40, density }),
    // …tongues of it thrown out low along the table, streaming behind…
    ...flames({ at, seed: seed + 2, count: 8, color, hot, speed: [240, 440], lift: [10, 110], size: [r * 0.11, r * 0.17], buoy: 150, life: [0.38, 0.66], ring: r * 0.15, delay, density }),
    // …and the stem it climbs on.
    ...flames({ at, seed: seed + 3, count: 3, color, hot, speed: [0, 35], lift: [380, 600], size: [r * 0.13, r * 0.2], buoy: 220, life: [0.6, 0.95], delay: delay + 50, stagger: 140, density }),
    ...ring({ at, r0: r * 0.3, r1: r * 2.4, color, width: 5, life: 500, delay }),
    ...sparks({ at, seed: seed + 4, count: 12, color: hot, alt: FX_INK.cream, speed: [220, 580], lift: [220, 640], delay, density }),
    ...embers({ at, seed: seed + 9, count: 10, color: hot, radius: [0, r * 0.6], speed: [20, 120], lift: [200, 420], gravity: -60, life: [0.7, 1.2], delay: delay + 60, density }),
    ...chads({ at, seed: seed + 5, count: 6, colors: o.debris ?? [poster.frame, poster.paperBand, FX_INK.bullet], speed: [120, 360], lift: [340, 660], delay, density }),
    ...puffs({ at, seed: seed + 6, count: 7, ring: r * 0.5, speed: [150, 280], size: [14, 26], color: FX_INK.smoke, delay: delay + 30, density }),
  ];
  if (o.scorch !== false) {
    out.push({ t: 'decal', x: at.x, y: at.y, r: r * 0.8, color: 'rgba(30, 18, 12, 0.6)', seed: seeded(seed + 7)(), age: 0, life: 1.7, delay: (delay + 40) * MS, style: 'scorch' });
  }
  return out;
}

/** Ground left burning: flames licking up off the card (an ellipse `w` by
 *  `h`) one after another for `dur` ms, low and short, over a scorch. */
export function firePool(o: { at: Pt; w: number; h: number; color: string; hot: string; seed: number; dur: number; count: number; delay?: number; density?: number }): Ent[] {
  const rng = seeded(o.seed);
  const delay = o.delay ?? 0;
  const out: Ent[] = [];
  for (let i = 0; i < count(o.count, o.density); i++) {
    const a = rng() * TAU;
    const d = Math.sqrt(rng());
    out.push(particle({
      kind: 'flame', x: o.at.x + Math.cos(a) * d * o.w * 0.42, y: o.at.y + Math.sin(a) * d * o.h * 0.4, z: 3,
      vx: (rng() - 0.5) * 24, vy: (rng() - 0.5) * 24, vz: 30 + rng() * 50,
      gravity: -170, drag: 3,
      size: o.w * (0.05 + rng() * 0.04), color: o.color, alt: o.hot,
      life: 0.42 + rng() * 0.3, delay: (delay + (i / Math.max(1, count(o.count, o.density))) * o.dur + rng() * 60) * MS, shape: rng(),
    }));
  }
  out.push({ t: 'decal', x: o.at.x, y: o.at.y, r: o.w * 0.42, color: 'rgba(36, 14, 34, 0.45)', seed: rng(), age: 0, life: (o.dur + 700) * MS, delay: delay * MS, style: 'scorch' });
  return out;
}

/** A flask of Alchemical Fire shattering: its glass thrown off, and the fire
 *  it held going up. */
export function flaskBurst(o: { at: Pt; r: number; color: string; hot: string; glass: string; seed: number; density?: number }): Ent[] {
  const { at, r, seed, density } = o;
  return [
    ...fireball({ at, r: r * 0.8, color: o.color, hot: o.hot, seed, debris: [o.glass, poster.frame, o.glass], density }),
    ...shards({ at, seed: seed + 11, count: 10, color: o.glass, alt: '#ffffff', speed: [120, 340], lift: [200, 480], size: [4, 8], density }),
  ];
}

/** Lady Geist drawing her own blood up out of her card: beads of it rise off
 *  the print and wind in to a point `z` over it, over `dur` ms. */
export function essenceDraw(o: { at: Pt; r: number; z: number; color: string; seed: number; dur: number; density?: number }): Ent[] {
  const rng = seeded(o.seed);
  const T = o.dur * MS;
  return Array.from({ length: count(10, o.density) }, () => {
    const a = rng() * TAU;
    const rr = o.r * (0.25 + rng() * 0.55);
    const life = T * (0.55 + rng() * 0.45);
    return particle({
      kind: 'drop', x: o.at.x + Math.cos(a) * rr, y: o.at.y + Math.sin(a) * rr, z: 2,
      vz: (o.z - 2) / life, gravity: 0,
      size: 1.8 + rng() * 1.4, color: o.color, alt: FX_INK.cream,
      life, delay: T - life, shape: rng(),
      orbit: { x: o.at.x, y: o.at.y, w: 3, pull: 2.3 / life },
    });
  });
}

/** Essence Bomb bursting — the heaviest single blow in the set, so it has
 *  mass: blood erupts out of the card as a column with a gob at its head and
 *  a crown thrown up round its foot (`gush`, painted), then comes apart —
 *  heavy gobs lobbed high, ropes of it flung out (a heavy drop leading smaller
 *  ones), a fine spray carried furthest — and comes down on the card, the
 *  table and the cards beside it. Dark smoke rolls off it, heavy and low, and
 *  a few pale motes of her essence go up. `color` is the blood, `dark` its
 *  smoke, `pale` her own. */
export function essenceBurst(o: { at: Pt; r: number; seed: number; color: string; hot: string; dark: string; pale: string; delay?: number; density?: number }): Ent[] {
  const { at, r, seed, color, density } = o;
  const delay = o.delay ?? 0;
  const out: Ent[] = [
    { t: 'gush', x: at.x, y: at.y, r: r * 0.95, h: r * 1.5, color, alt: o.hot, seed: seeded(seed + 9)(), age: 0, life: 0.5, delay: delay * MS },
    ...flash({ at, r: r * 0.34, color, alt: o.pale, spikes: 9, seed, z: 16, life: 140, delay }),
    ...ring({ at, r0: r * 0.4, r1: r * 2.3, color, width: 8, life: 460, delay }),
    // The gob at the column's head, breaking up as it tops out and falling back.
    ...drops({ at, seed: seed + 1, count: 5, color, spread: TAU, speed: [20, 90], lift: [560, 700], size: [6, 9], stagger: 40, delay: delay + 170 }),
    // Heavy gobs thrown off the crown.
    ...drops({ at, seed: seed + 2, count: 7, color, spread: TAU, speed: [130, 260], lift: [300, 460], size: [5, 7.5], stagger: 30, delay: delay + 60, density }),
    // Fine spray, carried furthest.
    ...drops({ at, seed: seed + 3, count: 12, color, spread: TAU, speed: [220, 420], lift: [220, 480], size: [1.8, 3], stagger: 40, delay, density }),
    // Ropes of it flung out, off the crown's rim.
    ...bloodSpray({ at, seed: seed + 4, count: 14, power: 1.5, delay: delay + 40, density }),
    // Its smoke: dark, heavy, rolling low off the card.
    ...puffs({ at, seed: seed + 5, count: 6, ring: r * 0.4, speed: [60, 150], size: [24, 38], life: [0.85, 1.25], color: o.dark, delay: delay + 60, stagger: 80, density }),
    ...embers({ at, seed: seed + 6, count: 3, color: o.pale, radius: [0, r * 0.5], speed: [10, 50], lift: [140, 260], gravity: -40, life: [0.8, 1.2], delay: delay + 160, density }),
  ];
  return out;
}

/** Kelvin's frost grenade going off: a blue-white flash and a six-armed star
 *  of cold racing out over the card; spikes of ice burst up out of it, stand
 *  an instant and shatter; ice thrown high, glittering as it falls; a cloud
 *  of freezing mist that rolls out and hangs; and frost growing over the
 *  paper as a snowflake. */
export function frostBurst(o: { at: Pt; r: number; seed: number; color?: string; delay?: number; density?: number }): Ent[] {
  const { at, r, seed, density } = o;
  const deep = o.color ?? '#7af1ff';
  const ice = '#c8f2ff';
  // The standing ice is a deeper blue than the splinters, so it reads
  // through the light of the blast.
  const spike = '#8fdcf5';
  const delay = o.delay ?? 0;
  const rng = seeded(seed + 9);
  const turn = rng() * TAU;
  const out: Ent[] = [
    ...flash({ at, r: r * 0.36, color: deep, alt: '#ffffff', spikes: 6, seed, z: 20, life: 180, delay, rot: turn }),
    ...ring({ at, r0: r * 0.3, r1: r * 2.2, color: deep, width: 4, life: 560, delay }),
  ];
  // The star: a streak of cold down each of the snowflake's six arms.
  for (let i = 0; i < 6; i++) {
    const a = turn + (i / 6) * TAU;
    out.push({
      t: 'tracer', a: at, b: off(at, a, r * 1.45), z: 3, len: r * 0.8, width: 6, color: deep, alt: '#ffffff',
      age: 0, life: 0.24, delay: (delay + 10) * MS,
    });
  }
  // Spikes of ice bursting up out of the card, leaning out, standing an
  // instant; then each shatters.
  const STAND = 420;
  for (let i = 0; i < count(7, density); i++) {
    const a = turn + (i / 7) * TAU + (rng() - 0.5) * 0.5;
    const d = r * (0.14 + rng() * 0.4);
    const len = r * (0.8 + rng() * 0.5);
    const p = off(at, a, d);
    out.push(particle({
      kind: 'shard', x: p.x, y: p.y, z: -len * 0.5,
      vz: len * 0.72 * 16, gravity: 0, drag: 16,
      // A crystal on its end (shape 0.75 turns it so; `flip` stands it up,
      // less a lean outward along `rot`).
      rot: a + Math.PI / 2, flip: -Math.PI / 2 + 0.25 + rng() * 0.3, shape: 0.75,
      size: len / 2.7, color: spike, alt: '#ffffff',
      life: (STAND + 40) * MS, delay: (delay + 40 + i * 14) * MS,
    }));
    out.push(...raised(shards({ at: p, seed: seed + 20 + i, count: 2, color: ice, alt: '#ffffff', speed: [90, 260], lift: [200, 420], size: [4, 7.5], delay: delay + STAND + i * 14, stagger: 10 }), len * 0.3));
  }
  out.push(
    ...shards({ at, seed: seed + 1, count: 8, color: ice, alt: '#ffffff', speed: [120, 380], lift: [300, 640], size: [5, 10], delay, density }),
    // The freezing cloud: slow, low and long, rolling out over the table.
    ...puffs({ at, seed: seed + 2, count: 10, ring: r * 0.55, speed: [50, 150], size: [22, 36], life: [1.2, 1.8], color: 'rgba(222, 246, 255, 0.55)', delay: delay + 150, stagger: 200, density }),
    ...embers({ at, seed: seed + 3, count: 12, color: deep, alt: '#ffffff', radius: [0, r * 0.9], speed: [10, 70], lift: [60, 200], gravity: -24, size: [2, 3.2], life: [0.8, 1.3], delay: delay + 60, density }),
    { t: 'decal', x: at.x, y: at.y, r: r * 1.15, color: '#d6f8ff', seed: seeded(seed + 4)(), age: 0, life: 2.1, delay: (delay + 20) * MS, style: 'frost' },
  );
  return out;
}

/** A vacuum grenade: the air round it is sucked in for `pull` ms — a
 *  shockwave running backwards, motes and dust drawn in from all round — and
 *  it pops into a spiral web thrown wide over the table (`r` is about half
 *  the card it lands on; the web reaches well past the card). The web winds
 *  itself tight round its catch for `tight` ms, matter dragged in along its
 *  arms, and snaps tight: that is the blow. */
export function vortexPop(o: {
  at: Pt; r: number; color: string; hot?: string; deep?: string; seed: number; pull?: number; tight?: number; density?: number;
}): Ent[] {
  const { at, r, color, seed, density } = o;
  const hot = o.hot ?? FX_INK.cream;
  const T = o.pull ?? 200;
  const tight = o.tight ?? 340;
  const span = r * 2.5;
  const rng = seeded(seed);
  const out: Ent[] = [
    ...ring({ at, r0: span * 1.1, r1: r * 0.12, color, width: 4, life: T }),
    ...ring({ at, r0: span * 0.75, r1: r * 0.1, color: hot, width: 2, life: T - 40, delay: 50 }),
  ];
  // The air: motes from all round, and the table's dust, drawn into the middle.
  for (let i = 0; i < count(16, density); i++) {
    const a = rng() * TAU;
    const rr = span * (0.6 + rng() * 0.5);
    const z = 10 + rng() * 80;
    const life = T * MS * (0.8 + rng() * 0.2);
    out.push(particle({
      kind: 'ember', x: at.x + Math.cos(a) * rr, y: at.y + Math.sin(a) * rr, z,
      vz: -z / life, gravity: 0, size: 2.4 + rng() * 1.8, color, alt: hot,
      life, delay: T * MS - life, shape: rng(),
      orbit: { x: at.x, y: at.y, w: 8, pull: 3 / life },
    }));
  }
  for (let i = 0; i < count(5, density); i++) {
    const a = rng() * TAU;
    const rr = span * (0.55 + rng() * 0.35);
    const life = T * MS * (0.9 + rng() * 0.3);
    out.push(particle({
      kind: 'puff', x: at.x + Math.cos(a) * rr, y: at.y + Math.sin(a) * rr, z: 4,
      vz: 20, gravity: 0, size: 12 + rng() * 8, color: 'rgba(196, 200, 236, 0.5)',
      life, delay: Math.max(0, T * MS - life * 0.85), shape: rng(),
      orbit: { x: at.x, y: at.y, w: 6, pull: 2.2 / life },
    }));
  }
  // The pop: the web thrown wide, its flash and a breath of force.
  out.push(
    ...flash({ at, r: r * 0.55, color, alt: hot, spikes: 8, seed: seed + 1, z: 16, life: 220, delay: T }),
    ...web({ at, r: span, color, alt: hot, deep: o.deep, seed: seed + 2, strands: 9, pop: 130, tight, life: tight + 820, delay: T }),
    ...ring({ at, r0: r * 0.3, r1: span * 1.15, color, width: 3, life: 300, delay: T }),
    ...sparks({ at, seed: seed + 3, count: 8, color, alt: hot, speed: [220, 460], lift: [80, 260], density, delay: T }),
  );
  // Matter caught in the web, dragged in along its arms as it winds tight.
  for (let i = 0; i < count(14, density); i++) {
    const a = rng() * TAU;
    const rr = span * (0.7 + rng() * 0.35);
    const life = (tight - 20) * MS * (0.7 + rng() * 0.3);
    out.push(particle({
      kind: 'ember', x: at.x + Math.cos(a) * rr, y: at.y + Math.sin(a) * rr, z: 3 + rng() * 10,
      gravity: 0, size: 2 + rng() * 1.6, color: rng() > 0.4 ? color : hot, alt: hot,
      life, delay: (T + tight - 20) * MS - life, shape: rng(),
      orbit: { x: at.x, y: at.y, w: 4.5, pull: 2.4 / life },
    }));
  }
  // The snap: the web pulled tight, a flash at its heart and a ring of it
  // drawn in hard.
  out.push(
    ...flash({ at, r: r * 0.7, color, alt: hot, spikes: 10, seed: seed + 4, z: 12, life: 240, delay: T + tight }),
    ...ring({ at, r0: span * 0.7, r1: r * 0.2, color: hot, width: 3, life: 200, delay: T + tight - 120 }),
    ...embers({ at, seed: seed + 5, count: 10, color, alt: hot, radius: [r * 0.3, span * 0.5], lift: [60, 200], gravity: -40, delay: T + tight, density }),
  );
  return out;
}

/** Blood: `count` drops of it thrown out of a wound (into a cone along
 *  `dir`, or all round), not as a spray of beads but in strings — a heavy
 *  drop at the head of each, one or two smaller ones on the same arc a beat
 *  behind it — that fall back and pool where they land; and a breath of red
 *  mist. `power` scales how far. */
export function bloodSpray(o: { at: Pt; dir?: number; spread?: number; seed: number; count: number; power?: number; delay?: number; density?: number }): Ent[] {
  const p = o.power ?? 1;
  const rng = seeded(o.seed);
  const spread = o.spread ?? (o.dir == null ? TAU : 1.2);
  const out: Ent[] = [];
  for (let left = count(o.count, o.density); left > 0;) {
    const len = Math.min(left, 1 + Math.floor(rng() * 3));
    left -= len;
    const a = aim(rng, o.dir, spread);
    const v = span(rng, [50 * p, 170 * p]);
    const lift = span(rng, [100 * p, 210 * p]);
    const size = span(rng, [2.8, 4.6]);
    const delay = ((o.delay ?? 0) + rng() * 70) * MS;
    for (let j = 0; j < len; j++) {
      out.push(particle({
        kind: 'drop', x: o.at.x, y: o.at.y, z: 6,
        vx: Math.cos(a) * v * (1 - 0.08 * j), vy: Math.sin(a) * v * (1 - 0.08 * j), vz: lift * (1 - 0.07 * j),
        gravity: 1400, size: size * (1 - 0.26 * j), color: BLOOD, alt: FX_INK.cream, shape: rng(),
        delay: delay + j * 0.024, life: 1.4,
      }));
    }
  }
  out.push(...puffs({ at: o.at, seed: o.seed + 1, count: 1, speed: [20, 60], size: [8, 12], life: [0.3, 0.5], color: 'rgba(120, 10, 16, 0.26)', delay: o.delay, density: o.density }));
  return out;
}

/** Serrated Knives striking a card at `at`, thrown along `dir`: a glint where
 *  the point goes in, a few sparks off the steel kicked back the way it came,
 *  and the first blood thrown on the way it was going. */
export function knifeStrike(o: { at: Pt; dir: number; seed: number; density?: number }): Ent[] {
  return [
    ...flash({ at: o.at, r: 11, color: '#fff1e0', alt: FX_INK.cream, spikes: 4, seed: o.seed, z: 6, life: 130, rot: o.dir, lance: 1.3 }),
    ...sparks({ at: o.at, seed: o.seed + 1, count: 6, color: '#fff1dc', dir: o.dir + Math.PI, spread: 1.3, speed: [150, 340], lift: [120, 320], density: o.density }),
    ...bloodSpray({ at: o.at, seed: o.seed + 2, count: 5, dir: o.dir, spread: 0.9, density: o.density }),
  ];
}

// Djinn's Mark. Mirage's mark is an eye (`Sigil`, form 'eye'): one per
// stack hangs over the card; at the cap they come together into one great
// eye that opens and goes off, and the djinn is let out of the card in a
// twisting column of sand and fire.

const SAND = 'rgba(214, 168, 104, 0.55)';
const DUST = 'rgba(150, 110, 84, 0.5)';
const GRAIN = '#b38652';

/** Where the stacks' eyes hang over a card `w` × `h` centred on `at`: in a
 *  row over its upper part (the hero's head), high off the table; `r` is
 *  each one's half-width. */
export function markRow(at: Pt, w: number, h: number, stacks: number): { x: number; y: number; z: number; r: number }[] {
  const n = clamp(stacks, 1, 4);
  const r = w * 0.15;
  const gap = r * 2.2;
  return Array.from({ length: n }, (_, i) => {
    const off = i - (n - 1) / 2;
    // A gentle arc: the outer ones sit a little lower.
    return { x: at.x + off * gap, y: at.y - h * 0.2 + Math.abs(off) * r * 0.4, z: 70, r };
  });
}

/** The share of a gathering (djinnGather) the stacks' eyes have hung for
 *  before they fly in: a mark added in the same breath (djinnMarkAdd with
 *  `handOver`) gives its eyes up to the gathering here. */
export const MARKS_HANG = 0.42;

/** A mark added: the eyes the card already wears blink open over it, and the
 *  new one drops out of the air into its place at the end of the row and
 *  lands with a pulse of light. All of it hangs `hold` ms and goes — or, at
 *  `handOver` ms, gives way to the gathering of a mark that goes off. */
export function djinnMarkAdd(o: {
  at: Pt; w: number; h: number; stacks: number; color: string; hot: string; seed: number; hold?: number; handOver?: number; density?: number;
}): Ent[] {
  const row = markRow(o.at, o.w, o.h, o.stacks);
  const life = o.handOver ?? o.hold ?? 900;
  const out: Ent[] = [];
  row.forEach((m, i) => {
    const last = i === row.length - 1;
    const delay = last ? 0 : 30 + i * 40;
    out.push(...sigil({
      form: 'eye', at: m, z: m.z, r: m.r, color: o.color, alt: o.hot, seed: o.seed + i,
      life: life - delay, delay, open: last ? undefined : 0.12,
      move: last ? { x: m.x, y: m.y - 24, z: m.z + 160, at: 0, dur: 0.2 } : undefined,
    }));
  });
  const end = row[row.length - 1];
  out.push(...ring({ at: end, z: end.z, r0: end.r * 0.5, r1: end.r * 1.7, color: o.color, width: 2, life: 320, delay: 200 }));
  out.push(...raised(embers({
    at: end, seed: o.seed + 8, count: 6, color: o.color, alt: o.hot, radius: [end.r * 0.4, end.r], speed: [30, 90], lift: [40, 120],
    life: [0.4, 0.7], delay: 200, stagger: 60, density: o.density,
  }), end.z));
  return out;
}

/** Djinn's Mark gathering over `dur` ms on a card `w` × `h` centred on
 *  `at`: the stacks' eyes hang over it (from `MARKS_HANG` of the way in),
 *  then fly in together over its middle; where they meet one great eye forms,
 *  shut, opens inside a ring of art-deco rays, and its star kindles — ready
 *  to go off at `dur`. Motes of the mark are drawn in to it. */
export function djinnGather(o: { at: Pt; w: number; h: number; stacks: number; color: string; hot: string; seed: number; dur: number; density?: number }): Ent[] {
  const T = o.dur * MS;
  const row = markRow(o.at, o.w, o.h, o.stacks);
  const R = o.w * clamp(0.34 + o.stacks * 0.025, 0.36, 0.46);
  const big = { x: o.at.x, y: o.at.y - o.h * 0.04, z: 56 };
  const hang = T * MARKS_HANG;
  const fly = T * 0.5;
  const meet = T * 0.74;
  const out: Ent[] = [];
  row.forEach((m, i) => {
    const go = fly - hang + i * 0.015;
    out.push(...sigil({
      form: 'eye', at: big, z: big.z, r: m.r, color: o.color, alt: o.hot, seed: o.seed + i,
      delay: hang * 1000, life: (meet - hang + 0.03) * 1000,
      move: { x: m.x, y: m.y, z: m.z, at: go, dur: meet - hang - go },
    }));
  });
  out.push(...sigil({
    form: 'eye', at: big, z: big.z, r: R, color: o.color, alt: o.hot, seed: o.seed + 9,
    delay: meet * 1000, open: (T - meet) * 0.85, burst: T - meet, life: (T - meet + 0.4) * 1000,
  }));
  out.push(...sigil({ form: 'ring', at: big, z: big.z - 4, r: R * 1.35, color: o.color, alt: o.hot, spin: 1.2, seed: o.seed + 3, delay: meet * 1000 - 40, life: (T - meet) * 1000 + 220 }));
  out.push(...embers({
    at: o.at, seed: o.seed + 5, count: 12, color: o.color, alt: o.hot, radius: [o.w * 0.55, o.w * 0.85], speed: [0, 10], lift: [70, 130],
    swirl: 3.2, pull: 2.4 / T, gravity: 0, life: [T * 0.7, T * 0.85], delay: o.dur * 0.15, stagger: o.dur * 0.15, density: o.density,
  }));
  return out;
}

/** Djinn's Mark going off on a card `r` half-wide: the djinn let out of it —
 *  a column of sand and fire twisting up out of the card, taller for more
 *  stacks, with sand and sparks flung round it as it climbs, a flash and a
 *  shockwave at its foot and the paper scorched under it. */
export function djinnRelease(o: { at: Pt; r: number; stacks: number; color: string; hot: string; seed: number; maxH?: number; density?: number }): Ent[] {
  const { at, r, seed, density } = o;
  const big = clamp(o.stacks, 1, 4) / 4;
  // No higher than the table lets it climb (`maxH`: a card on the far row
  // would send it up into the page above).
  const h = Math.max(r * 1.1, Math.min(r * (1.5 + big * 0.9), o.maxH ?? Infinity));
  const spin = 8;
  const rng = seeded(seed);
  const out: Ent[] = [
    ...sigil({ form: 'column', at, r: r * 0.72, h, spin, color: o.color, alt: o.hot, seed: seed + 1, life: 1000 }),
    ...flash({ at, r: r * 0.5, color: o.color, alt: o.hot, spikes: 4, seed, z: 12, life: 220 }),
    ...ring({ at, r0: r * 0.4, r1: r * 1.6, color: o.color, width: 3, life: 560 }),
    ...ring({ at, r0: r * 0.3, r1: r * 1.2, color: o.color, width: 2, life: 640, delay: 90 }),
    { t: 'decal', style: 'scorch', x: at.x, y: at.y, r: r * 0.75, color: 'rgba(58, 30, 40, 0.42)', seed: rng(), age: 0, life: 1.6, delay: 0 },
  ];
  // Sand caught up in it: wound round and up, flung outward as it climbs.
  for (let i = 0; i < count(12, density); i++) {
    const a = rng() * TAU;
    const d = r * (0.25 + rng() * 0.4);
    out.push(particle({
      kind: 'puff', x: at.x + Math.cos(a) * d, y: at.y + Math.sin(a) * d, z: 6 + rng() * h * 0.3,
      vz: 70 + rng() * 150, gravity: -40, drag: 0.8,
      size: r * (0.18 + rng() * 0.14), color: SAND, alt: SAND, shape: rng(),
      life: 0.6 + rng() * 0.45, delay: rng() * 0.25,
      orbit: { x: at.x, y: at.y, w: spin * (0.55 + rng() * 0.3), pull: -0.9 },
    }));
  }
  // Grains and wisps flung off its edge as it turns: thrown out from the
  // body on the whirl, falling back.
  for (let i = 0; i < count(14, density); i++) {
    const a = rng() * TAU;
    const z = h * (0.15 + rng() * 0.7);
    const d = r * 0.72 * (0.45 + 0.95 * Math.pow(z / h, 1.2));
    const wisp = i % 3 === 0;
    out.push(particle({
      kind: wisp ? 'puff' : 'shard', x: at.x + Math.cos(a) * d, y: at.y + Math.sin(a) * d, z,
      vx: -Math.sin(a) * spin * d * 0.6 + Math.cos(a) * 60, vy: Math.cos(a) * spin * d * 0.6 + Math.sin(a) * 60, vz: 40 + rng() * 80,
      gravity: wisp ? -30 : 900, drag: wisp ? 1.6 : 0.6, rot: rng() * TAU, spin: 10, tumble: 14,
      size: wisp ? r * (0.1 + rng() * 0.08) : 1.6 + rng() * 1.6, color: wisp ? DUST : GRAIN, alt: GRAIN, shape: rng(),
      life: 0.5 + rng() * 0.4, delay: 0.08 + rng() * 0.45,
    }));
  }
  // Fire in its foot and climbing its core (painted fire, as the bombs').
  out.push(...flames({
    at, seed: seed + 5, count: 11, color: o.color, hot: o.hot, ring: r * 0.12, speed: [5, 30], lift: [140, 280],
    size: [r * 0.16, r * 0.24], buoy: 320, life: [0.45, 0.7], stagger: 420, density,
  }));
  // Fire caught up in it.
  out.push(...embers({
    at, seed: seed + 3, count: 10, color: o.color, alt: o.hot, radius: [r * 0.2, r * 0.6], speed: [10, 40], lift: [150, 340],
    swirl: spin * 0.7, pull: -1.1, gravity: -120, life: [0.55, 0.95], stagger: 260, density,
  }));
  out.push(...sparks({ at, seed: seed + 4, count: 10, color: o.hot, speed: [160, 380], lift: [200, 460], density }));
  return out;
}

/** Dynamo's singularity opening over the table at height `z`: the globe
 *  itself (its arcs flung out for `burst` ms once it has fallen in at the end
 *  of its `life`), and all its `life` what it pulls in — motes of light spiralling
 *  down to it, grit and dust lifted off the paper beneath and wound up into
 *  it, streaks of light falling straight in from all round, and the table
 *  under it drawn in, ring after ring. Times in ms. */
export function blackHole(o: {
  at: Pt; z: number; r: number; color: string; hot: string; life: number; open?: number; close?: number; burst?: number;
  seed: number; delay?: number; density?: number;
}): Ent[] {
  const rng = seeded(o.seed);
  const life = o.life * MS;
  const open = (o.open ?? 300) * MS;
  const close = (o.close ?? 260) * MS;
  const burst = (o.burst ?? 0) * MS;
  const delay = (o.delay ?? 0) * MS;
  const { at, r } = o;
  const out: Ent[] = [{
    t: 'hole', x: at.x, y: at.y, z: o.z, r, open, close, burst,
    color: o.color, alt: o.hot, seed: rng(), age: 0, life: life + burst, delay,
  }];
  const fall = 0.6;
  const window = Math.max(0.05, life - close - fall - open * 0.5);
  // Motes in the air round it, wound in to its rim — about a fifth of where
  // they started — by the end of their fall, fading as they cross into it.
  for (let i = 0; i < count(22, o.density); i++) {
    const a = rng() * TAU;
    const rr = r * (3 + rng() * 2.8);
    const t0 = open * 0.5 + rng() * window;
    const z = Math.max(4, o.z + (rng() - 0.6) * r * 2.4);
    out.push(particle({
      kind: 'ember', x: at.x + Math.cos(a) * rr, y: at.y + Math.sin(a) * rr, z,
      vz: (o.z - z) / fall, gravity: 0, size: 2 + rng() * 2.6,
      color: rng() > 0.45 ? o.color : o.hot, alt: FX_INK.cream,
      life: fall, delay: delay + t0, shape: rng(),
      orbit: { x: at.x, y: at.y, w: 4.5 + rng() * 2.5, pull: 1.6 / fall },
    }));
  }
  // Grit and dust lifted off the paper round its foot, tumbling up into it.
  const lift = 0.8;
  const lifting = Math.max(0.05, life - close - lift - open * 0.3);
  for (let i = 0; i < count(16, o.density); i++) {
    const a = rng() * TAU;
    const rr = r * (2.6 + rng() * 2.6);
    const t0 = open * 0.3 + rng() * lifting;
    const dust = rng() < 0.25;
    out.push(particle({
      kind: dust ? 'puff' : 'scrap', x: at.x + Math.cos(a) * rr, y: at.y + Math.sin(a) * rr, z: 1,
      vz: (o.z - 1) / lift, gravity: 0,
      size: dust ? 9 + rng() * 7 : 3 + rng() * 2.6,
      rot: rng() * TAU, spin: (rng() - 0.5) * 10, flip: rng() * TAU, tumble: 6 + rng() * 8,
      color: dust ? 'rgba(120, 104, 88, 0.42)' : rng() > 0.5 ? poster.frame : poster.paperBand, alt: poster.paper,
      life: lift, delay: delay + t0, shape: rng(),
      orbit: { x: at.x, y: at.y, w: 3 + rng() * 2, pull: 1.5 / lift },
    }));
  }
  // Light falling straight in: streaks from all round, headed for its heart,
  // going out as they reach its glass.
  for (let i = 0; i < count(14, o.density); i++) {
    const a = rng() * TAU;
    const up = (rng() - 0.35) * 1.1;
    const d = r * (3.6 + rng() * 2.4);
    const dx = Math.cos(a) * Math.cos(up), dy = Math.sin(a) * Math.cos(up), dz = Math.sin(up);
    const z = Math.max(3, o.z + dz * d);
    const flight = 0.2 + rng() * 0.12;
    const run = d - r * 1.15;
    out.push(particle({
      kind: 'spark', x: at.x + dx * d, y: at.y + dy * d, z,
      vx: (-dx * run) / flight, vy: (-dy * run) / flight, vz: (o.z - z) * (run / d) / flight,
      gravity: 0, size: 1.6 + rng() * 1.2,
      color: rng() > 0.5 ? o.hot : o.color, alt: FX_INK.cream,
      life: flight, delay: delay + open * 0.6 + rng() * (life - close - open * 0.6 - flight), shape: rng(),
    }));
  }
  // The table under it drawn in, ring after ring.
  for (let t = open * 0.6; t < life - close - 0.4; t += 0.34) {
    out.push(...ring({ at, r0: r * 5.2, r1: r * 1.1, color: o.color, width: 2.4, life: 400, delay: (delay + t) / MS }));
  }
  return out;
}

/** Singularity: Dynamo's globe opens, swallows for its `life` and falls in on
 *  itself — the table drawn in hard as it does — then lets it all go at once:
 *  a white-hot flash, its broken arcs flung out (the hole's own `burst`), the
 *  shockwave racing out along the table and a ring of light lifting off, its
 *  stars spilled out over the table, the grit it held flung back down. */
export function singularity(o: { at: Pt; z: number; r: number; color: string; hot: string; life: number; seed: number; density?: number }): Ent[] {
  const { at, z, r, color, hot, seed, density } = o;
  const end = o.life;
  return [
    ...blackHole({ at, z, r, color, hot, life: o.life, burst: 420, seed, density }),
    // The inhale, as it falls in.
    ...ring({ at, r0: r * 7, r1: r * 0.6, color: hot, width: 3.5, life: 240, delay: end - 250 }),
    // A white-hot heart at the hole only: the bloom over the line is amber,
    // with shape (the arcs, the shockwave), so the cards and their numbers
    // read through it.
    ...flash({ at, r: r * 0.6, color, alt: hot, spikes: 12, seed: seed + 1, z, life: 200, delay: end - 10 }),
    ...ring({ at, r0: r * 0.8, r1: r * 8.5, color, width: 8, life: 760, delay: end }),
    ...ring({ at, r0: r * 0.5, r1: r * 5.5, color: hot, width: 3, life: 620, z: z * 0.6, rise: 120, delay: end + 40 }),
    ...raised(sparks({ at, seed: seed + 2, count: 16, color, alt: hot, speed: [320, 760], lift: [-120, 380], delay: end, density }), z),
    // Its stars, spilled: glints thrown out over the table, twinkling down.
    ...raised(launch({ at, seed: seed + 3, count: 14, density, delay: end }, { speed: [160, 420], lift: [60, 320], size: [3.2, 5.4], spread: TAU, stagger: 40 }, (rng, base) => particle({
      kind: 'star', ...base, gravity: 420, drag: 1.6, bounce: 0.2,
      rot: rng() * TAU, spin: (rng() - 0.5) * 8, flip: 0, tumble: (rng() - 0.5) * 6,
      color: rng() > 0.5 ? hot : color, alt: hot, life: 0.8 + rng() * 0.45,
    })), z),
    ...raised(chads({ at, seed: seed + 4, count: 10, colors: [poster.frame, poster.paperBand, color], speed: [200, 420], lift: [-60, 260], delay: end + 10, density }), z),
  ];
}

/** A card the singularity let go of, thrown back down onto the table: dust
 *  blown out from under it all round, grit and torn print kicked up, a ring
 *  of its light along the paper and a few sparks of it. `r` is about half the
 *  card's width. */
export function thrownDown(o: { at: Pt; r: number; color: string; hot: string; seed: number; delay?: number; density?: number }): Ent[] {
  const { at, r, color, hot, seed, density } = o;
  const delay = o.delay ?? 0;
  return [
    ...puffs({ at, seed, count: 9, ring: r * 0.9, speed: [120, 240], lift: [10, 50], size: [12, 20], life: [0.45, 0.75], color: 'rgba(120, 104, 88, 0.5)', delay, density }),
    ...chads({ at, seed: seed + 1, count: 6, colors: [poster.frame, poster.paperBand, color], speed: [90, 240], lift: [200, 420], delay, density }),
    ...ring({ at, r0: r * 0.7, r1: r * 2.2, color, width: 4, life: 460, delay }),
    ...sparks({ at, seed: seed + 2, count: 6, color, alt: hot, speed: [180, 420], lift: [160, 380], delay, density }),
  ];
}
