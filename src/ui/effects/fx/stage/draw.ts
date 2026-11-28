/**
 * Paints a stage world onto a 2D canvas, in three dimensions: stains and the
 * waves that hug the table first, then the shadow of everything in the air,
 * then the things themselves from the furthest to the nearest the lens.
 *
 * Everything has volume. Debris is solid (stage/solid.ts): a chad of card is
 * a slab that shows its edge and its back as it tumbles, and each face is
 * shaded against the stage's light. A shockwave is a hoop with a lit crest
 * and a dark inner wall; a burst is a spray of spikes thrown up off the
 * table; smoke billows, lit from above; an orb is a sphere with hoops turning
 * round it, a blast a dome, a strike a column of light that leans away from
 * the seat. The look stays in the poster's idiom — inks under a dark keyline —
 * so a spark reads on the cream sheet and on a dark portrait alike.
 */
import { poster } from '../../../poster';
import { seeded } from '../geometry';
import {
  type Bolt, type Camera, type Decal, type Dome, type Ent, type Flash, type Lightning, type Orb, type Particle,
  type Pillar, type Ring, type Tracer, type Wall, type World,
  project, shadowOf,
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

const SPRITE = 64;
const sprites = new Map<string, HTMLCanvasElement>();

function sprite(key: string, size: number, build: (g: Ctx, s: number) => void): HTMLCanvasElement {
  let s = sprites.get(key);
  if (!s) {
    s = document.createElement('canvas');
    s.width = s.height = size;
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
    shade.addColorStop(0, 'rgba(24, 16, 10, 0.62)');
    shade.addColorStop(1, 'rgba(24, 16, 10, 0)');
    g.fillStyle = shade;
    g.fillRect(0, 0, s, s);
  });
}

/** A dome's shell, seen from above its crown: thin through the middle and
 *  thick at the limb, the lamp's side of it bright and the far side in shade.
 *  Painted once; a dome on the stage is this, stretched over its outline. */
function shellDisc(color: string, hot: string): HTMLCanvasElement {
  return sprite(`shell|${color}|${hot}`, 160, (g, s) => {
    const h = s / 2;
    g.beginPath();
    g.arc(h, h, h, 0, TAU);
    g.clip();
    const shell = g.createRadialGradient(h, h, h * 0.16, h, h, h);
    shell.addColorStop(0, withAlpha(color, 0.08));
    shell.addColorStop(0.6, withAlpha(color, 0.3));
    shell.addColorStop(1, withAlpha(color, 0.7));
    g.fillStyle = shell;
    g.fillRect(0, 0, s, s);
    const lit = g.createRadialGradient(h * 0.62, h * 0.54, 0, h * 0.62, h * 0.54, h * 0.8);
    lit.addColorStop(0, withAlpha(hot, 0.55));
    lit.addColorStop(1, withAlpha(hot, 0));
    g.fillStyle = lit;
    g.fillRect(0, 0, s, s);
    const dark = g.createRadialGradient(h * 1.42, h * 1.52, 0, h * 1.42, h * 1.52, h * 0.85);
    dark.addColorStop(0, 'rgba(18, 12, 8, 0.34)');
    dark.addColorStop(1, 'rgba(18, 12, 8, 0)');
    g.fillStyle = dark;
    g.fillRect(0, 0, s, s);
  });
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
  if (p.kind === 'puff' || p.kind === 'ember') return;   // smoke and light cast none
  const a = fade(p) * 0.4 / (1 + p.z / 90);
  if (a < 0.02) return;
  const sh = shadowOf(p.x, p.y, p.z);
  const r = p.size * (p.kind === 'spark' ? 0.9 : 1.35) * (1 + p.z / 130);
  ctx.globalAlpha = a;
  dab(ctx, '#000000', sh.x, sh.y + (p.landed ? p.size * 0.3 : 0), r * 1.3, r * 0.85);
}

