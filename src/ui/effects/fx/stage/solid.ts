/**
 * Solids — what the stage's debris is made of. A chad of card is a slab with
 * a thickness, a splinter of glass a wedge, a spent shell a cylinder: each a
 * small mesh that is turned in three dimensions, projected through the stage
 * camera and shaded against the stage's light, face by face. So a piece that
 * tumbles shows its edge, then its back, and its faces brighten and darken as
 * they turn — the depth a flat silhouette squashed along one axis cannot show.
 *
 * Pure: no canvas. `facets` returns the faces the camera can see, furthest
 * first, each with its screen outline, which side of the piece it is and how
 * much light it catches; draw.ts fills them.
 */
import { type Camera, LIGHT_DIR, project } from './sim';

export type Vec3 = readonly [number, number, number];

/** Which part of a piece a face is — the painter picks its ink from this. */
export type Tone =
  | 'face'    // the printed side
  | 'back'    // the other side (a card's paper back)
  | 'edge'    // the thickness between them
  | 'dark';   // an opening: the mouth of a shell

interface Face { idx: number[]; tone: Tone; normal: Vec3; centre: Vec3 }

export interface Mesh { verts: Vec3[]; faces: Face[] }

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};

/** Finish a mesh: every face gets its centre and a normal that points out of
 *  the piece (away from its middle), whatever order its corners were listed in. */
function mesh(verts: Vec3[], faces: { idx: number[]; tone: Tone }[]): Mesh {
  const mid: Vec3 = [0, 1, 2].map((k) => verts.reduce((s, v) => s + v[k], 0) / verts.length) as unknown as Vec3;
  return {
    verts,
    faces: faces.map((f) => {
      const centre = [0, 1, 2].map((k) => f.idx.reduce((s, i) => s + verts[i][k], 0) / f.idx.length) as unknown as Vec3;
      // Newell's method: a normal for any planar polygon, concave ones too.
      let n: Vec3 = [0, 0, 0];
      for (let i = 0; i < f.idx.length; i++) {
        const a = verts[f.idx[i]];
        const b = verts[f.idx[(i + 1) % f.idx.length]];
        n = [n[0] + (a[1] - b[1]) * (a[2] + b[2]), n[1] + (a[2] - b[2]) * (a[0] + b[0]), n[2] + (a[0] - b[0]) * (a[1] + b[1])];
      }
      let normal = unit(n);
      if (dot(normal, sub(centre, mid)) < 0) normal = [-normal[0], -normal[1], -normal[2]];
      return { ...f, normal, centre };
    }),
  };
}

/** A flat outline (x, y pairs) given a thickness: the printed face up
 *  (toward +z), the back down, the edge between. `taper` shrinks the face —
 *  a wedge, or a point. */
export function extrude(outline: number[], depth: number, taper = 1): Mesh {
  const n = outline.length / 2;
  const verts: Vec3[] = [];
  for (let i = 0; i < n; i++) verts.push([outline[i * 2] * taper, outline[i * 2 + 1] * taper, depth / 2]);
  for (let i = 0; i < n; i++) verts.push([outline[i * 2], outline[i * 2 + 1], -depth / 2]);
  const ring = Array.from({ length: n }, (_, i) => i);
  return mesh(verts, [
    { idx: ring, tone: 'face' },
    { idx: ring.map((i) => i + n), tone: 'back' },
    ...ring.map((i) => ({ idx: [i, (i + 1) % n, ((i + 1) % n) + n, i + n], tone: 'edge' as Tone })),
  ]);
}

/** A cylinder lying along x from `x0` to `x1`, cut into `sides` flats: its
 *  wall is the printed face, the `x1` end is open. */
function barrel(sides: number, radius: number, x0: number, x1: number): Mesh {
  const verts: Vec3[] = [];
  for (const x of [x0, x1]) {
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      verts.push([x, Math.cos(a) * radius, Math.sin(a) * radius]);
    }
  }
  const ring = Array.from({ length: sides }, (_, i) => i);
  return mesh(verts, [
    { idx: ring, tone: 'edge' },
    { idx: ring.map((i) => i + sides), tone: 'dark' },
    ...ring.map((i) => ({ idx: [i, (i + 1) % sides, ((i + 1) % sides) + sides, i + sides], tone: 'face' as Tone })),
  ]);
}

