/**
 * Paints a stage world onto a 2D canvas, in two passes. First what is solid,
 * the way a table lit from above shows it: stains, the shadow of everything in
 * the air, smoke, and the debris from the furthest piece to the nearest the
 * lens (stage/solid.ts: a chad of card is a slab that shows its edge and its
 * back as it tumbles, each face shaded against the stage's lamp). Then the
 * light, added on top of itself so that where it piles up it burns white: a
 * spark is a streak with a hot head, an impact a bloom with rays and a flare
 * across it, a shockwave a ring of light, an orb a ball of plasma with hoops
 * turning round it, a blast a bubble with a bright limb, a strike a column
 * that leans away from the seat.
 *
 * Light has no outline. The poster's ink keylines are kept for the prints on
 * the cards; on the stage an effect is made of glow, the way a game's is, and
 * it is the scene dimmed under it (FxStage's `spot`) that lets it read.
 */
import { poster } from '../../../poster';
import { seeded } from '../geometry';
import {
  type Bolt, type Camera, type Decal, type Dome, type Ent, type Flash, type Hole, type Lightning, type Orb, type Particle,
  type Gush, type Pillar, type Ring, type Sigil, type Tracer, type Wall, type Web, type World,
  particle, project, shadowOf,
} from './sim';
import { type SolidKind, type Tone, attitude, facets, solidFor } from './solid';

type Ctx = CanvasRenderingContext2D;

const INK = poster.ink;
const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// Colour and sprites.
// ---------------------------------------------------------------------------

const rgbCache = new Map<string, [number, number, number, number]>();

function rgb(color: string): [number, number, number, number] {
  let c = rgbCache.get(color);
  if (c) return c;
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const n = parseInt(hex[1], 16);
    c = [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  } else {
    const m = /^rgba?\(([^)]+)\)$/i.exec(color);
    const p = m ? m[1].split(',').map((s) => parseFloat(s)) : [255, 255, 255, 1];
    c = [p[0], p[1], p[2], p[3] ?? 1];
  }
  rgbCache.set(color, c);
  return c;
}