function shadowBolt(ctx: Ctx, b: Bolt): void {
  if (b.age >= b.dur) return;
  const sh = shadowOf(b.x, b.y, b.z);
  const r = b.size * (1.3 + b.z / 90);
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

function shadowTracer(ctx: Ctx, e: Tracer): void {
  const t = tracerEnds(e);
  const s0 = shadowOf(t.tx, t.ty, e.z);
  const s1 = shadowOf(t.hx, t.hy, e.z);
  ctx.globalAlpha = 0.24 * t.a;
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = e.width + 1.5;
  ctx.lineCap = 'round';
  line(ctx, s0.x, s0.y, s1.x, s1.y);
}

// ---------------------------------------------------------------------------
// Bodies.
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
  const glass = kind === 'shard';
  for (const f of seen) {
    poly(ctx, f.pts);
    ctx.globalAlpha = glass ? a * 0.9 : a;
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
  // The keylines, every face's in one stroke.
  ctx.beginPath();
  for (const f of seen) {
    ctx.moveTo(f.pts[0], f.pts[1]);
    for (let i = 2; i < f.pts.length; i += 2) ctx.lineTo(f.pts[i], f.pts[i + 1]);
    ctx.closePath();
  }
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1;
  ctx.globalAlpha = a * 0.62;
  ctx.strokeStyle = INK;
  ctx.stroke();
}

function drawParticle(ctx: Ctx, cam: Camera, p: Particle): void {
  const a = fade(p);
  if (a <= 0) return;
  const pr = project(cam, p.x, p.y, p.z);
  const s = p.size * pr.k;
  const solid = SOLID_KINDS[p.kind];
  if (solid) {
    drawSolid(ctx, cam, p, solid, a);
    return;
  }
  switch (p.kind) {
    case 'spark': {
      // A streak along its own motion, in the air a glow round its head; a
      // spent spark is a dot of ash.
      const T = 0.036;
      const t = p.landed ? pr : project(cam, p.x - p.vx * T, p.y - p.vy * T, Math.max(0, p.z - p.vz * T));
      let tx = t.x;
      let ty = t.y;
      const len = Math.hypot(pr.x - tx, pr.y - ty);
      if (len < s) { tx = pr.x - s * 0.5; ty = pr.y; }
      if (!p.landed) {
        ctx.globalAlpha = a * 0.5;
        dab(ctx, p.color, pr.x, pr.y, s * 2.6);
      }
      ctx.lineCap = 'round';
      ctx.globalAlpha = a * 0.5;
      ctx.strokeStyle = INK;
      ctx.lineWidth = s + 1.6;
      line(ctx, tx, ty, pr.x, pr.y);
      ctx.globalAlpha = a;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = s;
      line(ctx, tx, ty, pr.x, pr.y);
      ctx.strokeStyle = p.alt;
      ctx.lineWidth = s * 0.45;
      line(ctx, (tx + pr.x) / 2, (ty + pr.y) / 2, pr.x, pr.y);
      return;
    }
    case 'ember': {
      // A mote of light: its glow, a hot bead, and a cross of rays that
      // twinkles as it turns.
      const r = s * (0.75 + 0.25 * Math.sin(p.age * 22 + p.shape * TAU));
      ctx.globalAlpha = a * 0.6;
      dab(ctx, p.color, pr.x, pr.y, r * 3.6);
      ctx.globalAlpha = a;
      ctx.drawImage(ball(p.color, p.alt), pr.x - r, pr.y - r, r * 2, r * 2);
      const ray = r * (1.9 + 0.7 * Math.sin(p.age * 15 + p.shape * 9));
      const cos = Math.cos(p.rot);
      const sin = Math.sin(p.rot);
      ctx.beginPath();
      ctx.moveTo(pr.x - cos * ray, pr.y - sin * ray);
      ctx.lineTo(pr.x + cos * ray, pr.y + sin * ray);
      ctx.moveTo(pr.x + sin * ray * 0.6, pr.y - cos * ray * 0.6);
      ctx.lineTo(pr.x - sin * ray * 0.6, pr.y + cos * ray * 0.6);
      ctx.globalAlpha = a * 0.85;
      ctx.strokeStyle = p.alt;
      ctx.lineWidth = Math.max(0.7, r * 0.26);
      ctx.lineCap = 'round';
      ctx.stroke();
      return;
    }
    case 'puff': {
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
      return;
    }
    case 'drop': {
      ctx.globalAlpha = a;
      ctx.drawImage(ball(p.color, p.alt), pr.x - s, pr.y - s, s * 2, s * 2);
      ctx.strokeStyle = withAlpha(INK, 0.6);
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(pr.x, pr.y, s, 0, TAU);
      ctx.stroke();
      return;
    }
  }
}

/** The south and north halves of a hoop's wall: the band between the circle
 *  it stands on and its crest. */
function hoopWall(ctx: Ctx, lo: { x: number; y: number }, rl: number, hi: { x: number; y: number }, rh: number, south: boolean): void {
  ctx.beginPath();
  if (south) {
    ctx.arc(lo.x, lo.y, rl, 0, Math.PI);
    ctx.arc(hi.x, hi.y, rh, Math.PI, 0, true);
  } else {
    ctx.arc(lo.x, lo.y, rl, Math.PI, TAU);
    ctx.arc(hi.x, hi.y, rh, TAU, Math.PI, true);
  }
  ctx.closePath();
}

/** How high a hoop's wall stands: a few times its line, lower as it spends itself. */
const hoopHeight = (e: Ring, u: number) => Math.max(5, e.width * 4.4) * (1 - u * 0.55);

/** A shockwave: a hoop standing a little off the table as it widens — its
 *  outer wall toward the seat, its inner wall in shade across the ring, a lit
 *  crest along the top. */
function drawRing(ctx: Ctx, cam: Camera, e: Ring): void {
  const u = e.age / e.life;
  const r = e.r0 + (e.r1 - e.r0) * easeOut(u);
  const a = Math.min(1, u / 0.1) * Math.pow(1 - u, 1.4);
  if (a < 0.02) return;
  const w = Math.max(0.8, e.width * (1 - u * 0.7));
  const tall = hoopHeight(e, u);
  const lo = project(cam, e.x, e.y, e.z);
  const hi = project(cam, e.x, e.y, e.z + tall);
  const rl = r * lo.k;
  const rh = r * hi.k;
  // The body of the wave: a wide soft band of the colour behind its front.
  ctx.beginPath();
  ctx.arc(lo.x, lo.y, rl, 0, TAU);
  ctx.globalAlpha = a * 0.15;
  ctx.strokeStyle = e.color;
  ctx.lineWidth = w * 5 * lo.k;
  ctx.stroke();
  if (e.z < 6) {
    // Its shadow, thrown onto the paper outside it.
    const sh = shadowOf(e.x, e.y, tall);
    ctx.beginPath();
    ctx.arc(sh.x, sh.y, rl, 0.25, Math.PI - 0.25);
    ctx.globalAlpha = a * 0.2;
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = w * 1.6;
    ctx.stroke();
  }
  hoopWall(ctx, lo, rl, hi, rh, false);
  ctx.globalAlpha = a * 0.72;
  ctx.fillStyle = tint(e.color, -0.45);
  ctx.fill();
  hoopWall(ctx, lo, rl, hi, rh, true);
  ctx.globalAlpha = a * 0.88;
  ctx.fillStyle = tint(e.color, 0.14);
  ctx.fill();
  // The crest: keyline, colour, a run of light along the side the lamp is on.
  if (e.dashed) ctx.setLineDash([w * 3.2, w * 2.4]);
  ctx.beginPath();
  ctx.arc(hi.x, hi.y, rh, 0, TAU);
  ctx.globalAlpha = a * 0.5;
  ctx.strokeStyle = INK;
  ctx.lineWidth = w * hi.k + 2;
  ctx.stroke();
  ctx.globalAlpha = a;
  ctx.strokeStyle = e.color;
  ctx.lineWidth = w * hi.k;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(hi.x, hi.y, rh, -2.75, -0.7);
  ctx.globalAlpha = a * 0.8;
  ctx.strokeStyle = tint(e.color, 0.6);
  ctx.lineWidth = Math.max(0.8, w * hi.k * 0.45);
  ctx.lineCap = 'round';
  ctx.stroke();
  if (e.dashed) ctx.setLineDash([]);
}

/** The comic-book star at an impact, in the round: spikes thrown out along
 *  the table and up off it at the viewer, each a blade with a lit side and a
 *  shaded one, round a hot ball, over the light it pools on the paper. */
function drawFlash(ctx: Ctx, cam: Camera, e: Flash): void {
  const u = e.age / e.life;
  const grow = u < 0.22 ? 0.35 + (u / 0.22) * 0.8 : 1.15 - (u - 0.22) * 0.3;
  const a = u < 0.45 ? 1 : 1 - (u - 0.45) / 0.55;
  const c = project(cam, e.x, e.y, e.z);
  const R = e.r * grow;
  ctx.globalAlpha = a * 0.7;
  dab(ctx, e.color, e.x, e.y, R * 2.5, R * 2.1);
  const n = e.spikes;
  const lanced = e.lance > 0;
  const blades: { x: number; y: number; k: number; near: number }[] = [];
  for (let i = 0; i < n; i++) {
    // A muzzle flash fans forward along the shot; an impact bursts all round.
    const first = lanced && i === 0;
    const az = lanced && i > 0 ? e.rot + ((i - 1) / Math.max(1, n - 2) - 0.5) * 2.3 : e.rot + (i / n) * TAU;
    const elev = first ? 0.1 : i % 2 ? 1.02 : 0.38;
    const len = R * (first ? 1 + e.lance : lanced ? 0.72 : i % 2 ? 0.86 : 1.06);
    const tx = e.x + Math.cos(az) * Math.cos(elev) * len;
    const ty = e.y + Math.sin(az) * Math.cos(elev) * len;
    const tz = e.z + Math.sin(elev) * len;
    const t = project(cam, tx, ty, tz);
    blades.push({ x: t.x, y: t.y, k: t.k, near: ty * 0.59 + tz * 0.81 });
  }
  blades.sort((p, q) => p.near - q.near);
  ctx.lineJoin = 'round';
  const edges: number[] = [];
  for (const t of blades) {
    const ax = t.x - c.x;
    const ay = t.y - c.y;
    const L = Math.hypot(ax, ay) || 1;
    const w = R * 0.27 * c.k;
    const px = (-ay / L) * w;
    const py = (ax / L) * w;
    // The side of the blade turned up the screen and to the left is the lit one.
    const litFirst = px * -0.56 + py * -0.83 > 0;
    for (const side of [1, -1]) {
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(c.x + px * side, c.y + py * side);
      ctx.lineTo(t.x, t.y);
      ctx.closePath();
      ctx.globalAlpha = a;
      ctx.fillStyle = (side === 1) === litFirst ? e.alt : tint(e.color, -0.08);
      ctx.fill();
    }
    edges.push(c.x + px, c.y + py, t.x, t.y, c.x - px, c.y - py);
  }
  ctx.beginPath();
  for (let i = 0; i < edges.length; i += 6) {
    ctx.moveTo(edges[i], edges[i + 1]);
    ctx.lineTo(edges[i + 2], edges[i + 3]);
    ctx.lineTo(edges[i + 4], edges[i + 5]);
  }
  ctx.globalAlpha = a * 0.9;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  const core = R * 0.46 * c.k;
  ctx.globalAlpha = a;
  ctx.drawImage(ball(e.color, '#ffffff'), c.x - core, c.y - core, core * 2, core * 2);
  ctx.beginPath();
  ctx.arc(c.x, c.y, core, 0, TAU);
  ctx.globalAlpha = a * 0.8;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.2;
  ctx.stroke();
}

function drawDecal(ctx: Ctx, e: Decal): void {
  const grow = Math.min(1, e.age / 0.07);
  const half = e.life * 0.5;
  const a = e.age > half ? 1 - (e.age - half) / half : 1;
  const r = e.r * (0.5 + 0.5 * grow);
  const rng = seeded(Math.floor(e.seed * 1e9) + 1);
  ctx.globalAlpha = a * 0.85;
  ctx.fillStyle = e.color;
  ctx.beginPath();
  ctx.arc(e.x, e.y, r * 0.58, 0, TAU);
  for (let i = 0; i < 7; i++) {
    const ang = (i / 7) * TAU + rng() * 0.6;
    const d = r * (0.45 + rng() * 0.55);
    const rr = r * (0.14 + rng() * 0.2);
    const x = e.x + Math.cos(ang) * d;
    const y = e.y + Math.sin(ang) * d;
    ctx.moveTo(x + rr, y);
    ctx.arc(x, y, rr, 0, TAU);
  }
  ctx.fill();
  // Wet: a glint on the pool while it is fresh.
  ctx.globalAlpha = a * 0.4 * (1 - Math.min(1, e.age / half));
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(e.x - r * 0.18, e.y - r * 0.2, r * 0.2, r * 0.1, -0.5, 0, TAU);
  ctx.fill();
}

function drawBolt(ctx: Ctx, cam: Camera, b: Bolt): void {
  const n = b.tail.length / 3;
  if (n < 1) return;
  const pts: { x: number; y: number; k: number }[] = [];
  for (let i = 0; i < n; i++) pts.push(project(cam, b.tail[i * 3], b.tail[i * 3 + 1], b.tail[i * 3 + 2]));
  ctx.lineCap = 'round';
  // The comet tail: an ink keyline, the colour, a hot core near the head.
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i < n; i++) {
      const f = i / n;
      if (pass === 2 && f < 0.6) continue;
      const w = b.size * pts[i].k * f * 1.5;
      ctx.globalAlpha = pass === 0 ? f * 0.38 : f * 0.92;
      ctx.strokeStyle = pass === 0 ? INK : pass === 1 ? b.color : b.alt;
      ctx.lineWidth = pass === 0 ? w + 2.6 : pass === 1 ? w : w * 0.4;
      line(ctx, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
    }
  }
  if (b.age >= b.dur) return;
  // The head: a lit ball in its own glow.
  const head = pts[n - 1];
  const r = b.size * head.k * 1.3;
  // Its light on the table as it passes over.
  ctx.globalAlpha = 0.3 / (1 + b.z / 120);
  dab(ctx, b.color, b.x, b.y, b.size * 4.5, b.size * 3.6);
  ctx.globalAlpha = 0.8;
  dab(ctx, b.color, head.x, head.y, r * 3.2);
  ctx.globalAlpha = 1;
  ctx.drawImage(ball(b.color, b.alt), head.x - r, head.y - r, r * 2, r * 2);
  ctx.beginPath();
  ctx.arc(head.x, head.y, r, 0, TAU);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.3;
  ctx.stroke();
}