/** A crystal: two pyramids base to base, long along x. */
function crystal(len: number, girth: number): Mesh {
  const verts: Vec3[] = [[len, 0, 0], [-len, 0, 0], [0, girth, 0], [0, -girth, 0], [0, 0, girth], [0, 0, -girth]];
  const faces: { idx: number[]; tone: Tone }[] = [];
  for (const tip of [0, 1]) for (const [a, b] of [[2, 4], [4, 3], [3, 5], [5, 2]]) faces.push({ idx: [tip, a, b], tone: 'face' });
  return mesh(verts, faces);
}

/** A ball cut into `sides` × `rings` flats — a grenade's shell. The band
 *  round its middle is its edge (the seam), the rest its face. */
function ball(sides: number, rings: number): Mesh {
  const verts: Vec3[] = [[0, 0, 1], [0, 0, -1]];
  for (let j = 1; j < rings; j++) {
    const phi = (j / rings) * Math.PI;
    for (let i = 0; i < sides; i++) {
      const th = (i / sides) * Math.PI * 2;
      verts.push([Math.sin(phi) * Math.cos(th), Math.sin(phi) * Math.sin(th), Math.cos(phi)]);
    }
  }
  const at = (j: number, i: number) => 2 + (j - 1) * sides + (i % sides);
  const faces: { idx: number[]; tone: Tone }[] = [];
  const seam = Math.floor(rings / 2);
  for (let i = 0; i < sides; i++) {
    faces.push({ idx: [0, at(1, i), at(1, i + 1)], tone: 'face' });
    faces.push({ idx: [1, at(rings - 1, i + 1), at(rings - 1, i)], tone: 'face' });
    for (let j = 1; j < rings - 1; j++) {
      faces.push({ idx: [at(j, i), at(j + 1, i), at(j + 1, i + 1), at(j, i + 1)], tone: j === seam ? 'edge' : 'face' });
    }
  }
  return mesh(verts, faces);
}

/** A body turned on a lathe about the x axis: `profile` is its outline as
 *  (x, radius) stations from end to end, each end a point on the axis, cut
 *  into `sides` flats round. `tone` names each band's flats: band j lies
 *  between stations j and j + 1. */
function lathe(profile: [number, number][], sides: number, tone: (band: number, side: number) => Tone): Mesh {
  const verts: Vec3[] = [];
  const ringAt: number[] = [];
  for (const [x, r] of profile) {
    ringAt.push(verts.length);
    if (r === 0) { verts.push([x, 0, 0]); continue; }
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      verts.push([x, Math.cos(a) * r, Math.sin(a) * r]);
    }
  }
  const at = (j: number, i: number) => (profile[j][1] === 0 ? ringAt[j] : ringAt[j] + (i % sides));
  const faces: { idx: number[]; tone: Tone }[] = [];
  for (let j = 0; j < profile.length - 1; j++) {
    for (let i = 0; i < sides; i++) {
      const quad = [at(j, i), at(j + 1, i), at(j + 1, i + 1), at(j, i + 1)];
      // A band that closes on the axis is a fan of triangles.
      faces.push({ idx: quad.filter((v, k) => quad.indexOf(v) === k), tone: tone(j, i) });
    }
  }
  return mesh(verts, faces);
}

/** Kelvin's frost grenade: a pineapple — a stout egg of a shell cut into a
 *  grid of segments (alternate ones sunk, the grooves between them dark) —
 *  with its fuse head standing off one end. */
function grenade(): Mesh {
  const profile: [number, number][] = [[-1.05, 0], [-0.92, 0.46], [-0.6, 0.84], [-0.2, 0.98], [0.2, 0.98], [0.6, 0.84], [0.92, 0.46], [1.02, 0.3], [1.34, 0.3], [1.4, 0]];
  return lathe(profile, 8, (j, i) => (j >= 7 ? 'dark' : j >= 1 && j <= 5 && (i + j) % 2 ? 'edge' : 'face'));
}

/** A flask of Alchemical Fire: a wide-shouldered bottle of pink glass with
 *  eight flats, a long neck and a cork, the dragon stamped dark on one flat
 *  of its belly. */
function flask(): Mesh {
  const profile: [number, number][] = [[-1, 0], [-1, 0.72], [-0.7, 0.98], [0, 0.95], [0.3, 0.34], [1.02, 0.27], [1.26, 0.27], [1.3, 0]];
  return lathe(profile, 8, (j, i) => (j >= 5 || (j === 2 && i === 0) ? 'dark' : 'face'));
}