function withAlpha(color: string, a: number): string {
  const [r, g, b, base] = rgb(color);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(base * a * 1000) / 1000})`;
}

const tintCache = new Map<string, string>();

/** `color` moved toward white (`f` > 0) or toward black (`f` < 0), in steps
 *  coarse enough to cache — the shade of a face turned to or from the light. */
function tint(color: string, f: number): string {
  const step = Math.max(-16, Math.min(16, Math.round(f * 16)));
  if (step === 0) return color;
  const key = `${color}|${step}`;
  let out = tintCache.get(key);
  if (!out) {
    const [r, g, b, a] = rgb(color);
    const t = Math.abs(step) / 16;
    const to = step > 0 ? 255 : 0;
    const mix = (v: number) => Math.round(v + (to - v) * t);
    out = `rgba(${mix(r)}, ${mix(g)}, ${mix(b)}, ${a})`;
    tintCache.set(key, out);
  }
  return out;
}

/** `a` taken `t` of the way to `b`. */
function mix(a: string, b: string, t: number): string {
  const [r0, g0, b0, a0] = rgb(a);
  const [r1, g1, b1, a1] = rgb(b);
  const m = (x: number, y: number) => Math.round(x + (y - x) * t);
  return `rgba(${m(r0, r1)}, ${m(g0, g1)}, ${m(b0, b1)}, ${a0 + (a1 - a0) * t})`;
}

const SPRITE = 64;
const sprites = new Map<string, HTMLCanvasElement>();

function sprite(key: string, size: number, build: (g: Ctx, s: number) => void, height = size): HTMLCanvasElement {
  let s = sprites.get(key);
  if (!s) {
    s = document.createElement('canvas');
    s.width = size;
    s.height = height;
    build(s.getContext('2d')!, size);
    sprites.set(key, s);
  }
  return s;
}

/** A soft round dab of `color` — blooms, light pooled on the table, and (in
 *  black) shadows. */
function softDot(color: string): HTMLCanvasElement {
  return sprite(`dot|${color}`, SPRITE, (g, s) => {
    const h = s / 2;
    const grad = g.createRadialGradient(h, h, 0, h, h, h);
    grad.addColorStop(0, withAlpha(color, 1));
    grad.addColorStop(0.4, withAlpha(color, 0.5));
    grad.addColorStop(1, withAlpha(color, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  });
}

function dab(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx): void {
  ctx.drawImage(softDot(color), x - rx, y - ry, rx * 2, ry * 2);
}

/** Draw `img` centred on (x, y), `rx` × `ry` px to the half. */
function put(ctx: Ctx, img: HTMLCanvasElement, x: number, y: number, rx: number, ry = rx): void {
  ctx.drawImage(img, x - rx, y - ry, rx * 2, ry * 2);
}

/** A point of light in `color`: white at its heart, the colour round it,
 *  falling away to nothing. Laid over itself it burns out to white. */
function glow(color: string): HTMLCanvasElement {
  return sprite(`glow|${color}`, 96, (g, s) => {
    const h = s / 2;
    const grad = g.createRadialGradient(h, h, 0, h, h, h);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.07, 'rgba(255, 255, 255, 0.96)');
    grad.addColorStop(0.2, withAlpha(tint(color, 0.5), 0.9));
    grad.addColorStop(0.42, withAlpha(color, 0.5));
    grad.addColorStop(0.7, withAlpha(color, 0.13));
    grad.addColorStop(1, withAlpha(color, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  });
}

/** A streak of light flying toward +x: a white head at its right end, its
 *  tail cooling to the colour and thinning away behind it. */
function streak(color: string): HTMLCanvasElement {
  return sprite(`streak|${color}`, 128, (g, s) => {
    const along = g.createLinearGradient(0, 0, s, 0);
    along.addColorStop(0, withAlpha(color, 0));
    along.addColorStop(0.55, withAlpha(color, 0.5));
    along.addColorStop(0.86, withAlpha(tint(color, 0.55), 0.95));
    along.addColorStop(0.95, 'rgba(255, 255, 255, 1)');
    along.addColorStop(1, 'rgba(255, 255, 255, 0)');
    g.fillStyle = along;
    g.fillRect(0, 0, s, s);
    // Soft across its width, and thinner toward the tail.
    g.globalCompositeOperation = 'destination-in';
    const across = g.createLinearGradient(0, 0, 0, s);
    across.addColorStop(0, 'rgba(0, 0, 0, 0)');
    across.addColorStop(0.36, 'rgba(0, 0, 0, 0.35)');
    across.addColorStop(0.5, 'rgba(0, 0, 0, 1)');
    across.addColorStop(0.64, 'rgba(0, 0, 0, 0.35)');
    across.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = across;
    g.fillRect(0, 0, s, s);
    g.beginPath();
    g.moveTo(0, s * 0.5);
    g.lineTo(s * 0.8, 0);
    g.lineTo(s, 0);
    g.lineTo(s, s);
    g.lineTo(s * 0.8, s);
    g.closePath();
    g.fill();
  });
}

/** The rays off an impact: needles of light of uneven length round a centre. */
function rays(color: string): HTMLCanvasElement {
  return sprite(`rays|${color}`, 256, (g, s) => {
    const h = s / 2;
    const rng = seeded(7919);
    g.translate(h, h);
    g.globalCompositeOperation = 'lighter';
    const N = 18;
    for (let i = 0; i < N; i++) {
      const len = h * (0.42 + rng() * 0.58);
      const wid = h * (0.018 + rng() * 0.04);
      g.save();
      g.rotate((i / N) * TAU + (rng() - 0.5) * 0.25);
      const along = g.createLinearGradient(0, 0, len, 0);
      along.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      along.addColorStop(0.3, withAlpha(tint(color, 0.4), 0.75));
      along.addColorStop(1, withAlpha(color, 0));
      g.fillStyle = along;
      g.beginPath();
      g.moveTo(0, -wid);
      g.lineTo(len, 0);
      g.lineTo(0, wid);
      g.closePath();
      g.fill();
      g.restore();
    }
  });
}

/** A ball of plasma: knots of light gathered in a sphere. Two of these turned
 *  against each other boil. */
function plasma(color: string): HTMLCanvasElement {
  return sprite(`plasma|${color}`, 128, (g, s) => {
    const h = s / 2;
    const rng = seeded(104729);
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 8; i++) {
      const a = rng() * TAU;
      const d = h * rng() * 0.5;
      const r = h * (0.24 + rng() * 0.3);
      const x = h + Math.cos(a) * d;
      const y = h + Math.sin(a) * d;
      const knot = g.createRadialGradient(x, y, 0, x, y, r);
      knot.addColorStop(0, withAlpha(tint(color, 0.7), 0.7));
      knot.addColorStop(0.45, withAlpha(color, 0.4));
      knot.addColorStop(1, withAlpha(color, 0));
      g.fillStyle = knot;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // Held in a sphere: it fades out at the limb.
    g.globalCompositeOperation = 'destination-in';
    const limb = g.createRadialGradient(h, h, h * 0.5, h, h, h);
    limb.addColorStop(0, 'rgba(0, 0, 0, 1)');
    limb.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = limb;
    g.fillRect(0, 0, s, s);
  });
}

/** A bubble of force seen from above its crown: clear through the middle,
 *  bright at the limb, a window of the lamp high on its shoulder. */
function bubble(color: string): HTMLCanvasElement {
  return sprite(`bubble|${color}`, 192, (g, s) => {
    const h = s / 2;
    const shell = g.createRadialGradient(h, h, 0, h, h, h);
    shell.addColorStop(0, withAlpha(color, 0.03));
    shell.addColorStop(0.55, withAlpha(color, 0.1));
    shell.addColorStop(0.84, withAlpha(color, 0.4));
    shell.addColorStop(0.94, withAlpha(tint(color, 0.6), 0.85));
    shell.addColorStop(0.975, 'rgba(255, 255, 255, 0.7)');
    shell.addColorStop(1, withAlpha(color, 0));
    g.fillStyle = shell;
    g.fillRect(0, 0, s, s);
    const lamp = g.createRadialGradient(h * 0.66, h * 0.56, 0, h * 0.66, h * 0.56, h * 0.36);
    lamp.addColorStop(0, 'rgba(255, 255, 255, 0.5)');
    lamp.addColorStop(1, 'rgba(255, 255, 255, 0)');
    g.fillStyle = lamp;
    g.fillRect(0, 0, s, s);
  });
}

/** A sphere of `color` under the stage's light: the highlight up and to the
 *  left, the core `hot`, the far limb falling into shade with a little light
 *  bounced back into it off the table. */
function ball(color: string, hot: string): HTMLCanvasElement {
  return sprite(`ball|${color}|${hot}`, 128, (g, s) => {
    const h = s / 2;
    const r = h - 2;
    g.beginPath();
    g.arc(h, h, r, 0, TAU);
    g.clip();
    const body = g.createRadialGradient(h - r * 0.36, h - r * 0.4, r * 0.04, h - r * 0.1, h - r * 0.12, r * 1.25);
    body.addColorStop(0, hot);
    body.addColorStop(0.16, tint(color, 0.5));
    body.addColorStop(0.48, color);
    body.addColorStop(0.82, tint(color, -0.5));
    body.addColorStop(1, tint(color, -0.72));
    g.fillStyle = body;
    g.fillRect(0, 0, s, s);
    // Bounce light: a thin crescent low on the shaded limb.
    const rim = g.createRadialGradient(h + r * 0.2, h + r * 0.3, r * 0.62, h + r * 0.2, h + r * 0.3, r * 1.02);
    rim.addColorStop(0, withAlpha(color, 0));
    rim.addColorStop(0.86, withAlpha(tint(color, 0.35), 0));
    rim.addColorStop(1, withAlpha(tint(color, 0.55), 0.55));
    g.fillStyle = rim;
    g.fillRect(0, 0, s, s);
  });
}

/** A billow of smoke: a soft lobe, lit from above and behind, dark beneath. */
function billow(color: string): HTMLCanvasElement {
  return sprite(`billow|${color}`, 96, (g, s) => {
    const h = s / 2;
    const body = g.createRadialGradient(h, h, 0, h, h, h);
    body.addColorStop(0, withAlpha(color, 1));
    body.addColorStop(0.55, withAlpha(color, 0.8));
    body.addColorStop(1, withAlpha(color, 0));
    g.fillStyle = body;
    g.fillRect(0, 0, s, s);
    g.globalCompositeOperation = 'source-atop';
    const lit = g.createRadialGradient(h * 0.62, h * 0.52, 0, h * 0.62, h * 0.52, h * 0.95);
    lit.addColorStop(0, 'rgba(255, 249, 232, 0.7)');
    lit.addColorStop(1, 'rgba(255, 249, 232, 0)');
    g.fillStyle = lit;
    g.fillRect(0, 0, s, s);
    const shade = g.createRadialGradient(h * 1.42, h * 1.5, 0, h * 1.42, h * 1.5, h * 1.15);
    shade.addColorStop(0, 'rgba(24, 16, 10, 0.3)');
    shade.addColorStop(1, 'rgba(24, 16, 10, 0)');
    g.fillStyle = shade;
    g.fillRect(0, 0, s, s);
  });
}

/** Fire is painted on the sheet rather than added to it — light added to
 *  cream only burns out to white — and drawn the way the item art draws it: a
 *  tongue of flat colour with ragged licks thrown off its sides and a fleck
 *  torn from its tip, a lighter tongue inside it and a hot heart low in that.
 *  Each flame flickers between `FLAME_LOOKS` of these. */
const FLAME_W = 64;
const FLAME_H = 96;
/** How far down its sprite a flame's round foot sits. */
const FLAME_FOOT = 0.8;
const FLAME_LOOKS = 4;
/** The main tongue's half-width at its foot, in sprite px. */
const FLAME_GIRTH = 15;

/** A tongue: a teardrop from a round foot at (x, y), `w` to the half, up to a
 *  tip `h` above it that leans `lean` to one side. */
function tongue(g: Ctx, x: number, y: number, w: number, h: number, lean: number): void {
  g.moveTo(x - w, y);
  g.bezierCurveTo(x - w, y - h * 0.42, x + lean - w * 0.25, y - h * 0.68, x + lean, y - h);
  g.bezierCurveTo(x + lean + w * 0.08, y - h * 0.6, x + w * 1.05, y - h * 0.4, x + w, y);
  g.arc(x, y, w, 0, Math.PI);
}

/** One look of a flame, `k` of its full size about its foot. */
function flameShape(g: Ctx, look: number, k: number): void {
  const rng = seeded(7001 + look * 97);
  const bx = FLAME_W / 2;
  const by = FLAME_H * FLAME_FOOT;
  g.beginPath();
  tongue(g, bx, by, FLAME_GIRTH * k, 64 * k * (0.86 + rng() * 0.22), (rng() - 0.5) * 16 * k);
  // Licks off its sides, leaning out as they climb.
  const licks = 2 + Math.floor(rng() * 2);
  for (let i = 0; i < licks; i++) {
    const side = i % 2 ? 1 : -1;
    tongue(g, bx + side * (7 + rng() * 6) * k, by - (3 + rng() * 9) * k, (6 + rng() * 4) * k, (26 + rng() * 22) * k, side * (5 + rng() * 9) * k);
  }
  // A fleck torn off the tip.
  if (rng() > 0.3) tongue(g, bx + (rng() - 0.5) * 12 * k, by - (54 + rng() * 10) * k, 3 * k, 13 * k, (rng() - 0.5) * 6 * k);
  g.fill();
}

/** A flame's body: its colour, a lighter tongue (`inner`) inside it, the
 *  tips cooled dark. */
function flameBody(color: string, inner: string, look: number): HTMLCanvasElement {
  return sprite(`flame|${color}|${inner}|${look}`, FLAME_W, (g) => {
    g.fillStyle = color;
    flameShape(g, look, 1);
    g.fillStyle = inner;
    flameShape(g, (look + 1) % FLAME_LOOKS, 0.64);
    g.globalCompositeOperation = 'source-atop';
    const by = FLAME_H * FLAME_FOOT;
    const cool = g.createLinearGradient(0, by - 66, 0, by - 22);
    cool.addColorStop(0, withAlpha(tint(color, -0.5), 0.75));
    cool.addColorStop(1, withAlpha(tint(color, -0.5), 0));
    g.fillStyle = cool;
    g.fillRect(0, 0, FLAME_W, FLAME_H);
  }, FLAME_H);
}

/** The part of a flame sprite its heart can reach: what `flameHeart` paints. */
const HEART = { x: 16, y: 34, w: 32, h: 52 } as const;

/** A flame's hot heart, low in it: the hot colour and a whiter core. */
function flameHeart(hot: string, look: number): HTMLCanvasElement {
  return sprite(`heart|${hot}|${look}`, HEART.w, (g) => {
    g.translate(-HEART.x, -HEART.y);
    g.fillStyle = hot;
    flameShape(g, (look + 2) % FLAME_LOOKS, 0.4);
    g.fillStyle = tint(hot, 0.55);
    flameShape(g, (look + 3) % FLAME_LOOKS, 0.2);
  }, HEART.h);
}

/** How much narrower a column of light is at its foot than at its top. */
const BEAM_TAPER = 0.6;

/** A column of light standing up the sprite: its foot at the bottom, hot down
 *  its middle and clear at its edges, widening and fading toward the top.
 *  Painted once; a pillar on the stage is this, turned along its axis. */
function beam(color: string, hot: string): HTMLCanvasElement {
  return sprite(`beam|${color}|${hot}`, 128, (g, s) => {
    const ROWS = 32;
    const rowH = s / ROWS;
    for (let i = 0; i < ROWS; i++) {
      const t = (i + 0.5) / ROWS;                              // 0 at the top, 1 at the foot
      const half = (s / 2) * (1 - (1 - BEAM_TAPER) * t);
      const across = g.createLinearGradient(s / 2 - half, 0, s / 2 + half, 0);
      across.addColorStop(0, withAlpha(color, 0));
      across.addColorStop(0.24, withAlpha(color, 0.55));
      across.addColorStop(0.5, withAlpha(hot, 0.95));
      across.addColorStop(0.76, withAlpha(color, 0.55));
      across.addColorStop(1, withAlpha(color, 0));
      g.fillStyle = across;
      g.fillRect(s / 2 - half, i * rowH, half * 2, rowH + 0.5);
    }
    g.globalCompositeOperation = 'destination-in';
    const up = g.createLinearGradient(0, s, 0, 0);
    up.addColorStop(0, 'rgba(0, 0, 0, 1)');
    up.addColorStop(0.45, 'rgba(0, 0, 0, 0.5)');
    up.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = up;
    g.fillRect(0, 0, s, s);
  });
}

function line(ctx: Ctx, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function poly(ctx: Ctx, pts: number[]): void {
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
  ctx.closePath();
}

/** 1 for most of a life, ramping to 0 over its last `tail` share. */
function fade(e: { age: number; life: number }, tail = 0.3): number {
  return Math.max(0, Math.min(1, (e.life - e.age) / (e.life * tail)));
}

const easeOut = (u: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, u)), 3);

// ---------------------------------------------------------------------------
// Shadows.
// ---------------------------------------------------------------------------

function shadowParticle(ctx: Ctx, p: Particle): void {
  if (p.kind === 'puff' || p.kind === 'ember' || p.kind === 'flame') return;   // smoke and light cast none
  const a = fade(p) * 0.4 / (1 + p.z / 90);
  if (a < 0.02) return;
  const sh = shadowOf(p.x, p.y, p.z);
  const r = p.size * (p.kind === 'spark' ? 0.9 : 1.35) * (1 + p.z / 130);
  ctx.globalAlpha = a;
  dab(ctx, '#000000', sh.x, sh.y + (p.landed ? p.size * 0.3 : 0), r * 1.3, r * 0.85);
}

function shadowBolt(ctx: Ctx, b: Bolt): void {
  const { phase } = boltPhase(b);
  if (phase === 'gone') return;
  const sh = shadowOf(b.x, b.y, b.z);
  const r = b.size * headScale(b).sx * (1.3 + b.z / 90);
  ctx.globalAlpha = 0.4 / (1 + b.z / 160);
  dab(ctx, '#000000', sh.x, sh.y, r * 1.4, r * 0.9);
}

function shadowOrb(ctx: Ctx, e: Orb): void {
  const s = orbSwell(e);
  if (s <= 0.05) return;
  const sh = shadowOf(e.x, e.y, e.z);
  const r = e.r * s * (1.15 + e.z / 160);
  ctx.globalAlpha = 0.42 * Math.min(1, s) / (1 + e.z / 220);
  dab(ctx, '#000000', sh.x, sh.y, r * 1.35, r * 0.95);
}

function tracerEnds(e: Tracer): { hx: number; hy: number; tx: number; ty: number; a: number } {
  const u = e.age / e.life;
  const eo = 1 - Math.pow(1 - u, 1.5);
  const dx = e.b.x - e.a.x;
  const dy = e.b.y - e.a.y;
  const L = Math.hypot(dx, dy) || 1;
  const head = L * eo;
  const tail = Math.max(0, head - e.len);
  return {
    hx: e.a.x + (dx / L) * head, hy: e.a.y + (dy / L) * head,
    tx: e.a.x + (dx / L) * tail, ty: e.a.y + (dy / L) * tail,
    a: u < 0.08 ? u / 0.08 : u > 0.88 ? (1 - u) / 0.12 : 1,
  };
}

/** A round is light: what it leaves on the table is a faint smear under its
 *  head, not a bar the length of its streak. */
function shadowTracer(ctx: Ctx, e: Tracer): void {
  const t = tracerEnds(e);
  const s1 = shadowOf(t.hx, t.hy, e.z);
  const s0 = shadowOf(t.hx + (t.tx - t.hx) * 0.3, t.hy + (t.ty - t.hy) * 0.3, e.z);
  ctx.globalAlpha = 0.1 * t.a;
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = e.width;
  ctx.lineCap = 'round';
  line(ctx, s0.x, s0.y, s1.x, s1.y);
}

// ---------------------------------------------------------------------------
// Solids — drawn first, lit by the lamp.
// ---------------------------------------------------------------------------

const SOLID_KINDS: Partial<Record<Particle['kind'], SolidKind>> = {
  scrap: 'scrap', shard: 'shard', casing: 'casing', cross: 'cross', star: 'star',
};

/** The ink a face of a solid prints in, before the light. */
function toneInk(p: Particle, tone: Tone): string {
  switch (p.kind) {
    case 'scrap': return tone === 'face' ? p.color : tone === 'back' ? p.alt : tint(p.alt, -0.3);
    case 'casing': return tone === 'dark' ? '#17100a' : tone === 'edge' ? tint(p.color, -0.3) : p.color;
    case 'star': return tone === 'edge' ? tint(p.color, -0.12) : tone === 'back' ? p.alt : tint(p.color, 0.18);
    default: return tone === 'edge' ? tint(p.color, -0.18) : p.color;
  }
}

function drawSolid(ctx: Ctx, cam: Camera, p: Particle, kind: SolidKind, a: number): void {
  const seen = facets(cam, solidFor(kind, p.shape), [p.x, p.y, p.z], p.size, attitude(p.rot, p.flip, p.shape * TAU));
  const glass = kind === 'shard' || kind === 'crystal' || kind === 'flask';
  for (const f of seen) {
    poly(ctx, f.pts);
    ctx.globalAlpha = glass ? a * 0.86 : a;
    // Ambient plus what the face catches: its tone a little lighter facing
    // the light, well darker turned from it.
    ctx.fillStyle = tint(toneInk(p, f.tone), (0.3 + 0.7 * f.light - 0.72) * 1.05);
    ctx.fill();
    if (f.glint > 0.08 && f.tone !== 'dark') {
      ctx.globalAlpha = a * Math.min(0.85, f.glint * (glass || kind === 'casing' ? 1.1 : 0.5));
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }
  }
  // A dark edge where the faces meet — a thin one: these are objects, not drawings.
  ctx.beginPath();
  for (const f of seen) {
    ctx.moveTo(f.pts[0], f.pts[1]);
    for (let i = 2; i < f.pts.length; i += 2) ctx.lineTo(f.pts[i], f.pts[i + 1]);
    ctx.closePath();
  }
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.8;
  ctx.globalAlpha = a * 0.4;
  ctx.strokeStyle = INK;
  ctx.stroke();
}

/** What a particle has that is solid: smoke, a bead of ink, a piece of debris. */
function solidParticle(ctx: Ctx, cam: Camera, p: Particle): void {
  const a = fade(p);
  if (a <= 0) return;
  const solid = SOLID_KINDS[p.kind];
  if (solid) {
    drawSolid(ctx, cam, p, solid, a);
    return;
  }
  const pr = project(cam, p.x, p.y, p.z);
  const s = p.size * pr.k;
  if (p.kind === 'puff') {
    // Three lobes that swell and part as the smoke thins.
    const u = p.age / p.life;
    const r = s * (1 + u * 1.7);
    const img = billow(p.color);
    ctx.globalAlpha = Math.pow(1 - u, 1.3) * Math.min(1, u / 0.08);
    for (let i = 0; i < 3; i++) {
      const ang = p.shape * TAU + i * 2.2 + u * 0.8;
      const d = r * (0.2 + 0.26 * u) * (i ? 1 : 0.4);
      const lr = r * (i === 0 ? 0.95 : 0.7 - i * 0.07);
      // The later lobes sit higher: the cloud stands up off the table.
      const lift = i * r * 0.22;
      ctx.drawImage(img, pr.x + Math.cos(ang) * d - lr, pr.y + Math.sin(ang) * d * 0.7 - lift - lr, lr * 2, lr * 2);
    }
  } else if (p.kind === 'drop') {
    drawDrop(ctx, cam, p, pr.x, pr.y, s, a);
  } else if (p.kind === 'flame') {
    paintFlame(ctx, cam, p, pr.x, pr.y, s, a);
  }
}

/** A flame: a tongue of fire licking up — and back along where it is going,
 *  so a flame thrown out of a blast streams behind its flight — its heart hot
 *  at first, its body cooling darker as it climbs, the smoke it turns into
 *  thickening above it. It flickers between its looks as it burns. */
function paintFlame(ctx: Ctx, cam: Camera, p: Particle, x: number, y: number, s: number, a: number): void {
  const u = p.age / p.life;
  const r = s * (1 + u * 1.25);
  // Which way it licks: up the screen, bent back by its motion across it.
  const T = 0.05;
  const back = project(cam, p.x - p.vx * T, p.y - p.vy * T, Math.max(0, p.z - p.vz * T));
  const mx = x - back.x;
  const my = y - back.y;
  const speed = Math.hypot(mx, my) || 1;
  const bend = Math.min(1.3, speed / Math.max(1, r * 1.1));
  const ax = (-mx / speed) * bend;
  const ay = -1 - Math.max(0, my / speed) * bend * 0.6;
  const n = Math.hypot(ax, ay);
  const ux = ax / n;
  const uy = ay / n;
  // The smoke it is turning into, over it, thickening as the fire goes.
  const smoke = Math.min(1, Math.max(0, (u - 0.15) / 0.3)) * Math.pow(1 - u, 0.9) * 0.8;
  if (smoke > 0.04) {
    const sr = r * (0.9 + u * 0.5);
    ctx.globalAlpha = smoke;
    ctx.drawImage(billow(tint(p.color, -0.82)), x + ux * r * (0.5 + u) - sr, y + uy * r * (0.5 + u) - sr, sr * 2, sr * 2);
  }
  const heat = Math.max(0, 1 - Math.pow(u / 0.74, 1.6));
  if (heat <= 0.01) return;
  // Cooling: its colour darkens in two steps as it climbs (each step is a set
  // of sprites to build, so they are few).
  const cool = Math.round(Math.min(1, Math.max(0, (u - 0.25) / 0.45)) * 2) / 2;
  const flick = Math.floor(p.age * 13 + p.shape * 11);
  const look = flick % FLAME_LOOKS;
  const body = flameBody(tint(p.color, -0.12 - cool * 0.4), tint(mix(p.color, p.alt, 0.5), -cool * 0.45), look);
  const k = r / FLAME_GIRTH * 0.62;
  const stretch = 1 + Math.min(0.7, bend * 0.45) + 0.08 * Math.sin(p.age * 31 + p.shape * TAU);
  ctx.save();
  // From its foot, a little below its middle.
  ctx.translate(x - ux * r * 0.5, y - uy * r * 0.5);
  ctx.rotate(Math.atan2(ux, -uy));
  ctx.scale(((flick >> 2) & 1 ? -1 : 1) * k, k * stretch);
  ctx.globalAlpha = a * heat;
  ctx.drawImage(body, -FLAME_W / 2, -FLAME_H * FLAME_FOOT);
  const hot = heat * (0.3 + 0.7 * Math.max(0, 1 - u / 0.42));
  if (hot > 0.03) {
    ctx.globalAlpha = a * hot;
    ctx.drawImage(flameHeart(p.alt, look), HEART.x - FLAME_W / 2, HEART.y - FLAME_H * FLAME_FOOT);
  }
  ctx.restore();
}

/** A drop of liquid in flight — blood, mostly: heavy, dark and wet. It is
 *  drawn out along its path into a tear, a round head and a tail thinning
 *  behind it (a fast one a long string, a slow one nearly round), its body in
 *  its colour over a darker skin, and a glint of the lamp on its head. */
function drawDrop(ctx: Ctx, cam: Camera, p: Particle, x: number, y: number, s: number, a: number): void {
  const T = 0.045;
  const back = project(cam, p.x - p.vx * T, p.y - p.vy * T, Math.max(0, p.z - p.vz * T));
  const dx = x - back.x;
  const dy = y - back.y;
  const tail = s * 1.2 + Math.min(s * 7, Math.hypot(dx, dy));
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.atan2(dy, dx));
  const tear = (r: number) => {
    ctx.beginPath();
    ctx.moveTo(-tail - r * 0.2, 0);
    ctx.quadraticCurveTo(-r * 0.6, -r * 0.92, 0, -r);
    ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
    ctx.quadraticCurveTo(-r * 0.6, r * 0.92, -tail - r * 0.2, 0);
    ctx.fill();
  };
  ctx.globalAlpha = a;
  ctx.fillStyle = tint(p.color, -0.55);
  tear(s * 1.12);
  ctx.fillStyle = p.color;
  tear(s * 0.92);
  // The lamp is up and behind the top of the screen: its glint sits on that
  // side of the head, whichever way the drop flies.
  ctx.rotate(-Math.atan2(dy, dx));
  ctx.globalAlpha = a * 0.85;
  ctx.fillStyle = '#ffe9e2';
  ctx.beginPath();
  ctx.ellipse(-s * 0.3, -s * 0.38, s * 0.3, s * 0.2, -0.6, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** The dark a big light stands in. Light added onto a cream sheet burns out
 *  to white at once; with the sheet darkened under it first — the way a bright
 *  thing darkens what is round it to the eye — it keeps its colour. */
function underLight(ctx: Ctx, cam: Camera, e: Ent): void {
  const halo = (color: string, x: number, y: number, rx: number, ry: number, a: number) => {
    if (a < 0.02) return;
    ctx.globalAlpha = a;
    dab(ctx, tint(color, -0.74), x, y, rx, ry);
  };
  switch (e.t) {
    case 'flash': {
      if (e.lance > 0) return;
      const u = e.age / e.life;
      halo(e.color, e.x, e.y, e.r * 3.4, e.r * 2.9, 0.5 * (1 - u));
      return;
    }
    case 'orb': {
      const s = orbSwell(e);
      const c = project(cam, e.x, e.y, e.z);
      halo(e.color, c.x, c.y, e.r * s * c.k * 2.6, e.r * s * c.k * 2.6, 0.55 * Math.min(1, s));
      return;
    }
    case 'dome': {
      const u = e.age / e.life;
      const r = e.r0 + (e.r1 - e.r0) * easeOut(u);
      halo(e.color, e.x, e.y - r * 0.2, r * 1.5, r * 1.4, 0.4 * Math.pow(1 - u, 1.5));
      return;
    }
    case 'pillar': {
      const u = e.age / e.life;
      halo(e.color, e.x, e.y, e.r * 3, e.r * 2.5, 0.42 * Math.max(0, 1 - u));
      return;
    }
    case 'sigil':
      // The mark's own dark, and what of it is solid (an eye's body, a column's sand).
      solidSigil(ctx, cam, e);
      return;
    case 'hole': {
      // Light falls into it: the table under it and the air round it go dark.
      if (e.age >= e.life - e.burst) {
        // Let go: the dark it held spreads with its flung arcs and fades, so
        // the release keeps its amber on the cream instead of burning white.
        const u = Math.min(1, (e.age - (e.life - e.burst)) / Math.max(0.05, e.burst));
        const c = project(cam, e.x, e.y, e.z);
        ctx.globalAlpha = 0.6 * (1 - u);
        dab(ctx, '#0b0714', c.x, c.y, e.r * c.k * (4 + 5 * u));
        return;
      }
      const s = holeSize(e);
      if (s <= 0.02) return;
      const c = project(cam, e.x, e.y, e.z);
      const sh = shadowOf(e.x, e.y, e.z);
      ctx.globalAlpha = 0.5 * Math.min(1, s);
      dab(ctx, '#000000', sh.x, sh.y, e.r * s * 3.2, e.r * s * 2.6);
      ctx.globalAlpha = 0.66 * Math.min(1, s);
      dab(ctx, '#05030a', c.x, c.y, e.r * s * c.k * 5);
      return;
    }
    case 'web': {
      // The deep indigo the web is strung on, as in the item's art.
      const { shoot, wind, shown } = webState(e);
      if (shown <= 0.02) return;
      const rr = e.r * (0.5 + 0.85 * shoot) * (1 - 0.2 * wind);
      ctx.globalAlpha = shown * Math.min(1, shoot * 1.5);
      put(ctx, deepPool(e.deep), e.x, e.y, rr);
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Light — drawn second, added onto itself.
// ---------------------------------------------------------------------------

/** A streak with its head at (x, y), flying along `angle`, `len` long. */
function streakAt(ctx: Ctx, color: string, x: number, y: number, angle: number, len: number, thick: number, a: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = a;
  ctx.drawImage(streak(color), -len * 0.95, -thick / 2, len, thick);
  ctx.restore();
}

/** What a particle gives off. */
function lightParticle(ctx: Ctx, cam: Camera, p: Particle): void {
  const a = fade(p);
  if (a <= 0) return;
  const pr = project(cam, p.x, p.y, p.z);
  const s = p.size * pr.k;
  switch (p.kind) {
    case 'spark': {
      // A streak along its own motion; a spent spark is a mote going out.
      if (p.landed) {
        ctx.globalAlpha = a * 0.55;
        put(ctx, glow(p.color), pr.x, pr.y, s * 1.5);
        return;
      }
      const T = 0.05;
      const t = project(cam, p.x - p.vx * T, p.y - p.vy * T, Math.max(0, p.z - p.vz * T));
      const dx = pr.x - t.x;
      const dy = pr.y - t.y;
      streakAt(ctx, p.color, pr.x, pr.y, Math.atan2(dy, dx), Math.max(Math.hypot(dx, dy), s * 2.2) + s * 2, s * 2.8, a);
      return;
    }
    case 'ember': {
      // A mote of light that twinkles as it drifts.
      const r = s * (0.8 + 0.3 * Math.sin(p.age * 22 + p.shape * TAU));
      ctx.globalAlpha = a;
      put(ctx, glow(p.color), pr.x, pr.y, r * 3.4);
      return;
    }
    case 'shard':
      ctx.globalAlpha = a * 0.34;
      put(ctx, glow(p.color), pr.x, pr.y, s * 2);
      return;
    case 'cross': case 'star':
      ctx.globalAlpha = a * 0.6;
      put(ctx, glow(p.color), pr.x, pr.y, s * 2.6);
      return;
    case 'casing':
      // Hot brass: it catches the muzzle's light for the first of its flight.
      ctx.globalAlpha = a * 0.3 * Math.max(0, 1 - p.age / 0.35);
      if (ctx.globalAlpha > 0.01) put(ctx, glow(p.color), pr.x, pr.y, s * 2.2);
      return;
    case 'flame': {
      // What it gives off: a hot heart, and a little light on what is round it.
      const u = p.age / p.life;
      const heat = Math.max(0, 1 - Math.pow(u / 0.6, 1.4));
      if (heat <= 0.01) return;
      const r = s * (1 + u * 1.25);
      ctx.globalAlpha = a * heat * 0.12;
      put(ctx, glow(p.color), pr.x, pr.y, r * 2.2);
      ctx.globalAlpha = a * heat * heat * 0.32;
      put(ctx, glow(p.alt), pr.x, pr.y + r * 0.2, r * 0.7);
      return;
    }
  }
}

/** A shockwave: a ring of light running out along the table (or lifting off
 *  it), hot at its front and soft behind. */
function lightRing(ctx: Ctx, cam: Camera, e: Ring): void {
  const u = e.age / e.life;
  const a = Math.min(1, u / 0.1) * Math.pow(1 - u, 1.9);
  if (a < 0.02) return;
  const p = project(cam, e.x, e.y, e.z);
  const r = (e.r0 + (e.r1 - e.r0) * easeOut(u)) * p.k;
  const w = Math.max(0.8, e.width * (1 - u * 0.5)) * p.k;
  if (e.dashed) ctx.setLineDash([w * 3.2, w * 2.4]);
  // Mostly glow: a wide soft band of the colour, and only a thread of white
  // at its front — a wave of light, not a drawn circle.
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.strokeStyle = e.color;
  ctx.globalAlpha = a * 0.09;
  ctx.lineWidth = w * 10;
  ctx.stroke();
  ctx.globalAlpha = a * 0.16;
  ctx.lineWidth = w * 5;
  ctx.stroke();
  ctx.strokeStyle = tint(e.color, 0.25);
  ctx.globalAlpha = a * 0.5;
  ctx.lineWidth = w * 1.7;
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.globalAlpha = a * 0.4;
  ctx.lineWidth = Math.max(0.6, w * 0.5);
  ctx.stroke();
  if (e.dashed) ctx.setLineDash([]);
}

/** An impact: light pooled on the table, a bloom, rays off it and a flare
 *  across the lens. A muzzle flash instead throws a tongue of it down the
 *  line of the shot. */
function lightFlash(ctx: Ctx, cam: Camera, e: Flash): void {
  const u = e.age / e.life;
  const grow = u < 0.22 ? 0.35 + (u / 0.22) * 0.8 : 1.15 - (u - 0.22) * 0.3;
  const a = u < 0.4 ? 1 : 1 - (u - 0.4) / 0.6;
  const c = project(cam, e.x, e.y, e.z);
  const R = e.r * grow * c.k;
  const light = glow(e.color);
  ctx.globalAlpha = a * 0.5;
  put(ctx, light, e.x, e.y, R * 3.4, R * 2.8);
  if (e.lance > 0) {
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(e.rot);
    ctx.globalAlpha = a;
    ctx.drawImage(light, -R * 0.7, -R * 0.8, R * (2.4 + e.lance * 1.7), R * 1.6);
    ctx.globalAlpha = a * 0.8;
    ctx.drawImage(light, -R * 0.3, -R * 1.9, R * 0.9, R * 3.8);
    ctx.restore();
  } else {
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(e.rot);
    ctx.globalAlpha = a;
    ctx.drawImage(rays(e.color), -R * 2.5, -R * 2.5, R * 5, R * 5);
    ctx.restore();
    // The flare: a line of light across the lens.
    ctx.globalAlpha = a * 0.7;
    put(ctx, light, c.x, c.y, R * 5.2, R * 0.34);
  }
  ctx.globalAlpha = a;
  put(ctx, light, c.x, c.y, R * 2);
}

function lightBolt(ctx: Ctx, cam: Camera, b: Bolt): void {
  if (b.head === 'glob') {
    lightGlob(ctx, cam, b);
    return;
  }
  const n = b.tail.length / 3;
  if (n < 1) return;
  const pts: { x: number; y: number; k: number }[] = [];
  for (let i = 0; i < n; i++) pts.push(project(cam, b.tail[i * 3], b.tail[i * 3 + 1], b.tail[i * 3 + 2]));
  ctx.lineCap = 'round';
  // The comet's tail: a soft sleeve of the colour, the colour, a white core
  // near the head — but a grenade or a flask leaves only a wake of colour,
  // and nothing white-hot to hide it.
  const seen = b.head === 'grenade' || b.head === 'flask';
  for (let pass = 0; pass < (seen ? 2 : 3); pass++) {
    ctx.strokeStyle = pass === 0 ? b.color : pass === 1 ? tint(b.color, 0.3) : '#ffffff';
    // (A thing's wake stops short of it, so no light lies over its body.)
    for (let i = 1; i < (seen ? n - 2 : n); i++) {
      const f = i / n;
      if (pass === 2 && f < 0.5) continue;
      const w = b.size * pts[i].k * f * (seen ? 0.7 : 1.5);
      ctx.globalAlpha = (pass === 0 ? f * 0.3 : f * 0.9) * (seen ? 0.6 : 1);
      ctx.lineWidth = pass === 0 ? w * 2.6 : pass === 1 ? w : w * 0.45;
      line(ctx, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
    }
  }
  if (boltPhase(b).phase !== 'fly') return;
  const head = pts[n - 1];
  const r = b.size * head.k;
  const light = glow(b.color);
  // A thing thrown is mostly itself — a little light about it, a spark of
  // fuse; a bolt of energy is all light.
  const thing = b.head === 'ball' || b.head === 'crystal' || b.head === 'grenade' || b.head === 'flask';
  // Its light on the table as it passes over.
  ctx.globalAlpha = (thing ? 0.18 : 0.34) / (1 + b.z / 140);
  put(ctx, light, b.x, b.y, b.size * 5.5, b.size * 4.4);
  if (thing) {
    // A grenade or a flask is seen, not lit: only a breath of light about it
    // (the fire glowing in a flask's glass a little more).
    ctx.globalAlpha = b.head === 'grenade' ? 0.14 : b.head === 'flask' ? 0.4 : 0.55;
    put(ctx, light, head.x, head.y, r * (b.head === 'grenade' ? 1.9 : 2.6));
    return;
  }
  if (b.head === 'plasma') {
    const boil = plasma(b.color);
    ctx.globalAlpha = 0.7;
    put(ctx, light, head.x, head.y, r * 3.6);
    for (const [spin, size] of [[7, 1.5], [-9, 1.2]]) {
      ctx.save();
      ctx.translate(head.x, head.y);
      ctx.rotate(b.age * spin);
      ctx.globalAlpha = 1;
      ctx.drawImage(boil, -r * size, -r * size, r * size * 2, r * size * 2);
      ctx.restore();
    }
    ctx.globalAlpha = 0.9;
    put(ctx, light, head.x, head.y, r * 1.2);
    return;
  }
  ctx.globalAlpha = 1;
  put(ctx, light, head.x, head.y, r * 4.2);
  put(ctx, light, head.x, head.y, r * 1.8);
}

/** Where a thrown thing is in its life: swelling in the thrower's hand (`u`
 *  of its lead), in flight, lying armed where it landed (`u` of its rest), or
 *  gone. */
function boltPhase(b: Bolt): { phase: 'lead' | 'fly' | 'rest' | 'gone'; u: number } {
  const lead = b.lead ?? 0;
  const t = b.age - lead;
  if (t < 0) return { phase: 'lead', u: b.age / lead };
  if (t < b.dur) return { phase: 'fly', u: t / b.dur };
  const rest = b.rest ?? 0;
  if (t < b.dur + rest) return { phase: 'rest', u: (t - b.dur) / rest };
  return { phase: 'gone', u: 1 };
}

const bump = (u: number, at: number, width: number) => Math.exp(-(((u - at) / width) ** 2));

/** How a thrown thing's head is drawn, across and along: it swells into being
 *  in the hand; an armed bomb squats where it lands, then throbs — two beats,
 *  and a last swelling as it goes. `beat` is how hard it is throbbing. */
function headScale(b: Bolt): { sx: number; sy: number; beat: number } {
  const { phase, u } = boltPhase(b);
  if (phase === 'lead') {
    const e = 0.15 + 0.85 * easeOut(u);
    return { sx: e, sy: e, beat: 0 };
  }
  if (phase !== 'rest') return { sx: 1, sy: 1, beat: 0 };
  const land = Math.max(0, 1 - u / 0.2);
  const beat = bump(u, 0.36, 0.08) + 0.85 * bump(u, 0.62, 0.08) + Math.pow(u, 4);
  return { sx: 1 + 0.3 * land + 0.2 * beat, sy: 1 - 0.32 * land + 0.2 * beat, beat };
}

/** The body of a thing thrown, tumbling at the head of its flight. */
function solidBolt(ctx: Ctx, cam: Camera, b: Bolt): void {
  if (b.head === 'glob') {
    solidGlob(ctx, cam, b);
    return;
  }
  const { phase } = boltPhase(b);
  if (phase === 'gone' || (b.head !== 'ball' && b.head !== 'crystal' && b.head !== 'grenade' && b.head !== 'flask')) return;
  const turn = b.age * (b.spin ?? 12);
  // The ink each face prints in: a shell's grooves and fuse dark, a flask's
  // cork and the dragon stamped on it brown.
  const flask = b.head === 'flask';
  const body = particle({
    kind: flask ? 'scrap' : b.head === 'crystal' ? 'shard' : 'casing', x: b.x, y: b.y, z: b.z,
    size: b.size * headScale(b).sx, rot: turn * 0.6, flip: turn, shape: 0.99, color: b.alt, alt: flask ? '#6b4428' : b.color,
  });
  drawSolid(ctx, cam, body, b.head, 1);
}

/** A glob of blood — Lady Geist's essence: a heavy, glossy bead drawn out
 *  along its flight with a smear of dark behind it, which squats where it
 *  lands and throbs there, the card darkening under it, until it bursts. */
function solidGlob(ctx: Ctx, cam: Camera, b: Bolt): void {
  const { phase } = boltPhase(b);
  if (phase === 'gone') return;
  const { sx, sy, beat } = headScale(b);
  const dark = tint(b.color, -0.45);
  const n = b.tail.length / 3;
  if (phase === 'fly' && n > 1) {
    ctx.lineCap = 'round';
    ctx.strokeStyle = dark;
    let prev = project(cam, b.tail[0], b.tail[1], b.tail[2]);
    for (let i = 1; i < n; i++) {
      const f = i / n;
      const q = project(cam, b.tail[i * 3], b.tail[i * 3 + 1], b.tail[i * 3 + 2]);
      ctx.globalAlpha = 0.75 * f * f;
      ctx.lineWidth = b.size * q.k * f * 1.3;
      line(ctx, prev.x, prev.y, q.x, q.y);
      prev = q;
    }
  }
  const pr = project(cam, b.x, b.y, b.z);
  const r = b.size * pr.k;
  if (phase === 'rest') {
    // The card darkens round it as it throbs.
    ctx.globalAlpha = 0.3 + 0.35 * Math.min(1, beat);
    dab(ctx, tint(b.color, -0.7), b.x, b.y + r * 0.3, r * (2.6 + beat), r * (2.1 + beat));
  }
  // Drawn out along its flight, like any bead in the air.
  let angle = 0;
  let stretch = 1;
  if (phase === 'fly' && n > 1) {
    const q = project(cam, b.tail[(n - 2) * 3], b.tail[(n - 2) * 3 + 1], b.tail[(n - 2) * 3 + 2]);
    const dx = pr.x - q.x;
    const dy = pr.y - q.y;
    angle = Math.atan2(dy, dx);
    stretch = 1 + Math.min(0.9, Math.hypot(dx, dy) / Math.max(1, r * 2.4));
  }
  ctx.save();
  ctx.translate(pr.x, pr.y);
  ctx.rotate(angle);
  ctx.globalAlpha = 1;
  const rx = r * sx;
  const ry = r * sy;
  ctx.drawImage(ball(b.color, b.alt), -rx * (2 * stretch - 1), -ry, rx * 2 * stretch, ry * 2);
  ctx.restore();
  // Wet: a hard glint high on it.
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(pr.x - rx * 0.32, pr.y - ry * 0.4, rx * 0.22, ry * 0.12, -0.6, 0, TAU);
  ctx.fill();
}

/** What a glob of essence gives off: a little of its hot heart, and a pulse
 *  of it with every beat once it is armed. */
function lightGlob(ctx: Ctx, cam: Camera, b: Bolt): void {
  const { phase } = boltPhase(b);
  if (phase === 'gone') return;
  const pr = project(cam, b.x, b.y, b.z);
  const r = b.size * pr.k;
  const { beat } = headScale(b);
  ctx.globalAlpha = phase === 'rest' ? 0.2 + 0.45 * Math.min(1, beat) : 0.22;
  put(ctx, glow(b.alt), pr.x, pr.y, r * (2.2 + beat * 1.4));
}

/** Blood erupting out of a card, painted like the fire: flat, glossy colour
 *  with a lit edge and a dark one. First the wet pool it stands in; then the
 *  crown — a ring of it thrown up round the foot, its rim torn into points
 *  each carrying a bead — and the column shot up out of the middle with a
 *  heavy gob at its head. The crown rises and spreads and falls; the column
 *  shoots up, then drains away from its foot. */
function paintGush(ctx: Ctx, cam: Camera, e: Gush): void {
  const u = e.age / e.life;
  const a = u < 0.8 ? 1 : (1 - u) / 0.2;
  if (a <= 0) return;
  const rng = seeded(Math.floor(e.seed * 1e9) + 7);
  const dark = tint(e.color, -0.5);
  const lit = tint(e.color, 0.38);
  // The pool it stands in, spreading.
  const pool = e.r * (0.45 + 0.25 * easeOut(Math.min(1, u * 3)));
  ctx.globalAlpha = a * 0.9;
  dab(ctx, dark, e.x, e.y, pool * 1.25, pool * 1.1);
  // The crown.
  const uc = Math.min(1, u / 0.8);
  const R = e.r * (0.28 + 0.72 * easeOut(uc));
  const H = e.h * 0.42 * Math.sin(Math.PI * Math.min(1, uc * 1.05));
  const N = 14;
  const rim: number[] = [];
  const tips: { x: number; y: number; k: number }[] = [];
  for (let i = 0; i < N; i++) {
    const th = (i / N) * TAU + rng() * 0.3;
    const reach = 1.12 + rng() * 0.22;
    const high = 0.75 + rng() * 0.6;
    const valley = th - (TAU / N) * 0.5;
    const v = project(cam, e.x + Math.cos(valley) * R * 1.02, e.y + Math.sin(valley) * R * 1.02, H * 0.5);
    const t = project(cam, e.x + Math.cos(th) * R * reach, e.y + Math.sin(th) * R * reach, H * high);
    rim.push(v.x, v.y, t.x, t.y);
    tips.push(t);
  }
  if (H > 1) {
    ctx.beginPath();
    ctx.moveTo(rim[0], rim[1]);
    for (let i = 2; i < rim.length; i += 2) ctx.lineTo(rim[i], rim[i + 1]);
    ctx.closePath();
    // The hole in its middle, down to the table.
    const inner = R * 0.78;
    ctx.moveTo(e.x + inner, e.y);
    ctx.arc(e.x, e.y, inner, 0, TAU, true);
    ctx.globalAlpha = a;
    ctx.fillStyle = e.color;
    ctx.fill('evenodd');
    ctx.lineJoin = 'round';
    ctx.strokeStyle = dark;
    ctx.lineWidth = 2;
    ctx.globalAlpha = a * 0.7;
    ctx.stroke();
    // Wet: the light caught along its rim.
    ctx.beginPath();
    ctx.moveTo(rim[0], rim[1]);
    for (let i = 2; i < rim.length; i += 2) ctx.lineTo(rim[i], rim[i + 1]);
    ctx.closePath();
    ctx.strokeStyle = lit;
    ctx.lineWidth = 1.2;
    ctx.globalAlpha = a * 0.6;
    ctx.stroke();
    ctx.globalAlpha = a;
    const bead = ball(e.color, e.alt);
    for (const t of tips) {
      const br = e.r * 0.06 * t.k * (0.8 + 0.4 * rng());
      ctx.drawImage(bead, t.x - br, t.y - br, br * 2, br * 2);
    }
  }
  // The column: up fast, then draining from its foot.
  const top = e.h * easeOut(Math.min(1, u / 0.38)) * (1 - 0.25 * Math.max(0, (u - 0.6) / 0.4));
  const foot = e.h * Math.pow(Math.max(0, (u - 0.38) / 0.62), 1.4);
  if (top - foot > 2) {
    const pb = project(cam, e.x, e.y, foot);
    const pt = project(cam, e.x, e.y, top);
    const dx = pt.x - pb.x;
    const dy = pt.y - pb.y;
    const L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L;
    const ny = dx / L;
    const wb = e.r * 0.44 * pb.k * (foot > 0 ? 0.65 : 1);
    const wt = e.r * 0.24 * pt.k;
    const side = (w0: number, w1: number, f: number) => {
      ctx.beginPath();
      ctx.moveTo(pb.x + nx * w0 * f, pb.y + ny * w0 * f);
      ctx.quadraticCurveTo(pb.x + dx * 0.5 + nx * (w0 + w1) * 0.32 * f, pb.y + dy * 0.5 + ny * (w0 + w1) * 0.32 * f, pt.x + nx * w1 * f, pt.y + ny * w1 * f);
      ctx.lineTo(pt.x - nx * w1, pt.y - ny * w1);
      ctx.quadraticCurveTo(pb.x + dx * 0.5 - nx * (w0 + w1) * 0.32, pb.y + dy * 0.5 - ny * (w0 + w1) * 0.32, pb.x - nx * w0, pb.y - ny * w0);
      ctx.closePath();
      ctx.fill();
    };
    ctx.globalAlpha = a;
    ctx.fillStyle = dark;
    side(wb, wt, 1);
    ctx.fillStyle = e.color;
    side(wb * 0.8, wt * 0.8, 0.55);
    // Its lit side: a streak of light down it.
    ctx.strokeStyle = lit;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, wt * 0.35);
    ctx.globalAlpha = a * 0.75;
    line(ctx, pb.x - nx * wb * 0.45 + dx * 0.15, pb.y - ny * wb * 0.45 + dy * 0.15, pt.x - nx * wt * 0.4, pt.y - ny * wt * 0.4);
    // The gob at its head.
    const gr = e.r * 0.27 * pt.k * (1 + 0.15 * Math.sin(u * 20));
    ctx.globalAlpha = a;
    ctx.drawImage(ball(e.color, e.alt), pt.x - gr, pt.y - gr * 1.1, gr * 2, gr * 2.1);
  }
}

function lightTracer(ctx: Ctx, cam: Camera, e: Tracer): void {
  const t = tracerEnds(e);
  const h = project(cam, t.hx, t.hy, e.z);
  const tl = project(cam, t.tx, t.ty, e.z);
  const w = e.width * h.k;
  const dx = h.x - tl.x;
  const dy = h.y - tl.y;
  streakAt(ctx, e.color, h.x, h.y, Math.atan2(dy, dx), Math.hypot(dx, dy) + w * 3, w * 3.4, t.a);
  ctx.globalAlpha = t.a * 0.9;
  put(ctx, glow(e.color), h.x, h.y, w * 3);
}

/** How full an orb is: it swells out past its size, settles, and collapses. */
function orbSwell(e: Orb): number {
  const u = e.age / e.life;
  if (u < 0.2) {
    const t = u / 0.2;
    return 1.18 * t * (2 - t);
  }
  if (u < 0.34) return 1.18 - 0.18 * ((u - 0.2) / 0.14);
  if (u < 0.72) return 1 + 0.04 * Math.sin(e.age * 34);
  const t = (u - 0.72) / 0.28;
  return Math.max(0, 1 - t * t);
}

/** A ball of plasma with lights racing round it: each a bright head on a
 *  tilted hoop, dragging a tail of itself that thins away behind — dimmer
 *  where the hoop passes the far side of the ball. */
function lightOrb(ctx: Ctx, cam: Camera, e: Orb): void {
  const s = orbSwell(e);
  if (s <= 0.02) return;
  const c = project(cam, e.x, e.y, e.z);
  const R = e.r * s * c.k;
  const view = [cam.cx - e.x, cam.cy - e.y, cam.f - e.z];
  const a = Math.min(1, s * 1.4);
  const light = glow(e.color);
  ctx.globalAlpha = a * 0.6;
  put(ctx, light, c.x, c.y, R * 2.7);
  // The ball itself: two sheets of plasma turned against each other.
  const boil = plasma(e.color);
  for (const [spin, size] of [[3.1, 1.3], [-4.4, 1.05]]) {
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(e.age * spin + e.seed * TAU);
    ctx.globalAlpha = a;
    ctx.drawImage(boil, -R * size, -R * size, R * size * 2, R * size * 2);
    ctx.restore();
  }
  ctx.globalAlpha = a * 0.75;
  put(ctx, light, c.x, c.y, R * 0.85);
  // The comets. A tail is cut into a few runs, each fainter than the last.
  const RUNS = 7;
  const STEPS = 3;
  const TAIL = 2.5;                                   // radians of hoop behind the head
  const w = Math.max(1.4, R * 0.085);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < e.hoops; i++) {
    const tilt = 0.5 + ((e.seed * 7 + i * 0.37) % 1) * 0.75;
    const turn = e.seed * TAU + i * 2.3;
    const dir = i % 2 ? -1 : 1;
    const head = e.seed * 9 + i * 2.1 + e.spin * e.age * dir;
    // The hoop's plane: one axis in the table plane, one tipped up out of it.
    const ux = Math.cos(turn), uy = Math.sin(turn);
    const wx = -Math.sin(turn) * Math.cos(tilt), wy = Math.cos(turn) * Math.cos(tilt), wz = Math.sin(tilt);
    const rad = e.r * s * (1.42 + i * 0.16);
    const at = (th: number) => {
      const ox = (Math.cos(th) * ux + Math.sin(th) * wx) * rad;
      const oy = (Math.cos(th) * uy + Math.sin(th) * wy) * rad;
      const oz = Math.sin(th) * wz * rad;
      const p = project(cam, e.x + ox, e.y + oy, Math.max(0, e.z + oz));
      return { x: p.x, y: p.y, near: ox * view[0] + oy * view[1] + oz * view[2] >= 0 };
    };
    for (let run = 0; run < RUNS; run++) {
      const f = 1 - run / RUNS;                        // 1 at the head, falling along the tail
      const th0 = head - dir * (run / RUNS) * TAIL;
      ctx.beginPath();
      let near = true;
      for (let k = 0; k <= STEPS; k++) {
        const p = at(th0 - dir * (k / STEPS) * (TAIL / RUNS));
        if (k === 0) { ctx.moveTo(p.x, p.y); near = p.near; } else ctx.lineTo(p.x, p.y);
      }
      const seen = a * f * f * (near ? 1 : 0.4);
      ctx.globalAlpha = seen * 0.4;
      ctx.strokeStyle = e.color;
      ctx.lineWidth = w * 3.2 * (0.4 + 0.6 * f);
      ctx.stroke();
      ctx.globalAlpha = seen;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = w * (0.3 + 0.7 * f);
      ctx.stroke();
    }
    const h = at(head);
    ctx.globalAlpha = a * (h.near ? 1 : 0.45);
    put(ctx, light, h.x, h.y, w * 4.2);
  }
}

/** A bubble of force on the table. Its level circles stay circles to this
 *  camera — each one higher, smaller and further up the screen — so the
 *  dome's outline is the envelope of that stack. */
function lightDome(ctx: Ctx, cam: Camera, e: Dome): void {
  const u = e.age / e.life;
  const r = e.r0 + (e.r1 - e.r0) * easeOut(u);
  const a = Math.min(1, u / 0.08) * Math.pow(1 - u, 1.5);
  if (a <= 0.01) return;
  const LEVELS = 8;
  const levels: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i <= LEVELS; i++) {
    const phi = (Math.PI / 2) * (1 - i / LEVELS);     // from the table up to the crown
    const p = project(cam, e.x, e.y, r * Math.cos(phi));
    levels.push({ x: p.x, y: p.y, r: r * Math.sin(phi) * p.k });
  }
  const DIRS = 48;
  const outline: number[] = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let k = 0; k < DIRS; k++) {
    const th = (k / DIRS) * TAU;
    const dx = Math.cos(th), dy = Math.sin(th);
    let best = levels[0];
    let reach = -Infinity;
    for (const l of levels) {
      const s = l.x * dx + l.y * dy + l.r;
      if (s > reach) { reach = s; best = l; }
    }
    const px = best.x + dx * best.r;
    const py = best.y + dy * best.r;
    outline.push(px, py);
    if (px < x0) x0 = px;
    if (px > x1) x1 = px;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
  }
  // Its light on the table, then the shell itself, stretched over its outline.
  ctx.globalAlpha = a * 0.35;
  put(ctx, glow(e.color), e.x, e.y, r * 1.3, r * 1.05);
  ctx.globalAlpha = a;
  ctx.drawImage(bubble(e.color), x0, y0, x1 - x0, y1 - y0);
  poly(ctx, outline);
  ctx.lineJoin = 'round';
  ctx.globalAlpha = a * 0.5;
  ctx.strokeStyle = e.color;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.globalAlpha = a * 0.7;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.2;
  ctx.stroke();
}

/** A column of light: shot up off the table, widening as it nears the lens,
 *  hot down its middle and fading at the top. */
function lightPillar(ctx: Ctx, cam: Camera, e: Pillar): void {
  const u = e.age / e.life;
  const h = e.h * easeOut(u / 0.2);
  const thin = u < 0.3 ? 1 : Math.max(0, 1 - (u - 0.3) / 0.7);
  const a = Math.pow(thin, 1.2) * Math.min(1, u / 0.04);
  if (a <= 0.01 || h < 2) return;
  const r = e.r * (0.3 + 0.7 * thin);
  const top = project(cam, e.x, e.y, h);
  const ax = top.x - e.x;
  const ay = top.y - e.y;
  const L = Math.hypot(ax, ay) || 1;
  const nx = -ay / L;
  const ny = ax / L;
  const rt = r * top.k * 1.3;
  // The light it throws on the table round its foot.
  ctx.globalAlpha = a * 0.8;
  put(ctx, glow(e.color), e.x, e.y, r * 2.8, r * 2.2);
  // The column: the beam, stood on its foot and turned along the axis.
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(Math.atan2(ax, -ay));
  ctx.globalAlpha = a;
  ctx.drawImage(beam(e.color, '#ffffff'), -rt, -L, rt * 2, L);
  ctx.restore();
  // Streaks of it climbing: they give the column its direction and speed.
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1, r * 0.08);
  for (let i = 0; i < 5; i++) {
    const lane = ((i * 0.37 + 0.13) % 1) * 2 - 1;                  // −1..1 across the column
    const t0 = (e.age * (2.2 + (i % 3) * 0.7) + i * 0.23) % 1;
    const t1 = Math.min(1, t0 + 0.2);
    const w0 = rt * (BEAM_TAPER + (1 - BEAM_TAPER) * t0) * lane * 0.7;
    const w1 = rt * (BEAM_TAPER + (1 - BEAM_TAPER) * t1) * lane * 0.7;
    ctx.globalAlpha = a * 0.7 * (1 - t0);
    line(ctx, e.x + ax * t0 + nx * w0, e.y + ay * t0 + ny * w0, e.x + ax * t1 + nx * w1, e.y + ay * t1 + ny * w1);
  }
}

/** A curtain of light standing on a line of the table: brightest at its
 *  foot and in its middle, thinning to nothing at its top and at either end. */
function lightWall(ctx: Ctx, cam: Camera, e: Wall): void {
  const u = e.age / e.life;
  const h = e.h * easeOut(u / 0.22);
  const a = Math.pow(1 - u, 1.3) * Math.min(1, u / 0.05);
  if (a <= 0.01 || h < 2) return;
  const SLICES = 9;
  const foot = (t: number) => ({ x: e.a.x + (e.b.x - e.a.x) * t, y: e.a.y + (e.b.y - e.a.y) * t });
  const mid = foot(0.5);
  const top = project(cam, mid.x, mid.y, h);
  const up = ctx.createLinearGradient(mid.x, mid.y, top.x, top.y);
  up.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
  up.addColorStop(0.14, withAlpha(tint(e.color, 0.3), 0.6));
  up.addColorStop(1, withAlpha(e.color, 0));
  ctx.fillStyle = up;
  for (let i = 0; i < SLICES; i++) {
    const t0 = i / SLICES;
    const t1 = (i + 1) / SLICES + 0.004;
    const f0 = foot(t0);
    const f1 = foot(t1);
    // Taller in the middle than at its ends, like a flame along the cut.
    const rise = (t: number) => h * (0.35 + 0.65 * Math.sin(Math.PI * t));
    const p0 = project(cam, f0.x, f0.y, rise(t0));
    const p1 = project(cam, f1.x, f1.y, rise(t1));
    ctx.beginPath();
    ctx.moveTo(f0.x, f0.y);
    ctx.lineTo(f1.x, f1.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.lineTo(p0.x, p0.y);
    ctx.closePath();
    ctx.globalAlpha = a * Math.sin(Math.PI * (t0 + 0.5 / SLICES));
    ctx.fill();
  }
  // Its foot: a line of light along the cut, hot at its heart.
  const light = glow(e.color);
  const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
  ctx.save();
  ctx.translate(mid.x, mid.y);
  ctx.rotate(Math.atan2(e.b.y - e.a.y, e.b.x - e.a.x));
  ctx.globalAlpha = a;
  ctx.drawImage(light, -len * 0.62, -7, len * 1.24, 14);
  ctx.globalAlpha = a * 0.6;
  ctx.drawImage(light, -len * 0.5, -20, len, 40);
  ctx.restore();
}

function lightLightning(ctx: Ctx, cam: Camera, e: Lightning): void {
  const u = e.age / e.life;
  // It stutters: bright, nearly out, bright again, then gone.
  const flicker = u < 0.12 ? u / 0.12 : u < 0.3 ? 1 - ((u - 0.12) / 0.18) * 0.75 : u < 0.45 ? 0.25 + ((u - 0.3) / 0.15) * 0.75 : 1 - (u - 0.45) / 0.55;
  const a = Math.max(0, flicker);
  if (a <= 0.01) return;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const light = glow(e.color);
  const path = (pts: number[], width: number) => {
    const scr: { x: number; y: number; k: number }[] = [];
    let k = 0;
    for (let i = 0; i < pts.length; i += 3) {
      const p = project(cam, pts[i], pts[i + 1], pts[i + 2]);
      scr.push(p);
      k += p.k;
    }
    k /= scr.length;
    // The glow first, a dab at every other joint, bigger the nearer the lens.
    ctx.globalAlpha = a * 0.5;
    for (let i = 0; i < scr.length; i += 2) put(ctx, light, scr[i].x, scr[i].y, width * 5 * scr[i].k);
    ctx.beginPath();
    ctx.moveTo(scr[0].x, scr[0].y);
    for (let i = 1; i < scr.length; i++) ctx.lineTo(scr[i].x, scr[i].y);
    ctx.globalAlpha = a * 0.3;
    ctx.strokeStyle = e.color;
    ctx.lineWidth = width * 3.6 * k;
    ctx.stroke();
    ctx.globalAlpha = a;
    ctx.strokeStyle = tint(e.color, 0.35);
    ctx.lineWidth = width * k;
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = width * 0.42 * k;
    ctx.stroke();
  };
  path(e.pts, e.width);
  for (const b of e.branches) path(b, e.width * 0.5);
}

/** Stroke the current path as light: a wide soft band of `color`, the
 *  colour itself, and a thread of white down its middle. */
function glowStroke(ctx: Ctx, color: string, w: number, a: number): void {
  ctx.strokeStyle = color;
  ctx.globalAlpha = a * 0.16;
  ctx.lineWidth = w * 4.5;
  ctx.stroke();
  ctx.globalAlpha = a * 0.62;
  ctx.lineWidth = w * 1.4;
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.globalAlpha = a * 0.55;
  ctx.lineWidth = Math.max(0.5, w * 0.45);
  ctx.stroke();
}

/** How much of a ring or a column is showing: it opens out, burns, and goes out. */
function sigilShown(e: Sigil): number {
  const u = e.age / e.life;
  return Math.max(0, Math.min(1, u / 0.1) * Math.min(1, (1 - u) / 0.3));
}

const smooth = (u: number) => {
  const v = Math.min(1, Math.max(0, u));
  return v * v * (3 - 2 * v);
};

/** An eye of the mark as it is now: where (it flies in if it is moving, and
 *  bobs as it hangs), how big, how far open, how strongly it shows, and how
 *  brightly its star burns — a great eye's kindles as it opens and blazes as
 *  it goes off, when it is carried up out of the card, swelling as it fades. */
function eyeNow(e: Sigil): { x: number; y: number; z: number; r: number; open: number; a: number; blaze: number } {
  let x = e.x, y = e.y, z = e.z;
  if (e.move) {
    const m = e.move;
    const u = smooth((e.age - m.at) / Math.max(0.01, m.dur));
    x = m.x + (e.x - m.x) * u;
    y = m.y + (e.y - m.y) * u;
    z = m.z + (e.z - m.z) * u + Math.sin(Math.PI * u) * 16;
  }
  z += Math.sin(e.age * 5 + e.seed * TAU) * 2.5;
  const open = e.open ? easeOut(e.age / e.open) : Math.min(1, e.age / 0.08);
  let r = e.r;
  let a = Math.min(1, e.age / 0.07);
  let blaze = 0;
  if (e.burst != null && e.age >= e.burst) {
    const u = (e.age - e.burst) / Math.max(0.01, e.life - e.burst);
    z += easeOut(u) * e.r * 2.6;
    r *= 1 + easeOut(u) * 0.7;
    a *= Math.pow(1 - u, 1.6);
    blaze = Math.max(0, 1 - u * 1.4);
  } else {
    a *= Math.min(1, (e.life - e.age) / Math.min(0.12, e.life * 0.3));
    if (e.burst != null && e.open) blaze = 0.4 * smooth((e.age - e.open * 0.5) / (e.open * 0.5));
  }
  return { x, y, z, r, open, a: Math.max(0, a), blaze };
}

/** A four-point star with curved sides, `rx` × `ry` to its points. */
function starPath(ctx: Ctx, x: number, y: number, rx: number, ry: number): void {
  const k = 0.16;
  ctx.moveTo(x, y - ry);
  ctx.quadraticCurveTo(x + rx * k, y - ry * k, x + rx, y);
  ctx.quadraticCurveTo(x + rx * k, y + ry * k, x, y + ry);
  ctx.quadraticCurveTo(x - rx * k, y + ry * k, x - rx, y);
  ctx.quadraticCurveTo(x - rx * k, y - ry * k, x, y - ry);
  ctx.closePath();
}

/** Mirage's mark, as the game's icon draws it (`public/status/djinns_mark.png`),
 *  centred on its iris, `R` to either end of the brow: the heavy brow, the
 *  upper lid's line under it with its ends flicked out, the round iris with
 *  its star cut out of it, and the lower lid drawn down to a pointed tear.
 *  `open` 0 is shut — the lids pressed together, no iris — and 1 is the icon.
 *  Fill it even-odd, for the star. */
function eyePath(ctx: Ctx, x: number, y: number, R: number, open: number): void {
  const o = 0.12 + 0.88 * open;
  const X = (u: number) => x + u * R;
  const Y = (v: number) => y + v * R;
  const L = (v: number) => y + v * o * R;
  ctx.beginPath();
  // The brow: two arcs meeting in points at either end.
  ctx.moveTo(X(-1), Y(-0.35));
  ctx.quadraticCurveTo(X(0), Y(-1.02), X(1), Y(-0.29));
  ctx.quadraticCurveTo(X(0.02), Y(-0.62), X(-1), Y(-0.35));
  ctx.closePath();
  // The upper lid.
  ctx.moveTo(X(-0.82), L(-0.1));
  ctx.quadraticCurveTo(X(0), L(-0.78), X(0.88), L(-0.03));
  ctx.quadraticCurveTo(X(0), L(-0.63), X(-0.82), L(-0.1));
  ctx.closePath();
  // The lower lid, and the tear it is drawn down to.
  ctx.moveTo(X(-0.48), L(0.19));
  ctx.quadraticCurveTo(X(-0.32), L(0.56), X(-0.1), L(0.61));
  ctx.quadraticCurveTo(X(-0.02), L(0.66), X(0), Y(0.62 * o + 0.3));
  ctx.quadraticCurveTo(X(0.02), L(0.66), X(0.1), L(0.61));
  ctx.quadraticCurveTo(X(0.32), L(0.56), X(0.48), L(0.19));
  ctx.quadraticCurveTo(X(0), L(0.66), X(-0.48), L(0.19));
  ctx.closePath();
  // The iris, the star cut out of it.
  if (open > 0.03) {
    ctx.moveTo(X(0.29), Y(0));
    ctx.ellipse(X(0), Y(0), 0.29 * R, 0.29 * R * open, 0, 0, TAU);
    starPath(ctx, X(0), Y(0), 0.15 * R, 0.15 * R * open);
  }
}

/** How high a djinn's column has climbed, and how much of it is left. */
function columnNow(e: Sigil): { top: number; fade: number } {
  const u = e.age / e.life;
  return { top: (e.h ?? 200) * easeOut(e.age / 0.24), fade: u < 0.45 ? Math.min(1, u / 0.04) : Math.max(0, 1 - (u - 0.45) / 0.55) };
}

/** The column's radius at height `z`: narrow where it touches the card,
 *  flaring as it climbs. */
const columnRadius = (e: Sigil, z: number) => e.r * (0.45 + 0.95 * Math.pow(Math.min(1, z / (e.h ?? 200)), 1.2));

/** Walk one band wound round the column from its foot to `top`: `seg` gets
 *  each stretch's two ends on the screen, how near the seat it passes (−1 the
 *  far side, 1 the near) and how far up it is (0..1). */
function columnBand(cam: Camera, e: Sigil, phase: number, top: number, steps: number,
  seg: (x0: number, y0: number, x1: number, y1: number, near: number, up: number, k: number) => void): void {
  const twist = (TAU * 1.4) / (e.h ?? 200);
  let px = 0, py = 0;
  for (let i = 0; i <= steps; i++) {
    const z = (top * i) / steps;
    const th = phase - e.age * e.spin + z * twist;
    const rad = columnRadius(e, z);
    const p = project(cam, e.x + Math.cos(th) * rad, e.y + Math.sin(th) * rad, z);
    if (i) seg(px, py, p.x, p.y, Math.sin(th), i / steps, p.k);
    px = p.x; py = p.y;
  }
}

const SAND_LOW = '#5e3c4e';
const SAND_HIGH = '#d6a463';
/** The column's body from its foot up: dust gone dark with the card it tore
 *  out of, to sand in the open. */
const SAND_TONES = ['#5a3a36', '#7a5440', '#9a6e46', '#b4864f', '#c89a5e'];

/** A billow of blown sand in `color`: a dense body with a soft edge, grained
 *  with darker and lighter specks, lit a little from the lamp's side and in
 *  shade on the other. */
function sandPuff(color: string): HTMLCanvasElement {
  return sprite(`sand|${color}`, 96, (g, s) => {
    const h = s / 2;
    const body = g.createRadialGradient(h, h, 0, h, h, h);
    body.addColorStop(0, withAlpha(color, 0.97));
    body.addColorStop(0.62, withAlpha(color, 0.92));
    body.addColorStop(0.84, withAlpha(color, 0.5));
    body.addColorStop(1, withAlpha(color, 0));
    g.fillStyle = body;
    g.fillRect(0, 0, s, s);
    g.globalCompositeOperation = 'source-atop';
    const rng = seeded(color.length * 7919 + parseInt(color.slice(1), 16));
    for (let i = 0; i < 160; i++) {
      g.fillStyle = withAlpha(tint(color, rng() < 0.5 ? -0.45 : 0.35), 0.5);
      g.fillRect(rng() * s, rng() * s, 1 + rng() * 1.5, 1 + rng() * 1.5);
    }
    const lit = g.createRadialGradient(h * 0.7, h * 0.6, 0, h * 0.7, h * 0.6, h);
    lit.addColorStop(0, withAlpha(tint(color, 0.4), 0.45));
    lit.addColorStop(1, withAlpha(tint(color, 0.4), 0));
    g.fillStyle = lit;
    g.fillRect(0, 0, s, s);
    const shade = g.createRadialGradient(h * 1.35, h * 1.45, 0, h * 1.35, h * 1.45, h);
    shade.addColorStop(0, 'rgba(20, 10, 14, 0.35)');
    shade.addColorStop(1, 'rgba(20, 10, 14, 0)');
    g.fillStyle = shade;
    g.fillRect(0, 0, s, s);
  });
}

/** What of the mark is solid, painted before the light: the dark it stands
 *  in, and an eye's own body in the mark's ink — light alone would burn out
 *  to white on the cream — or the column's bands of sand. */
function solidSigil(ctx: Ctx, cam: Camera, e: Sigil): void {
  const halo = (x: number, y: number, rx: number, a: number) => {
    if (a < 0.02) return;
    ctx.globalAlpha = a;
    dab(ctx, tint(e.color, -0.74), x, y, rx);
  };
  if (e.form === 'eye') {
    const m = eyeNow(e);
    if (m.a <= 0.01) return;
    const c = project(cam, m.x, m.y, m.z);
    const R = m.r * c.k;
    const sh = shadowOf(m.x, m.y, m.z);
    ctx.globalAlpha = 0.22 * m.a / (1 + m.z / 120);
    dab(ctx, '#000000', sh.x, sh.y, m.r * 1.1, m.r * 0.7);
    halo(c.x, c.y, R * 1.65, 0.6 * m.a);
    ctx.globalAlpha = m.a;
    ctx.fillStyle = e.color;
    eyePath(ctx, c.x, c.y, R, m.open);
    ctx.fill('evenodd');
    return;
  }
  const a = sigilShown(e);
  if (e.form === 'column') {
    const { top, fade } = columnNow(e);
    if (fade <= 0.01 || top < 2) return;
    for (let j = 0; j <= 3; j++) {
      const z = (top * j) / 3;
      const p = project(cam, e.x, e.y, z);
      halo(p.x, p.y, columnRadius(e, z) * p.k * 1.6, 0.34 * fade);
    }
    // Its body: sand and dust, a stack of billows from its foot up — each
    // level a few lobes turning with the whirl, so its edge is ragged — dense
    // and dark where it tears out of the card, thinning and paling as it
    // climbs. Painted, in sand's own colours: light would burn out to white.
    const L = 11;
    for (let j = 0; j <= L; j++) {
      const up = j / L;
      const z = top * up;
      const p = project(cam, e.x, e.y, z);
      const R = columnRadius(e, z) * p.k;
      const tone = SAND_TONES[Math.min(SAND_TONES.length - 1, Math.floor(up * SAND_TONES.length))];
      const body = sandPuff(tone);
      const a = fade * (1 - 0.25 * up) * (1 - Math.pow(up, 3) * 0.6);
      // The core of the level, and lumps of sand round its rim, carried
      // round by the whirl: the column's edge is torn, not a smooth cone.
      ctx.globalAlpha = a;
      ctx.drawImage(body, p.x - R * 0.95, p.y - R * 0.95, R * 1.9, R * 1.9);
      ctx.drawImage(body, p.x - R * 0.6, p.y - R * 0.6, R * 1.2, R * 1.2);
      const lumps = 5;
      for (let i = 0; i < lumps; i++) {
        const th = e.seed * TAU + j * 1.7 + (i / lumps) * TAU - e.age * e.spin * 0.8;
        const d = R * (0.62 + 0.18 * Math.sin(j * 2.7 + i * 1.9));
        const lr = R * (0.38 + 0.16 * (((j * 7 + i * 3) % 5) / 4));
        // The far side of the whirl sits in its own shade.
        ctx.globalAlpha = a * (Math.sin(th) > 0 ? 1 : 0.6);
        ctx.drawImage(Math.sin(th) > 0 ? body : sandPuff(SAND_TONES[1]), p.x + Math.cos(th) * d - lr, p.y + Math.sin(th) * d - lr, lr * 2, lr * 2);
      }
    }
    // The bands of sand wound round it, on its near side, catching the lamp.
    ctx.lineCap = 'round';
    const B = 6;
    for (let b = 0; b < B; b++) {
      columnBand(cam, e, e.seed * TAU + (b / B) * TAU, top, 16, (x0, y0, x1, y1, near, up, k) => {
        if (near < -0.1) return;
        ctx.globalAlpha = fade * (0.45 + 0.5 * near) * (1 - Math.pow(up, 4));
        ctx.strokeStyle = up < 0.2 ? SAND_LOW : tint(SAND_HIGH, -0.2 * (1 - up));
        ctx.lineWidth = e.r * (0.1 + 0.16 * up) * k;
        line(ctx, x0, y0, x1, y1);
      });
    }
    return;
  }
  const c = project(cam, e.x, e.y, e.z);
  halo(c.x, c.y, e.r * c.k * 1.35, 0.42 * a);
}

/** The light of the mark: an eye's glow and its star; a ring of light; the
 *  fire wound through the column and the heat at its heart. */
function lightSigil(ctx: Ctx, cam: Camera, e: Sigil): void {
  if (e.form === 'eye') {
    const m = eyeNow(e);
    if (m.a <= 0.01) return;
    const c = project(cam, m.x, m.y, m.z);
    const R = m.r * c.k;
    ctx.globalAlpha = 0.3 * m.a;
    put(ctx, glow(e.color), c.x, c.y, R * 1.5);
    ctx.globalAlpha = 0.22 * m.a;
    ctx.fillStyle = e.alt;
    eyePath(ctx, c.x, c.y, R, m.open);
    ctx.fill('evenodd');
    if (m.blaze > 0.01 && m.open > 0.05) {
      // The star kindles in the dark of the iris, and blazes.
      ctx.globalAlpha = m.a * Math.min(0.75, m.blaze * 1.4);
      put(ctx, glow(e.alt), c.x, c.y, R * (0.3 + m.blaze * 0.55));
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      starPath(ctx, c.x, c.y, R * (0.15 + m.blaze * 0.5), R * (0.15 + m.blaze * 0.5) * m.open);
      ctx.fill();
    }
    return;
  }
  const shown = sigilShown(e);
  if (shown <= 0.01) return;
  if (e.form === 'column') {
    const { top, fade } = columnNow(e);
    if (fade <= 0.01 || top < 2) return;
    // The heat at its heart, climbing it.
    for (let j = 0; j <= 2; j++) {
      const z = (top * j) / 5;
      const p = project(cam, e.x, e.y, z);
      ctx.globalAlpha = 0.14 * fade;
      put(ctx, glow(e.color), p.x, p.y, columnRadius(e, z) * p.k * 0.55);
    }
    const foot = project(cam, e.x, e.y, 4);
    ctx.globalAlpha = 0.4 * fade * Math.max(0, 1 - e.age / (e.life * 0.5));
    put(ctx, glow(e.alt), foot.x, foot.y, e.r * 1.1);
    // Fire wound through the sand, showing where it passes the near side:
    // behind, the body hides it.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let b = 0; b < 3; b++) {
      ctx.beginPath();
      columnBand(cam, e, e.seed * TAU + ((b + 0.5) / 3) * TAU, top * 0.92, 14, (x0, y0, x1, y1, near) => {
        if (near < 0) return;
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      });
      glowStroke(ctx, e.color, Math.max(1, e.r * 0.045), fade * 0.45);
    }
    return;
  }
  // A ring, art-deco: two circles with a sunburst of rays between them,
  // stepped chevrons at its quarters pointing out, a ring of beads inside.
  // It frames the eye; it is not the show, so it burns low.
  const a = shown * 0.6;
  const c = project(cam, e.x, e.y, e.z);
  const R = e.r * c.k * (0.6 + 0.4 * easeOut((e.age / e.life) / 0.16));
  const turn = e.age * e.spin + e.seed * TAU;
  const w = Math.max(1, R * 0.026);
  ctx.globalAlpha = a * 0.22;
  put(ctx, glow(e.color), c.x, c.y, R * 1.3);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  ctx.arc(c.x, c.y, R, 0, TAU);
  ctx.moveTo(c.x + R * 0.8, c.y);
  ctx.arc(c.x, c.y, R * 0.8, 0, TAU);
  glowStroke(ctx, e.color, w * 1.1, a);
  ctx.beginPath();
  const N = 40;
  for (let i = 0; i < N; i++) {
    const ang = turn + (i / N) * TAU;
    const r1 = i % 2 ? R * 0.9 : R * 0.96;
    ctx.moveTo(c.x + Math.cos(ang) * R * 0.83, c.y + Math.sin(ang) * R * 0.83);
    ctx.lineTo(c.x + Math.cos(ang) * r1, c.y + Math.sin(ang) * r1);
  }
  glowStroke(ctx, e.alt, w * 0.6, a * 0.8);
  ctx.beginPath();
  for (let q = 0; q < 4; q++) {
    const ang = -turn * 0.6 + Math.PI / 4 + (q / 4) * TAU;
    const ox = Math.cos(ang), oy = Math.sin(ang);
    const tx = -oy, ty = ox;
    for (let s = 0; s < 3; s++) {
      const tip = R * (0.74 - s * 0.07);
      const back = tip - R * 0.08;
      const half = R * (0.05 + s * 0.035);
      ctx.moveTo(c.x + ox * back + tx * half, c.y + oy * back + ty * half);
      ctx.lineTo(c.x + ox * tip, c.y + oy * tip);
      ctx.lineTo(c.x + ox * back - tx * half, c.y + oy * back - ty * half);
    }
  }
  for (let i = 0; i < 24; i++) {
    const ang = -turn * 0.6 + (i / 24) * TAU;
    const bx = c.x + Math.cos(ang) * R * 0.5, by = c.y + Math.sin(ang) * R * 0.5;
    ctx.moveTo(bx + w * 0.9, by);
    ctx.arc(bx, by, w * 0.9, 0, TAU);
  }
  glowStroke(ctx, e.color, w * 0.8, a * 0.85);
}

/** How big a black hole is now, of its full size: it opens with a lurch past
 *  it, throbs, and at the end falls in on itself. */
function holeSize(e: Hole): number {
  const t = e.age;
  if (t < e.open) {
    const v = t / e.open - 1;
    return 1 + 2.4 * v * v * v + 1.4 * v * v;
  }
  const closeAt = e.life - e.burst - e.close;
  if (t < closeAt) return 1 + 0.04 * Math.sin(t * 9);
  const v = Math.min(1, (t - closeAt) / e.close);
  return 1 - v * v;
}

/** The dark glass of Dynamo's globe, at its heart and at its rim. */
const HOLE_GLASS = ['#030208', '#0b0a1c'] as const;

/** The night inside Dynamo's globe: a two-armed nebula of `color`, hot at its
 *  heart and rust at its edges, fading out before it reaches the glass. */
function nebula(color: string, hot: string): HTMLCanvasElement {
  return sprite(`nebula|${color}|${hot}`, 128, (g, s) => {
    const h = s / 2;
    const rng = seeded(71);
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 70; i++) {
      const arm = i % 2;
      const t = rng();
      const ang = arm * Math.PI + t * 3.4 + (rng() - 0.5) * 0.7;
      const rad = s * (0.03 + t * 0.36) + (rng() - 0.5) * s * 0.05;
      const x = h + Math.cos(ang) * rad;
      const y = h + Math.sin(ang) * rad;
      const br = s * (0.05 + rng() * 0.09) * (1 - t * 0.45);
      const ink = t < 0.22 ? hot : rng() < 0.22 ? '#b5482e' : color;
      const grad = g.createRadialGradient(x, y, 0, x, y, br);
      grad.addColorStop(0, withAlpha(ink, 0.16 + rng() * 0.2));
      grad.addColorStop(1, withAlpha(ink, 0));
      g.fillStyle = grad;
      g.fillRect(x - br, y - br, br * 2, br * 2);
    }
    // Dust in it: grains of light.
    for (let i = 0; i < 90; i++) {
      const a = rng() * TAU;
      const rad = s * 0.42 * Math.sqrt(rng());
      g.fillStyle = withAlpha(rng() < 0.5 ? hot : color, 0.25 + rng() * 0.5);
      g.fillRect(h + Math.cos(a) * rad, h + Math.sin(a) * rad, 1, 1);
    }
    g.globalCompositeOperation = 'destination-in';
    const edge = g.createRadialGradient(h, h, s * 0.18, h, h, s * 0.5);
    edge.addColorStop(0, 'rgba(0, 0, 0, 1)');
    edge.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = edge;
    g.fillRect(0, 0, s, s);
  });
}

/** One broken arc of matter round the globe: its radius (of the globe's), the
 *  tilt of its plane away from facing the lens and which way it leans, how
 *  fast it wheels (rad/s), how much of the circle it covers and where, and
 *  how thick it is (of the globe's radius). */
interface HoleArc { rho: number; tilt: number; lean: number; speed: number; span: number; phase: number; width: number; hot: boolean }

function holeArcs(seed: number): HoleArc[] {
  const rng = seeded(Math.floor(seed * 1e6) + 17);
  return Array.from({ length: 7 }, (_, i) => ({
    rho: 1.25 + i * 0.16 + rng() * 0.08,
    tilt: 0.2 + rng() * 0.85,
    lean: rng() * TAU,
    // All one way bar one, the inner ones faster.
    speed: (i === 4 ? -1 : 1) * (3.4 - i * 0.32) * (0.8 + rng() * 0.4),
    span: 0.8 + rng() * 1.5,
    phase: rng() * TAU,
    width: 0.24 - i * 0.02,
    hot: i < 2 || rng() < 0.25,
  }));
}

/** Dynamo's singularity: a globe of dark glass with his night inside it — a
 *  nebula of amber turning one way and the stars turning at their own depths,
 *  twinkling — the lamp's light on its glass, and broken arcs of matter
 *  wheeling round it, each in its own tilted plane: the part of each arc
 *  behind the globe is drawn before it (and hidden where the glass covers
 *  it), the part in front after. As it falls in, all of it is drawn down to a
 *  white-hot point. */
function lightHole(ctx: Ctx, cam: Camera, e: Hole): void {
  const goneAt = e.life - e.burst;
  // Once it has fallen in, its arcs are flung out, thinning as they go.
  const flung = e.age >= goneAt ? Math.min(1, (e.age - goneAt) / Math.max(0.05, e.burst)) : -1;
  const s = flung >= 0 ? 0.5 + 4.5 * easeOut(flung) : holeSize(e);
  if (s <= 0.01) return;
  const c = project(cam, e.x, e.y, e.z);
  const R = e.r * s * c.k;
  const a = flung >= 0 ? Math.pow(1 - flung, 1.5) : Math.min(1, s);
  const closeAt = goneAt - e.close;
  const closing = e.age > closeAt ? Math.min(1, (e.age - closeAt) / e.close) : 0;
  // The frame round it: V toward the lens, U across, Y square to both.
  const vx = cam.cx - e.x, vy = cam.cy - e.y, vz = cam.f - e.z;
  const vl = Math.hypot(vx, vy, vz) || 1;
  const V = [vx / vl, vy / vl, vz / vl];
  const ux0 = 1 - V[0] * V[0], uy0 = -V[0] * V[1], uz0 = -V[0] * V[2];
  const ul = Math.hypot(ux0, uy0, uz0) || 1;
  const U = [ux0 / ul, uy0 / ul, uz0 / ul];
  const Y = [V[1] * U[2] - V[2] * U[1], V[2] * U[0] - V[0] * U[2], V[0] * U[1] - V[1] * U[0]];
  const arcs = holeArcs(e.seed);
  // Each arc's plane: square to V, tipped by its tilt toward its lean.
  const planes = arcs.map((arc) => {
    const ld = [0, 1, 2].map((k) => U[k] * Math.cos(arc.lean) + Y[k] * Math.sin(arc.lean));
    const N = [0, 1, 2].map((k) => V[k] * Math.cos(arc.tilt) + ld[k] * Math.sin(arc.tilt));
    // A1 lies in the plane along the axis it tips about; A2 completes it.
    const A1 = [ld[1] * V[2] - ld[2] * V[1], ld[2] * V[0] - ld[0] * V[2], ld[0] * V[1] - ld[1] * V[0]];
    const A2 = [N[1] * A1[2] - N[2] * A1[1], N[2] * A1[0] - N[0] * A1[2], N[0] * A1[1] - N[1] * A1[0]];
    return { A1, A2 };
  });
  const arcPass = (front: boolean) => {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    arcs.forEach((arc, i) => {
      const { A1, A2 } = planes[i];
      // Matter winds in faster as the globe falls in.
      const turn = arc.phase + e.age * arc.speed + closing * closing * 4 * Math.sign(arc.speed);
      const rho = e.r * s * arc.rho * (flung >= 0 ? 1 : 1 - 0.06 * Math.min(1, e.age / Math.max(0.1, closeAt)));
      const w = Math.max(1, e.r * c.k * arc.width * (flung >= 0 ? 1.4 * (1 - flung * 0.6) : s));
      // Broken: each arc is two pieces with a gap between.
      for (const [from, len] of [[0, arc.span * 0.62], [arc.span * 0.74, arc.span * 0.26]] as const) {
        const K = 12;
        let drawing = false;
        ctx.beginPath();
        for (let k = 0; k <= K; k++) {
          const th = turn + from + (k / K) * len;
          const cs = Math.cos(th) * rho, sn = Math.sin(th) * rho;
          const px = A1[0] * cs + A2[0] * sn, py = A1[1] * cs + A2[1] * sn, pz = A1[2] * cs + A2[2] * sn;
          const inFront = px * V[0] + py * V[1] + pz * V[2] >= 0;
          const p = project(cam, e.x + px, e.y + py, Math.max(0, e.z + pz));
          if (inFront !== front) { drawing = false; continue; }
          if (!drawing) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
          drawing = true;
        }
        glowStroke(ctx, arc.hot ? e.alt : e.color, w * (from ? 0.7 : 1), a * (front ? 0.9 : 0.5) * (1 - i * 0.06));
      }
    });
  };
  if (flung >= 0) {
    arcPass(false);
    arcPass(true);
    return;
  }
  // Light being drawn in round it, and the far side of its arcs.
  ctx.globalAlpha = a * 0.2;
  put(ctx, glow(e.color), c.x, c.y, R * 3.6);
  arcPass(false);
  // The globe: dark glass; nothing behind it shows through.
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 0.9;
  dab(ctx, '#000000', c.x, c.y, R * 1.5);
  ctx.globalAlpha = 1;
  const body = ctx.createRadialGradient(c.x + R * 0.2, c.y + R * 0.25, R * 0.1, c.x, c.y, R);
  body.addColorStop(0, HOLE_GLASS[0]);
  body.addColorStop(1, HOLE_GLASS[1]);
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(c.x, c.y, R, 0, TAU);
  ctx.fill();
  ctx.globalCompositeOperation = 'lighter';
  // His night inside it.
  ctx.save();
  ctx.beginPath();
  ctx.arc(c.x, c.y, R * 0.98, 0, TAU);
  ctx.clip();
  const neb = nebula(e.color, e.alt);
  ctx.translate(c.x, c.y);
  ctx.rotate(e.seed * TAU + e.age * 0.7);
  ctx.globalAlpha = a * 0.95;
  ctx.drawImage(neb, -R * 1.1, -R * 1.1, R * 2.2, R * 2.2);
  ctx.rotate(-e.age * 1.6);
  ctx.globalAlpha = a * 0.4;
  ctx.drawImage(neb, -R * 0.8, -R * 1.0, R * 1.8, R * 1.8);
  ctx.rotate(-(e.seed * TAU + e.age * 0.7) + e.age * 1.6);
  ctx.translate(-c.x, -c.y);
  // The stars: on three shells turning at their own speeds about an axis
  // tipped off the vertical, those on the far side dimmer; they twinkle.
  const rng = seeded(Math.floor(e.seed * 1e6) + 29);
  const axis = -0.4;
  const ca = Math.cos(axis), sa = Math.sin(axis);
  ctx.strokeStyle = '#ffffff';
  for (let k = 0; k < 34; k++) {
    const shell = k % 3;
    const depth = [0.94, 0.7, 0.42][shell];
    const lon = rng() * TAU + e.age * [1.1, 0.7, 0.35][shell];
    const lat = (rng() - 0.5) * 2.7;
    const big = rng() < 0.18;
    const tw = 0.55 + 0.45 * Math.sin(e.age * (4 + rng() * 7) + rng() * TAU);
    const sx = Math.cos(lat) * Math.sin(lon) * depth;
    const sy = Math.sin(lat) * depth;
    const near = Math.cos(lat) * Math.cos(lon) >= 0;
    const x = c.x + (sx * ca - sy * sa) * R;
    const y = c.y + (sx * sa + sy * ca) * R;
    const size = R * (big ? 0.075 : 0.035 + rng() * 0.025) * (near ? 1 : 0.7);
    const b = a * tw * (near ? 1 : 0.4) * [1, 0.8, 0.6][shell];
    ctx.globalAlpha = b;
    put(ctx, glow(rng() < 0.6 ? e.alt : '#ffffff'), x, y, size * 3);
    if (big && near) {
      // A four-point glint, as on his icon.
      ctx.globalAlpha = b * 0.8;
      ctx.lineWidth = Math.max(0.7, size * 0.22);
      ctx.beginPath();
      ctx.moveTo(x - size * 3, y); ctx.lineTo(x + size * 3, y);
      ctx.moveTo(x, y - size * 3); ctx.lineTo(x, y + size * 3);
      ctx.stroke();
    }
  }
  ctx.restore();
  // Deep in it, his goggles: two round lenses catching the light, as on
  // the ability's icon and behind the glass of his dome.
  const gl = a * (0.4 + 0.2 * Math.sin(e.age * 5)) * (1 - closing);
  if (gl > 0.02) {
    const lr = R * 0.15;
    const ly = c.y + R * 0.05;
    ctx.beginPath();
    for (const lx of [c.x - R * 0.2, c.x + R * 0.2]) {
      ctx.moveTo(lx + lr, ly);
      ctx.arc(lx, ly, lr, 0, TAU);
    }
    glowStroke(ctx, e.color, Math.max(0.8, R * 0.04), gl);
  }
  // The glass: a rim of his light all round it, the lamp caught on its
  // upper left, and the lamp's reflection.
  ctx.beginPath();
  ctx.arc(c.x, c.y, R, 0, TAU);
  glowStroke(ctx, e.color, Math.max(1, R * 0.05), a * 0.55);
  ctx.beginPath();
  ctx.arc(c.x, c.y, R * 0.93, Math.PI * 1.02, Math.PI * 1.42);
  glowStroke(ctx, e.alt, Math.max(1, R * 0.05), a * 0.75);
  ctx.beginPath();
  ctx.arc(c.x, c.y, R * 0.9, Math.PI * 0.12, Math.PI * 0.36);
  glowStroke(ctx, e.color, Math.max(0.8, R * 0.03), a * 0.4);
  ctx.save();
  ctx.translate(c.x - R * 0.42, c.y - R * 0.44);
  ctx.rotate(-0.75);
  ctx.globalAlpha = a * 0.45;
  put(ctx, glow('#ffffff'), 0, 0, R * 0.26, R * 0.11);
  ctx.restore();
  arcPass(true);
  // Falling in: the last of it burns to a point.
  if (closing > 0.3) {
    const v = (closing - 0.3) / 0.7;
    ctx.globalAlpha = v;
    put(ctx, glow(e.alt), c.x, c.y, e.r * c.k * (0.4 + v * 0.7));
  }
}

/** A pool of `color` with a body to it — near solid over half its radius,
 *  then soft — the dark a web is strung on. */
function deepPool(color: string): HTMLCanvasElement {
  return sprite(`pool|${color}`, SPRITE, (g, s) => {
    const h = s / 2;
    const grad = g.createRadialGradient(h, h, 0, h, h, h);
    grad.addColorStop(0, withAlpha(color, 0.94));
    grad.addColorStop(0.55, withAlpha(color, 0.8));
    grad.addColorStop(1, withAlpha(color, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  });
}

/** Where a Vortex Web is in its life: how far it has shot out, how far it has
 *  wound itself tight, how much of it still shows, and the flare of its snap. */
function webState(e: Web): { shoot: number; wind: number; shown: number; snap: number } {
  const t = e.age;
  const k = Math.max(0, Math.min(1, (t - e.pop * 0.5) / Math.max(0.05, e.tight - e.pop * 0.5)));
  return {
    shoot: easeOut(t / e.pop),
    wind: k * k * (3 - 2 * k),
    shown: Math.max(0, Math.min(1, ((e.life - t) / Math.max(0.05, e.life - e.tight)) * 1.3)),
    snap: Math.exp(-Math.pow((t - e.tight) / 0.045, 2)),
  };
}

/** A web's strand as light: a narrow soft band of `color`, the colour, and
 *  a thread of white down it. Narrower than `glowStroke`, so many strands
 *  laid together keep the indigo between them instead of fogging it over. */
function webStroke(ctx: Ctx, color: string, w: number, a: number): void {
  ctx.strokeStyle = color;
  ctx.globalAlpha = a * 0.12;
  ctx.lineWidth = w * 3;
  ctx.stroke();
  ctx.globalAlpha = a * 0.75;
  ctx.lineWidth = w * 1.2;
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.globalAlpha = a * 0.4;
  ctx.lineWidth = Math.max(0.5, w * 0.4);
  ctx.stroke();
}

/** A Vortex Web, as the item's art draws it: curved arms winding out of its
 *  middle, threads strung between them sagging toward it, and broad bands of
 *  the vortex wheeling round outside — periwinkle on the deep indigo it
 *  darkens the table to (underLight). It winds itself tight: it turns, its
 *  arms curl in, and the whole is drawn smaller; it snaps, and fades. */
function lightWeb(ctx: Ctx, e: Web): void {
  const { shoot, wind, shown, snap } = webState(e);
  const a = shown;
  if (a <= 0.01) return;
  const after = Math.max(0, e.age - e.tight);
  const R = e.r * (0.3 + 0.7 * shoot) * (1 - 0.28 * wind) * (1 + 0.05 * Math.sin(after * 34) * Math.exp(-after * 9));
  const rot = e.seed * TAU + e.age * 1.1 + wind * 1.8;
  const curl = 1.3 + 0.9 * wind;
  const rng = seeded(Math.floor(e.seed * 1e6) + 5);
  const arms = Array.from({ length: e.strands }, (_, i) => (i / e.strands) * TAU + (rng() - 0.5) * 0.25);
  // An arm trails its turning: its outer end lags behind its root.
  const at = (i: number, u: number) => {
    const ang = arms[i] + rot - curl * Math.pow(u, 0.85);
    return { x: e.x + Math.cos(ang) * R * u, y: e.y + Math.sin(ang) * R * u };
  };
  const w = Math.max(1.2, e.r * 0.02) * (1 + snap * 0.3);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // The vortex outside it: broad soft bands spiralling in.
  if (shoot > 0.5) {
    const out = (shoot - 0.5) * 2;
    ctx.beginPath();
    for (let j = 0; j < 6; j++) {
      const b0 = (j / 6) * TAU + rot * 1.25;
      for (let k = 0; k <= 10; k++) {
        const v = k / 10;
        const ang = b0 - v * 1.4;
        const rr = R * (1.5 - v * 0.5);
        const x = e.x + Math.cos(ang) * rr, y = e.y + Math.sin(ang) * rr;
        if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    }
    webStroke(ctx, e.color, Math.max(2, R * 0.05), a * 0.4 * out);
  }
  // The arms.
  const reach = Math.max(0.05, shoot);
  ctx.beginPath();
  for (let i = 0; i < e.strands; i++) {
    for (let k = 0; k <= 12; k++) {
      const p = at(i, 0.03 + (k / 12) * (reach - 0.03));
      if (k === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    }
  }
  webStroke(ctx, e.color, w, a);
  // The threads between them, scalloped in toward the middle.
  ctx.beginPath();
  for (const f of [0.17, 0.3, 0.45, 0.61, 0.78, 0.95]) {
    if (shoot < f + 0.04) continue;
    for (let i = 0; i < e.strands; i++) {
      const p = at(i, f);
      const q = at((i + 1) % e.strands, f);
      ctx.moveTo(p.x, p.y);
      ctx.quadraticCurveTo(e.x + ((p.x + q.x) / 2 - e.x) * 0.8, e.y + ((p.y + q.y) / 2 - e.y) * 0.8, q.x, q.y);
    }
  }
  webStroke(ctx, e.color, w * 0.6, a * 0.95);
  // The snap: the arms flare white as it is pulled tight.
  if (snap > 0.1) {
    ctx.beginPath();
    for (let i = 0; i < e.strands; i++) {
      for (let k = 0; k <= 10; k++) {
        const p = at(i, 0.03 + (k / 10) * 0.97);
        if (k === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      }
    }
    webStroke(ctx, e.alt, w * 0.6, snap * a * 0.6);
  }
  ctx.globalAlpha = a * 0.5;
  put(ctx, glow(e.color), e.x, e.y, R * 0.3);
  ctx.globalAlpha = a * 0.8;
  put(ctx, glow(e.alt), e.x, e.y, R * 0.1);
}

function drawDecal(ctx: Ctx, e: Decal): void {
  const grow = Math.min(1, e.age / 0.07);
  const half = e.life * 0.5;
  const a = e.age > half ? 1 - (e.age - half) / half : 1;
  const r = e.r * (0.5 + 0.5 * grow);
  const rng = seeded(Math.floor(e.seed * 1e9) + 1);
  if (e.style === 'scorch') {
    // Burnt into the paper: a soft dark blot, and streaks of soot thrown
    // out from it by the blast.
    ctx.globalAlpha = a;
    dab(ctx, e.color, e.x, e.y, r * 1.1, r * 0.95);
    ctx.fillStyle = e.color;
    ctx.globalAlpha = a * 0.6;
    ctx.beginPath();
    for (let i = 0; i < 11; i++) {
      const ang = (i / 11) * TAU + rng() * 0.4;
      const len = r * (1.05 + rng() * 0.75);
      const wid = 0.08 + rng() * 0.07;
      ctx.moveTo(e.x + Math.cos(ang - wid) * r * 0.45, e.y + Math.sin(ang - wid) * r * 0.45);
      ctx.lineTo(e.x + Math.cos(ang) * len, e.y + Math.sin(ang) * len);
      ctx.lineTo(e.x + Math.cos(ang + wid) * r * 0.45, e.y + Math.sin(ang + wid) * r * 0.45);
      ctx.closePath();
    }
    ctx.fill();
    return;
  }
  if (e.style === 'frost') {
    // Frost growing out over the paper as a snowflake — Kelvin's, the one
    // stamped on his grenade: six arms, each feathered with side shoots that
    // grow as it spreads, a hexagon of ice at its heart, finer needles
    // between the arms, over a pale bloom.
    const spread = easeOut(Math.min(1, e.age / 0.32));
    const turn = e.seed * TAU;
    ctx.globalAlpha = a * 0.42;
    dab(ctx, e.color, e.x, e.y, r * spread * 1.15);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const ang = turn + (i / 6) * TAU;
      const cx = Math.cos(ang), cy = Math.sin(ang);
      const len = r * spread;
      ctx.moveTo(e.x + cx * r * 0.1, e.y + cy * r * 0.1);
      ctx.lineTo(e.x + cx * len, e.y + cy * len);
      for (const [f, k] of [[0.3, 0.3], [0.52, 0.26], [0.72, 0.18], [0.88, 0.1]]) {
        const bx = e.x + cx * len * f, by = e.y + cy * len * f;
        const shoot = len * k;
        for (const side of [-1, 1]) {
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + Math.cos(ang + side * 1.05) * shoot, by + Math.sin(ang + side * 1.05) * shoot);
        }
      }
      // A needle between this arm and the next.
      const mid = ang + TAU / 12;
      ctx.moveTo(e.x + Math.cos(mid) * r * 0.12, e.y + Math.sin(mid) * r * 0.12);
      ctx.lineTo(e.x + Math.cos(mid) * len * 0.42, e.y + Math.sin(mid) * len * 0.42);
    }
    // The plate at its heart.
    for (let i = 0; i <= 6; i++) {
      const ang = turn + (i / 6) * TAU + TAU / 12;
      const x = e.x + Math.cos(ang) * r * 0.16 * spread, y = e.y + Math.sin(ang) * r * 0.16 * spread;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    // Cold blue under, white ice over: it reads on the cream and on a dark print.
    ctx.strokeStyle = tint(e.color, -0.45);
    ctx.globalAlpha = a * 0.55;
    ctx.lineWidth = 3.4;
    ctx.stroke();
    ctx.strokeStyle = e.color;
    ctx.globalAlpha = a * 0.95;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    return;
  }
  drawSplat(ctx, e, r, a, rng);
}

/** Where a drop struck: a pool, drawn out the way it was going (a drip lands
 *  round, a flung drop long) with a few beads of spatter thrown on ahead of
 *  it. It spreads a moment after it lands, lies wet — a darker rim, the lamp
 *  caught on it — and dries dark as it goes. */
function drawSplat(ctx: Ctx, e: Decal, r0: number, a: number, rng: () => number): void {
  const spread = 0.8 + 0.2 * easeOut(e.age / 0.3);
  const r = r0 * spread;
  const st = e.stretch ?? 0;
  const ang = e.angle ?? rng() * TAU;
  const dry = Math.min(1, e.age / e.life);
  const salt = Math.floor(rng() * 1e9);
  // The rim and the body are one shape, drawn twice from the same numbers.
  const shape = (color: string, alpha: number, grow: number) => {
    const rng = seeded(salt);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * (0.62 + st * 0.5) * grow, r * (0.56 - st * 0.12) * grow, 0, 0, TAU);
    // Lobes round its rim, so the pool is not a lozenge.
    for (let i = 0; i < 5; i++) {
      const t = (i / 5) * TAU + rng() * 0.7;
      const d = r * (0.42 + rng() * 0.18);
      const rr = r * (0.16 + rng() * 0.12) * grow;
      const x = Math.cos(t) * d * (1 + st * 0.6), y = Math.sin(t) * d * 0.8;
      ctx.moveTo(x + rr, y);
      ctx.arc(x, y, rr, 0, TAU);
    }
    // The spatter, ahead along its way.
    for (let i = 0; i < 2 + Math.round(st * 3); i++) {
      const d = r * (1 + i * 0.42 + rng() * 0.3) * (0.7 + st * 0.6);
      const rr = r * (0.14 - i * 0.02 + rng() * 0.06) * grow;
      const x = d, y = (rng() - 0.5) * r * 0.5;
      ctx.moveTo(x + rr, y);
      ctx.arc(x, y, rr, 0, TAU);
    }
    ctx.fill();
  };
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(ang);
  shape(tint(e.color, -0.6), a * 0.9, 1.08);
  shape(tint(e.color, -0.28 * dry), a * 0.92, 0.9);
  ctx.restore();
  // Wet: the lamp on the pool while it is fresh.
  const wet = a * 0.55 * (1 - dry);
  if (wet > 0.02) {
    ctx.globalAlpha = wet;
    ctx.fillStyle = '#ffe9e2';
    ctx.beginPath();
    ctx.ellipse(e.x - r * 0.2, e.y - r * 0.22, r * 0.2, r * 0.09, -0.5, 0, TAU);
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------
// The frame.
// ---------------------------------------------------------------------------

/** How near the lens a particle is, for the back-to-front sort of the solids:
 *  the camera sits toward the bottom of the screen and above, so nearer is
 *  lower down the screen and higher off the table. */
const nearness = (p: Particle) => p.y * 0.59 + p.z * 0.81;

export interface Bounds { x0: number; y0: number; x1: number; y1: number }

/** A box that takes in everything `paint` will draw for this world — bodies,
 *  blooms and shadows — so the loop can clear just that much next frame.
 *  Generous rather than exact; null when there is nothing to draw. */
export function boundsOf(world: World, cam: Camera): Bounds | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const take = (x: number, y: number, r: number) => {
    if (x - r < x0) x0 = x - r;
    if (y - r < y0) y0 = y - r;
    if (x + r > x1) x1 = x + r;
    if (y + r > y1) y1 = y + r;
  };
  const body = (x: number, y: number, z: number, r: number) => {
    const p = project(cam, x, y, z);
    take(p.x, p.y, r * p.k);
    const sh = shadowOf(x, y, z);
    take(sh.x, sh.y, r * (1 + z / 90));
  };
  for (const e of world.ents) {
    if (e.delay > 0) continue;
    switch (e.t) {
      case 'particle': body(e.x, e.y, e.z, e.size * (e.kind === 'flame' ? 11 : 6) + 44); break;
      case 'flash': {
        // The flare across the lens reaches furthest.
        const reach = e.r * Math.max(6.4, 3.4 + e.lance * 2.2) + 12;
        body(e.x, e.y, e.z, reach);
        break;
      }
      case 'decal': take(e.x, e.y, e.r * 1.6 + 4); break;
      case 'ring': body(e.x, e.y, e.z, Math.max(e.r0, e.r1) + e.width * 5 + 8); break;
      case 'tracer': body(e.a.x, e.a.y, e.z, e.width * 6 + 10); body(e.b.x, e.b.y, e.z, e.width * 6 + 10); break;
      case 'bolt': {
        body(e.x, e.y, e.z, e.size * 6 + 10);
        for (let i = 0; i < e.tail.length; i += 3) body(e.tail[i], e.tail[i + 1], e.tail[i + 2], e.size * 3 + 8);
        break;
      }
      case 'orb': body(e.x, e.y, e.z, e.r * 3.8 + 12); break;
      case 'dome': body(e.x, e.y, 0, e.r1 * 1.4 + 10); body(e.x, e.y, e.r1, e.r1 * 0.5 + 10); break;
      case 'pillar': body(e.x, e.y, 0, e.r * 3.2 + 10); body(e.x, e.y, e.h, e.r * 2 + 10); break;
      case 'wall':
        for (const p of [e.a, e.b]) { body(p.x, p.y, 0, 30); body(p.x, p.y, e.h, 30); }
        break;
      case 'lightning': {
        const all = [e.pts, ...e.branches];
        for (const pts of all) for (let i = 0; i < pts.length; i += 3) body(pts[i], pts[i + 1], pts[i + 2], e.width * 6 + 10);
        break;
      }
      case 'sigil':
        // An eye flies in from where it hung and is carried up as it goes
        // off; a column stands `h` high.
        body(e.x, e.y, e.z, e.r * 1.8 + 12);
        if (e.move) body(e.move.x, e.move.y, e.move.z + 20, e.r * 1.8 + 12);
        if (e.burst != null) body(e.x, e.y, e.z + e.r * 2.8, e.r * 3 + 12);
        if (e.h) body(e.x, e.y, e.h, e.r * 1.8 + 12);
        break;
      // The disk leans toward the lens, so it is bigger on the screen than on the table.
      case 'hole': body(e.x, e.y, e.z, e.r * 6 + 20); break;
      case 'web': take(e.x, e.y, e.r * 1.6 + 24); break;
      case 'gush': body(e.x, e.y, 0, e.r * 1.6 + 20); body(e.x, e.y, e.h * 1.6, e.r * 0.6 + 20); break;
    }
  }
  return x1 < x0 ? null : { x0, y0, x1, y1 };
}

/** Paint every live entity. The context is in CSS pixels; the caller clears. */
export function paint(ctx: Ctx, world: World, cam: Camera): void {
  const live = world.ents.filter((e) => e.delay <= 0);
  if (live.length === 0) return;
  // What is solid: stains on the table, shadows, then smoke and debris from
  // the furthest to the nearest the lens.
  ctx.globalCompositeOperation = 'source-over';
  const bodies: Particle[] = [];
  for (const e of live) {
    if (e.t === 'decal') drawDecal(ctx, e);
    else if (e.t === 'particle') bodies.push(e);
  }
  for (const e of live) {
    if (e.t === 'particle') shadowParticle(ctx, e);
    else if (e.t === 'bolt') shadowBolt(ctx, e);
    else if (e.t === 'tracer') shadowTracer(ctx, e);
    else if (e.t === 'orb') shadowOrb(ctx, e);
  }
  for (const e of live) underLight(ctx, cam, e);
  bodies.sort((p, q) => nearness(p) - nearness(q));
  for (const e of live) if (e.t === 'gush') paintGush(ctx, cam, e);
  for (const p of bodies) solidParticle(ctx, cam, p);
  for (const e of live) if (e.t === 'bolt' && e.head) solidBolt(ctx, cam, e);
  // The light, added onto itself: where it piles up it burns white.
  ctx.globalCompositeOperation = 'lighter';
  for (const e of live) {
    switch (e.t) {
      case 'particle': lightParticle(ctx, cam, e); break;
      case 'ring': lightRing(ctx, cam, e); break;
      case 'flash': lightFlash(ctx, cam, e); break;
      case 'bolt': lightBolt(ctx, cam, e); break;
      case 'tracer': lightTracer(ctx, cam, e); break;
      case 'orb': lightOrb(ctx, cam, e); break;
      case 'dome': lightDome(ctx, cam, e); break;
      case 'pillar': lightPillar(ctx, cam, e); break;
      case 'wall': lightWall(ctx, cam, e); break;
      case 'lightning': lightLightning(ctx, cam, e); break;
      case 'sigil': lightSigil(ctx, cam, e); break;
      case 'web': lightWeb(ctx, e); break;
    }
  }
  // A black hole last: nothing shows through its core, not even what is
  // falling into it.
  for (const e of live) if (e.t === 'hole') lightHole(ctx, cam, e);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}