function drawTracer(ctx: Ctx, cam: Camera, e: Tracer): void {
  const t = tracerEnds(e);
  const h = project(cam, t.hx, t.hy, e.z);
  const tl = project(cam, t.tx, t.ty, e.z);
  const w = e.width * h.k;
  ctx.lineCap = 'round';
  ctx.globalAlpha = t.a * 0.42;
  ctx.strokeStyle = INK;
  ctx.lineWidth = w + 2;
  line(ctx, tl.x, tl.y, h.x, h.y);
  ctx.globalAlpha = t.a;
  ctx.strokeStyle = e.color;
  ctx.lineWidth = w;
  line(ctx, tl.x, tl.y, h.x, h.y);
  ctx.strokeStyle = e.alt;
  ctx.lineWidth = w * 0.42;
  line(ctx, tl.x + (h.x - tl.x) * 0.45, tl.y + (h.y - tl.y) * 0.45, h.x, h.y);
  // The round itself, at the head of its streak.
  ctx.globalAlpha = t.a * 0.8;
  dab(ctx, e.color, h.x, h.y, w * 2.8);
  ctx.globalAlpha = t.a;
  ctx.drawImage(ball(e.alt, '#ffffff'), h.x - w * 0.75, h.y - w * 0.75, w * 1.5, w * 1.5);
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

function drawOrb(ctx: Ctx, cam: Camera, e: Orb): void {
  const s = orbSwell(e);
  if (s <= 0.02) return;
  const c = project(cam, e.x, e.y, e.z);
  const R = e.r * s * c.k;
  const view = [cam.cx - e.x, cam.cy - e.y, cam.f - e.z];
  // The hoops: circles in tilted planes, each cut where it passes behind the
  // ball so the far half can be drawn first.
  const SEG = 26;
  const hoops: { front: number[][]; back: number[][] }[] = [];
  for (let i = 0; i < e.hoops; i++) {
    const tilt = 0.5 + ((e.seed * 7 + i * 0.37) % 1) * 0.75;
    const turn = e.seed * TAU + i * 2.3 + e.spin * e.age * (i % 2 ? -1 : 1);
    // The plane's two axes: one in the table plane, one tipped up out of it.
    const ux = Math.cos(turn), uy = Math.sin(turn);
    const wx = -Math.sin(turn) * Math.cos(tilt), wy = Math.cos(turn) * Math.cos(tilt), wz = Math.sin(tilt);
    const rad = e.r * s * (1.42 + i * 0.16);
    const front: number[][] = [];
    const back: number[][] = [];
    let run: number[] = [];
    let wasNear: boolean | null = null;
    for (let k = 0; k <= SEG; k++) {
      const th = (k / SEG) * TAU;
      const ox = (Math.cos(th) * ux + Math.sin(th) * wx) * rad;
      const oy = (Math.cos(th) * uy + Math.sin(th) * wy) * rad;
      const oz = Math.sin(th) * wz * rad;
      const near = ox * view[0] + oy * view[1] + oz * view[2] >= 0;
      const p = project(cam, e.x + ox, e.y + oy, Math.max(0, e.z + oz));
      if (wasNear !== null && near !== wasNear) {
        run.push(p.x, p.y);
        (wasNear ? front : back).push(run);
        run = [];
      }
      run.push(p.x, p.y);
      wasNear = near;
    }
    if (run.length >= 4) (wasNear ? front : back).push(run);
    hoops.push({ front, back });
  }
  const hoop = (runs: number[][], a: number) => {
    const w = Math.max(1.4, R * 0.075);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const r of runs) {
      ctx.beginPath();
      ctx.moveTo(r[0], r[1]);
      for (let k = 2; k < r.length; k += 2) ctx.lineTo(r[k], r[k + 1]);
      ctx.globalAlpha = a * 0.55;
      ctx.strokeStyle = INK;
      ctx.lineWidth = w + 2;
      ctx.stroke();
      ctx.globalAlpha = a;
      ctx.strokeStyle = e.alt;
      ctx.lineWidth = w;
      ctx.stroke();
    }
  };
  const a = Math.min(1, s * 1.4);
  for (const h of hoops) hoop(h.back, a * 0.55);
  ctx.globalAlpha = a * 0.75;
  dab(ctx, e.color, c.x, c.y, R * 2.3);
  ctx.globalAlpha = a;
  ctx.drawImage(ball(e.color, e.alt), c.x - R, c.y - R, R * 2, R * 2);
  ctx.beginPath();
  ctx.arc(c.x, c.y, R, 0, TAU);
  ctx.globalAlpha = a * 0.75;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  for (const h of hoops) hoop(h.front, a);
}