// The silhouettes, in unit coordinates (a piece of `size` s spans about 2 s).
const SCRAP_OUTLINES = [
  [-1, -0.7, 0.8, -0.9, 1, 0.6, -0.7, 0.8],
  [-0.9, -0.5, 0.4, -1, 1, 0.1, 0.2, 0.9, -1, 0.5],
  [-1, -0.8, 1, -0.5, 0.6, 0.8, -0.8, 0.6],
  [-0.6, -1, 0.9, -0.6, 0.8, 0.7, -1, 0.9],
];
const WEDGE_OUTLINES = [
  [0, -1.3, 0.55, 0.7, -0.5, 0.9],
  [-0.2, -1.4, 0.7, -0.1, 0.1, 1.1, -0.6, 0.3],
];
const CROSS_OUTLINE = [-0.33, -1, 0.33, -1, 0.33, -0.33, 1, -0.33, 1, 0.33, 0.33, 0.33, 0.33, 1, -0.33, 1, -0.33, 0.33, -1, 0.33, -1, -0.33, -0.33, -0.33];
const STAR_OUTLINE = [0, -1, 0.24, -0.24, 1, 0, 0.24, 0.24, 0, 1, -0.24, 0.24, -1, 0, -0.24, -0.24];

/** Every solid the stage throws, by particle kind; where a kind has several,
 *  a particle's `shape` picks one. */
export const SOLIDS = {
  scrap: SCRAP_OUTLINES.map((o) => extrude(o, 0.34)),
  shard: [...WEDGE_OUTLINES.map((o) => extrude(o, 0.6, 0.5)), crystal(1.35, 0.5)],
  casing: [barrel(8, 0.5, -1.3, 1.3)],
  cross: [extrude(CROSS_OUTLINE, 0.5)],
  star: [extrude(STAR_OUTLINE, 0.5, 0.3)],
  ball: [ball(8, 5)],
  crystal: [crystal(1.25, 0.62)],
  grenade: [grenade()],
  flask: [flask()],
} as const;

export type SolidKind = keyof typeof SOLIDS;

export function solidFor(kind: SolidKind, shape: number): Mesh {
  const set = SOLIDS[kind];
  return set[Math.min(set.length - 1, Math.floor(shape * set.length))];
}

/** A piece's attitude as a rotation: turned in its own plane by `phase` (so
 *  no two tumble about the same line of their outline), tumbled about the
 *  table's x axis by `flip`, then spun on the table by `rot`. With `flip` a
 *  whole number of half-turns the piece lies flat, one side up. Row-major. */
export function attitude(rot: number, flip: number, phase: number): number[] {
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const cf = Math.cos(flip), sf = Math.sin(flip);
  const cp = Math.cos(phase), sp = Math.sin(phase);
  // Rz(rot) · Rx(flip) · Rz(phase)
  return [
    cr * cp - sr * cf * sp, -cr * sp - sr * cf * cp, sr * sf,
    sr * cp + cr * cf * sp, -sr * sp + cr * cf * cp, -cr * sf,
    sf * sp, sf * cp, cf,
  ];
}

const turn = (m: number[], v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

export interface Facet {
  /** The face's outline on screen: x, y pairs. */
  pts: number[];
  tone: Tone;
  /** 0..1 — how squarely it faces the light. */
  light: number;
  /** 0..1 — the flash off a face that mirrors the light into the lens. */
  glint: number;
}

/**
 * The faces of `mesh` the camera sees, furthest first. The piece sits at
 * `at` (table x / y, height z), `size` px to the unit, turned by `m`
 * (`attitude`).
 */
export function facets(cam: Camera, m: Mesh, at: Vec3, size: number, turnBy: number[]): Facet[] {
  // Toward the lens, from the piece.
  const view = unit([cam.cx - at[0], cam.cy - at[1], cam.f - at[2]]);
  const half = unit([LIGHT_DIR[0] + view[0], LIGHT_DIR[1] + view[1], LIGHT_DIR[2] + view[2]]);
  const world = m.verts.map((v) => turn(turnBy, v));
  const screen = world.map((v) => project(cam, at[0] + v[0] * size, at[1] + v[1] * size, Math.max(0, at[2] + v[2] * size)));
  const seen: { facet: Facet; near: number }[] = [];
  for (const f of m.faces) {
    const n = turn(turnBy, f.normal);
    const facing = dot(n, view);
    if (facing <= 0.02) continue;
    const pts: number[] = [];
    for (const i of f.idx) pts.push(screen[i].x, screen[i].y);
    seen.push({
      facet: { pts, tone: f.tone, light: Math.max(0, dot(n, LIGHT_DIR)), glint: Math.pow(Math.max(0, dot(n, half)), 26) },
      near: dot(turn(turnBy, f.centre), view),
    });
  }
  seen.sort((a, b) => a.near - b.near);
  return seen.map((s) => s.facet);
}
