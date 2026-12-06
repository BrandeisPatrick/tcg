import { describe, it, expect } from 'vitest';
import { CAMERA_HEIGHT, type Camera, LIGHT_DIR, project } from '@/ui/effects/fx/stage/sim';
import { SOLIDS, type Mesh, type SolidKind, attitude, extrude, facets, solidFor } from '@/ui/effects/fx/stage/solid';

/** The stage's debris is solid: small meshes turned in three dimensions,
 *  projected through the stage camera and shaded face by face. Pin the
 *  geometry — every piece is closed, what faces the lens is what is drawn,
 *  and a piece that tumbles shows its edge and then its back. */

// Straight overhead, so a piece under it is seen square on.
const cam: Camera = { cx: 400, cy: 300, f: CAMERA_HEIGHT };
const under = [400, 300, 0] as const;

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const area = (pts: number[]) => {
  let a = 0;
  for (let i = 0; i < pts.length; i += 2) {
    const j = (i + 2) % pts.length;
    a += pts[i] * pts[j + 1] - pts[j] * pts[i + 1];
  }
  return Math.abs(a) / 2;
};

describe('solids', () => {
  const all = (Object.keys(SOLIDS) as SolidKind[]).flatMap((kind) => SOLIDS[kind].map((mesh, i) => ({ name: `${kind} ${i}`, mesh: mesh as Mesh })));

  it('every piece is closed: each edge is shared by exactly two faces', () => {
    for (const { name, mesh } of all) {
      const edges = new Map<string, number>();
      for (const f of mesh.faces) {
        f.idx.forEach((a, k) => {
          const b = f.idx[(k + 1) % f.idx.length];
          const key = a < b ? `${a}-${b}` : `${b}-${a}`;
          edges.set(key, (edges.get(key) ?? 0) + 1);
        });
      }
      expect([...edges.values()].every((n) => n === 2), name).toBe(true);
    }
  });

  it('every face looks out of its piece, along a unit normal', () => {
    for (const { name, mesh } of all) {
      const mid = [0, 1, 2].map((k) => mesh.verts.reduce((s, v) => s + v[k], 0) / mesh.verts.length);
      for (const f of mesh.faces) {
        expect(Math.hypot(...f.normal), name).toBeCloseTo(1);
        expect(dot(f.normal, [f.centre[0] - mid[0], f.centre[1] - mid[1], f.centre[2] - mid[2]]), name).toBeGreaterThan(0);
      }
    }
  });

  it('a chad lying flat shows only its printed face; turned over, only its back', () => {
    const chad = solidFor('scrap', 0);
    const up = facets(cam, chad, under, 10, attitude(0.7, 0, 0.3));
    expect(up.map((f) => f.tone)).toEqual(['face']);
    const down = facets(cam, chad, under, 10, attitude(0.7, Math.PI, 0.3));
    expect(down.map((f) => f.tone)).toEqual(['back']);
    // Flat on the table, facing the lamp squarely enough to be well lit.
    expect(up[0].light).toBeCloseTo(LIGHT_DIR[2]);
  });

  it('a chad on edge shows its thickness, and never both of its sides at once', () => {
    const chad = solidFor('scrap', 0);
    for (let flip = 0; flip < Math.PI * 2; flip += 0.19) {
      const seen = facets(cam, chad, under, 10, attitude(0.4, flip, 1.1));
      const tones = seen.map((f) => f.tone);
      expect(tones.includes('face') && tones.includes('back')).toBe(false);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.length).toBeLessThan(chad.faces.length);
    }
    const onEdge = facets(cam, chad, under, 10, attitude(0, Math.PI / 2, 0));
    expect(onEdge.every((f) => f.tone === 'edge')).toBe(true);
    // Edge-on it covers far less of the screen than lying flat.
    const flat = facets(cam, chad, under, 10, attitude(0, 0, 0));
    expect(onEdge.reduce((s, f) => s + area(f.pts), 0)).toBeLessThan(area(flat[0].pts) * 0.6);
  });

  it('a face turned to the lamp is brighter than the same face turned from it', () => {
    const slab = extrude([-1, -1, 1, -1, 1, 1, -1, 1], 0.3);
    // Tipped a little about the x axis: its face toward the top of the screen (the lamp's side), then away.
    const toward = facets(cam, slab, under, 10, attitude(0, 0.5, 0)).find((f) => f.tone === 'face')!;
    const away = facets(cam, slab, under, 10, attitude(0, -0.5, 0)).find((f) => f.tone === 'face')!;
    expect(toward.light).toBeGreaterThan(away.light);
    for (const f of [toward, away]) {
      expect(f.light).toBeGreaterThanOrEqual(0);
      expect(f.light).toBeLessThanOrEqual(1);
      expect(f.glint).toBeGreaterThanOrEqual(0);
      expect(f.glint).toBeLessThanOrEqual(1);
    }
  });

  it('a piece is drawn where it is, and bigger the higher it flies', () => {
    const chad = solidFor('scrap', 0);
    const low = facets(cam, chad, [520, 180, 0], 8, attitude(0, 0, 0))[0];
    const high = facets(cam, chad, [520, 180, 200], 8, attitude(0, 0, 0))[0];
    const mid = (pts: number[]) => ({
      x: pts.filter((_, i) => i % 2 === 0).reduce((s, v) => s + v, 0) / (pts.length / 2),
      y: pts.filter((_, i) => i % 2 === 1).reduce((s, v) => s + v, 0) / (pts.length / 2),
    });
    const at = project(cam, 520, 180, 0);
    expect(Math.abs(mid(low.pts).x - at.x)).toBeLessThan(8);
    expect(Math.abs(mid(low.pts).y - at.y)).toBeLessThan(8);
    expect(area(high.pts)).toBeGreaterThan(area(low.pts) * 1.3);
  });

  it('a spent shell is a barrel: its brass wall is seen from any side, its mouth only from in front', () => {
    const shell = solidFor('casing', 0);
    for (let flip = 0; flip < Math.PI * 2; flip += 0.4) {
      const tones = facets(cam, shell, under, 6, attitude(0.3, flip, 0)).map((f) => f.tone);
      expect(tones.filter((t) => t === 'face').length).toBeGreaterThanOrEqual(2);
    }
    // Seen from straight above, lying on its side, neither end faces the lens.
    const flat = facets(cam, shell, under, 6, attitude(0, 0, 0)).map((f) => f.tone);
    expect(flat.includes('dark')).toBe(false);
  });

  it('a particle\'s shape picks one of its kind\'s pieces, and the far end of the range is the last', () => {
    expect(solidFor('shard', 0)).toBe(SOLIDS.shard[0]);
    expect(solidFor('shard', 0.999)).toBe(SOLIDS.shard[SOLIDS.shard.length - 1]);
    expect(solidFor('shard', 1)).toBe(SOLIDS.shard[SOLIDS.shard.length - 1]);
    expect(solidFor('cross', 0.5)).toBe(SOLIDS.cross[0]);
  });

  it('an attitude is a rotation: it keeps lengths and right angles', () => {
    const m = attitude(0.8, 2.1, 4.4);
    const rows = [m.slice(0, 3), m.slice(3, 6), m.slice(6, 9)];
    for (const r of rows) expect(Math.hypot(...r)).toBeCloseTo(1);
    expect(dot(rows[0], rows[1])).toBeCloseTo(0);
    expect(dot(rows[0], rows[2])).toBeCloseTo(0);
    expect(dot(rows[1], rows[2])).toBeCloseTo(0);
  });
});