/** A hemisphere of force on the table. Its level circles stay circles to
 *  this camera — each one higher, smaller and further up the screen — so the
 *  dome's outline is the envelope of that stack. */
function drawDome(ctx: Ctx, cam: Camera, e: Dome): void {
  const u = e.age / e.life;
  const r = e.r0 + (e.r1 - e.r0) * easeOut(u);
  const a = Math.min(1, u / 0.08) * Math.pow(1 - u, 1.5);
  if (a <= 0.01) return;
  const LEVELS = 10;
  const levels: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i <= LEVELS; i++) {
    const phi = (Math.PI / 2) * (1 - i / LEVELS);     // from the table up to the crown
    const p = project(cam, e.x, e.y, r * Math.cos(phi));
    levels.push({ x: p.x, y: p.y, r: r * Math.sin(phi) * p.k });
  }
  const DIRS = 56;
  const outline: number[] = [];
  for (let k = 0; k < DIRS; k++) {
    const th = (k / DIRS) * TAU;
    const dx = Math.cos(th), dy = Math.sin(th);
    let best = levels[0];
    let reach = -Infinity;
    for (const l of levels) {
      const s = l.x * dx + l.y * dy + l.r;
      if (s > reach) { reach = s; best = l; }
    }
    outline.push(best.x + dx * best.r, best.y + dy * best.r);
  }
  // The shell: painted once as a disc, stretched here over the outline.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < outline.length; i += 2) {
    if (outline[i] < x0) x0 = outline[i];
    if (outline[i] > x1) x1 = outline[i];
    if (outline[i + 1] < y0) y0 = outline[i + 1];
    if (outline[i + 1] > y1) y1 = outline[i + 1];
  }
  ctx.save();
  poly(ctx, outline);
  ctx.clip();
  ctx.globalAlpha = a;
  ctx.drawImage(shellDisc(e.color, e.alt), x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // The lines of the shell give its curve away: level circles, each higher
  // and smaller, and meridians bowing over the crown.
  ctx.strokeStyle = e.alt;
  ctx.lineWidth = 1.2;
  for (const i of [4, 7]) {
    const l = levels[i];
    ctx.beginPath();
    ctx.arc(l.x, l.y, l.r, 0.15, Math.PI - 0.15);
    ctx.globalAlpha = a * 0.42;
    ctx.stroke();
  }
  for (let m = 0; m < 2; m++) {
    const lam = (m / 2) * Math.PI + 0.5;
    ctx.beginPath();
    for (let j = 0; j <= 12; j++) {
      const phi = ((j / 12) - 0.5) * Math.PI;       // from the table, over the crown, to the table
      const p = project(cam, e.x + r * Math.sin(phi) * Math.cos(lam), e.y + r * Math.sin(phi) * Math.sin(lam), r * Math.cos(phi));
      if (j === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    }
    ctx.globalAlpha = a * 0.24;
    ctx.stroke();
  }
  // Where it stands on the table: the far half faint, seen through the shell.
  ctx.beginPath();
  ctx.arc(e.x, e.y, r, Math.PI, TAU);
  ctx.globalAlpha = a * 0.3;
  ctx.strokeStyle = e.color;
  ctx.lineWidth = 2;
  ctx.stroke();
  poly(ctx, outline);
  ctx.globalAlpha = a * 0.55;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.globalAlpha = a;
  ctx.strokeStyle = e.color;
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(e.x, e.y, r, 0, Math.PI);
  ctx.globalAlpha = a;
  ctx.strokeStyle = tint(e.color, 0.2);
  ctx.lineWidth = 2.8;
  ctx.stroke();
  // The lamp on the shell: a streak high on the lit shoulder.
  const hl = levels[6];
  ctx.beginPath();
  ctx.arc(hl.x, hl.y, hl.r * 0.82, -2.5, -1.5);
  ctx.globalAlpha = a * 0.9;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(2.4, r * 0.04);
  ctx.stroke();
}

/** A column of light: shot up off the table, widening as it nears the lens,
 *  hot down its middle and fading at the top. */
function drawPillar(ctx: Ctx, cam: Camera, e: Pillar): void {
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
  ctx.globalAlpha = a * 0.75;
  dab(ctx, e.color, e.x, e.y, r * 2.6, r * 2.1);
  // The column: the beam, stood on its foot and turned along the axis.
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(Math.atan2(ax, -ay));
  ctx.globalAlpha = a;
  ctx.drawImage(beam(e.color, e.alt), -rt, -L, rt * 2, L);
  ctx.restore();
  // Streaks of it climbing: they give the column its direction and speed.
  ctx.lineCap = 'round';
  for (let i = 0; i < 5; i++) {
    const lane = ((i * 0.37 + 0.13) % 1) * 2 - 1;                  // −1..1 across the column
    const t0 = (e.age * (2.2 + (i % 3) * 0.7) + i * 0.23) % 1;
    const t1 = Math.min(1, t0 + 0.2);
    const w0 = rt * (BEAM_TAPER + (1 - BEAM_TAPER) * t0) * lane * 0.7;
    const w1 = rt * (BEAM_TAPER + (1 - BEAM_TAPER) * t1) * lane * 0.7;
    ctx.globalAlpha = a * 0.75 * (1 - t0);
    ctx.strokeStyle = e.alt;
    ctx.lineWidth = Math.max(1, r * 0.09);
    line(ctx, e.x + ax * t0 + nx * w0, e.y + ay * t0 + ny * w0, e.x + ax * t1 + nx * w1, e.y + ay * t1 + ny * w1);
  }
  // Its foot: a bright ring on the table.
  ctx.beginPath();
  ctx.arc(e.x, e.y, r * 0.9, 0, TAU);
  ctx.globalAlpha = a * 0.5;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.globalAlpha = a;
  ctx.strokeStyle = e.alt;
  ctx.lineWidth = 1.6;
  ctx.stroke();
}

/** A curtain of light standing on a line of the table. */
function drawWall(ctx: Ctx, cam: Camera, e: Wall): void {
  const u = e.age / e.life;
  const h = e.h * easeOut(u / 0.22);
  const a = Math.pow(1 - u, 1.3) * Math.min(1, u / 0.05);
  if (a <= 0.01 || h < 2) return;
  const a1 = project(cam, e.a.x, e.a.y, h);
  const b1 = project(cam, e.b.x, e.b.y, h);
  const mx = (e.a.x + e.b.x) / 2, my = (e.a.y + e.b.y) / 2;
  const tx = (a1.x + b1.x) / 2, ty = (a1.y + b1.y) / 2;
  const up = ctx.createLinearGradient(mx, my, tx, ty);
  up.addColorStop(0, withAlpha(e.alt, 0.9));
  up.addColorStop(0.18, withAlpha(e.color, 0.7));
  up.addColorStop(1, withAlpha(e.color, 0));
  ctx.beginPath();
  ctx.moveTo(e.a.x, e.a.y);
  ctx.lineTo(e.b.x, e.b.y);
  ctx.lineTo(b1.x, b1.y);
  ctx.lineTo(a1.x, a1.y);
  ctx.closePath();
  ctx.globalAlpha = a;
  ctx.fillStyle = up;
  ctx.fill();
  ctx.lineCap = 'round';
  ctx.globalAlpha = a * 0.55;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 4.5;
  line(ctx, e.a.x, e.a.y, e.b.x, e.b.y);
  ctx.globalAlpha = a;
  ctx.strokeStyle = e.alt;
  ctx.lineWidth = 2.2;
  line(ctx, e.a.x, e.a.y, e.b.x, e.b.y);
}

function drawLightning(ctx: Ctx, cam: Camera, e: Lightning): void {
  const u = e.age / e.life;
  // It stutters: bright, nearly out, bright again, then gone.
  const flicker = u < 0.12 ? u / 0.12 : u < 0.3 ? 1 - ((u - 0.12) / 0.18) * 0.75 : u < 0.45 ? 0.25 + ((u - 0.3) / 0.15) * 0.75 : 1 - (u - 0.45) / 0.55;
  const a = Math.max(0, flicker);
  if (a <= 0.01) return;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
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
    ctx.globalAlpha = a * 0.34;
    for (let i = 0; i < scr.length; i += 2) dab(ctx, e.color, scr[i].x, scr[i].y, width * 5 * scr[i].k);
    ctx.beginPath();
    ctx.moveTo(scr[0].x, scr[0].y);
    for (let i = 1; i < scr.length; i++) ctx.lineTo(scr[i].x, scr[i].y);
    for (let pass = 0; pass < 3; pass++) {
      ctx.globalAlpha = pass === 0 ? a * 0.6 : a;
      ctx.strokeStyle = pass === 0 ? INK : pass === 1 ? e.color : e.alt;
      ctx.lineWidth = (pass === 0 ? width + 2.4 : pass === 1 ? width : width * 0.4) * k;
      ctx.stroke();
    }
  };
  path(e.pts, e.width);
  for (const b of e.branches) path(b, e.width * 0.5);
}

// ---------------------------------------------------------------------------
// The frame.
// ---------------------------------------------------------------------------

/** Painted on the table itself, under every shadow. */
function onTable(e: Ent): boolean {
  return e.t === 'decal' || (e.t === 'ring' && e.z < 6);
}

/** How near the lens a thing is, for the back-to-front sort: the camera sits
 *  toward the bottom of the screen and above, so nearer is lower down the
 *  screen and higher off the table. */
function nearness(e: Ent): number {
  switch (e.t) {
    case 'particle': case 'flash': case 'orb': case 'bolt': return e.y * 0.59 + e.z * 0.81;
    case 'ring': return e.y * 0.59 + e.z * 0.81;
    case 'dome': return (e.y + e.r1 * 0.5) * 0.59;
    case 'pillar': return e.y * 0.59 + 4;
    case 'wall': return Math.max(e.a.y, e.b.y) * 0.59 + 4;
    case 'tracer': return Math.max(e.a.y, e.b.y) * 0.59 + e.z * 0.81;
    case 'lightning': return 1e6;
    case 'decal': return -1e6;
  }
}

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
      case 'particle': body(e.x, e.y, e.z, e.size * 5 + 30); break;
      case 'flash': {
        const reach = e.r * (1.3 + e.lance) * 1.2 + 10;
        body(e.x, e.y, e.z, reach * 2.6);
        body(e.x, e.y, e.z + reach, reach);
        break;
      }
      case 'decal': take(e.x, e.y, e.r * 1.6 + 4); break;
      case 'ring': {
        const r = Math.max(e.r0, e.r1) + e.width * 6 + 8;
        body(e.x, e.y, e.z, r);
        body(e.x, e.y, e.z + Math.max(5, e.width * 4.4), r);
        break;
      }
      case 'tracer': body(e.a.x, e.a.y, e.z, e.width * 4 + 8); body(e.b.x, e.b.y, e.z, e.width * 4 + 8); break;
      case 'bolt': {
        body(e.x, e.y, e.z, e.size * 5 + 8);
        for (let i = 0; i < e.tail.length; i += 3) body(e.tail[i], e.tail[i + 1], e.tail[i + 2], e.size * 2 + 6);
        break;
      }
      case 'orb': body(e.x, e.y, e.z, e.r * 3.4 + 12); break;
      case 'dome': body(e.x, e.y, 0, e.r1 * 1.3 + 10); body(e.x, e.y, e.r1, e.r1 * 0.5 + 10); break;
      case 'pillar': body(e.x, e.y, 0, e.r * 3 + 10); body(e.x, e.y, e.h, e.r * 2 + 10); break;
      case 'wall':
        for (const p of [e.a, e.b]) { body(p.x, p.y, 0, 12); body(p.x, p.y, e.h, 12); }
        break;
      case 'lightning': {
        const all = [e.pts, ...e.branches];
        for (const pts of all) for (let i = 0; i < pts.length; i += 3) body(pts[i], pts[i + 1], pts[i + 2], e.width * 6 + 10);
        break;
      }
    }
  }
  return x1 < x0 ? null : { x0, y0, x1, y1 };
}

/** Paint every live entity. The context is in CSS pixels; the caller clears. */
export function paint(ctx: Ctx, world: World, cam: Camera): void {
  const live = world.ents.filter((e) => e.delay <= 0);
  if (live.length === 0) return;
  // On the table: stains, then the shockwaves that hug it.
  for (const e of live) if (e.t === 'decal') drawDecal(ctx, e);
  for (const e of live) if (e.t === 'ring' && e.z < 6) drawRing(ctx, cam, e);
  for (const e of live) {
    if (e.t === 'particle') shadowParticle(ctx, e);
    else if (e.t === 'bolt') shadowBolt(ctx, e);
    else if (e.t === 'tracer') shadowTracer(ctx, e);
    else if (e.t === 'orb') shadowOrb(ctx, e);
  }
  const air = live.filter((e) => !onTable(e)).sort((p, q) => nearness(p) - nearness(q));
  for (const e of air) {
    switch (e.t) {
      case 'particle': drawParticle(ctx, cam, e); break;
      case 'ring': drawRing(ctx, cam, e); break;
      case 'flash': drawFlash(ctx, cam, e); break;
      case 'bolt': drawBolt(ctx, cam, e); break;
      case 'tracer': drawTracer(ctx, cam, e); break;
      case 'orb': drawOrb(ctx, cam, e); break;
      case 'dome': drawDome(ctx, cam, e); break;
      case 'pillar': drawPillar(ctx, cam, e); break;
      case 'wall': drawWall(ctx, cam, e); break;
      case 'lightning': drawLightning(ctx, cam, e); break;
    }
  }
  ctx.globalAlpha = 1;
}
