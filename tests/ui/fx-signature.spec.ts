import { describe, it, expect } from 'vitest';
import type { CastFx, FxEvent, HitFx } from '@/engine/types';
import { FX_TIMING as T, TAG_INFO } from '@/ui/effects/fx/fxCatalog';
import { buildFxTimeline } from '@/ui/effects/fx/fxTimeline';
import { AFTER_BLAST, ESSENCE_ARM, VORTEX_PULL, signatureLead, signatureOf } from '@/ui/effects/fx/signatures';
import { castLandings, woundsOn } from '@/ui/effects/fx/signature';
import { type Bolt, type Decal, type Ent, type Gush, type Hole, type Particle, type Ring, type Sigil, type Tracer, type Web, createWorld, step } from '@/ui/effects/fx/stage/sim';
import {
  BLOOD, MARKS_HANG, bleedSpill, bloodSpray, blackHole, djinnGather, djinnMarkAdd, djinnRelease, essenceBurst, essenceDraw, fireball, firePool, flames,
  flaskBurst, frostBurst, knifeStrike, lob, markRow, sigil, singularity, vortexPop, web,
} from '@/ui/effects/fx/stage/emitters';
import { thrownDown } from '@/ui/effects/fx/stage/emitters';

/** Signature moves bring their own look — a bomb lobbed over the table, a
 *  black hole over the enemy line — and Bleed, Djinn's Mark and Spirit Burn
 *  theirs. Pin which moves those are, how long they take to land, and what
 *  the stage throws for them. */

let seq = 0;
type Ev = FxEvent extends infer E ? (E extends FxEvent ? Omit<E, 'seq'> : never) : never;
const ev = (e: Ev): FxEvent => ({ ...e, seq: ++seq }) as FxEvent;
const castOf = (castKind: CastFx['castKind'], cardId: string, iid = 'c'): CastFx => ev({ kind: 'cast', castKind, by: '0', cardId, iid }) as CastFx;
const at = { x: 400, y: 300 };
const run = (ents: Ent[], seconds: number, dt = 1 / 60) => {
  const world = createWorld();
  world.ents.push(...ents);
  for (let t = 0; t < seconds; t += dt) step(world, dt);
  return world;
};
const kinds = (ents: Ent[]) => new Set(ents.map((e) => (e.t === 'particle' ? e.kind : e.t)));

describe('which moves are signatures', () => {
  it('names the bombs and the black hole by the card the cast names', () => {
    expect(signatureOf(castOf('skill', 'hero_lady_geist'))).toMatchObject({ kind: 'bomb', flavor: 'essence' });
    expect(signatureOf(castOf('skill', 'hero_kelvin'))).toMatchObject({ kind: 'bomb', flavor: 'frost' });
    expect(signatureOf(castOf('spell', 'vortex_web'))).toMatchObject({ kind: 'bomb', flavor: 'vortex' });
    expect(signatureOf(castOf('spell', 'alchemical_fire'))).toMatchObject({ kind: 'bomb', flavor: 'fire' });
    expect(signatureOf(castOf('ult', 'ult_dynamo'))).toMatchObject({ kind: 'singularity' });
    expect(signatureOf(castOf('skill', 'hero_shiv'))).toMatchObject({ kind: 'knife' });
  });

  it('a thrown knife is as quick as a bolt: it takes no lead of its own', () => {
    expect(signatureLead(signatureOf(castOf('skill', 'hero_shiv')))).toBe(0);
  });

  it("the cut a knife opens is the one its Bleed runs from: a single wound is always the same, wherever it is seeded", () => {
    expect(woundsOn(100, 140, 1, 3)).toEqual(woundsOn(100, 140, 1, 99));
    const [cut] = woundsOn(100, 140, 1, 3);
    // High on the art, clear of the sticker under it, rising to the right.
    expect(cut.y).toBeLessThan(140 * 0.4);
    expect(cut.angle).toBeLessThan(0);
    // More cuts lie one under the next.
    const three = woundsOn(100, 140, 3, 7);
    expect(three).toHaveLength(3);
    expect(three[0].y).toBeLessThan(three[2].y);
  });

  it('throws what the ability is: a glob of blood that lies armed, a pineapple grenade, a flask', () => {
    expect(signatureOf(castOf('skill', 'hero_lady_geist'))).toMatchObject({ head: 'glob', arm: ESSENCE_ARM });
    expect(signatureOf(castOf('skill', 'hero_kelvin'))).toMatchObject({ head: 'grenade' });
    expect(signatureOf(castOf('spell', 'alchemical_fire'))).toMatchObject({ head: 'flask' });
    // Only Essence Bomb has an arm time: the rest go off as they land.
    for (const id of ['hero_kelvin', 'vortex_web', 'alchemical_fire']) {
      expect((signatureOf(castOf('skill', id)) as { arm?: number }).arm).toBeUndefined();
    }
  });

  it('leaves everything else to its plain look: other casts, an item put on, no cast at all', () => {
    expect(signatureOf(castOf('skill', 'hero_seven'))).toBeNull();
    expect(signatureOf(castOf('ult', 'ult_lady_geist'))).toBeNull();
    expect(signatureOf(castOf('spell', 'cold_front'))).toBeNull();
    expect(signatureOf(castOf('equip', 'hero_kelvin'))).toBeNull();
    expect(signatureOf(null)).toBeNull();
  });
});

describe('a signature on the timeline', () => {
  const hit = (iid: string, cast: 'skill' | 'spell' | 'ult', o: Partial<HitFx> = {}) =>
    ev({ kind: 'hit', iid, amount: 3, type: 'spirit', ko: false, cast, source: { iid: 'c', cardId: 'hero_kelvin', owner: '0' }, ...o });

  it('a bomb lands later than a bolt would: it is lobbed', () => {
    const tl = buildFxTimeline([castOf('skill', 'hero_kelvin'), hit('t', 'skill')]);
    expect(tl.impactDelay.t).toBe(T.castLead + signatureLead(signatureOf(castOf('skill', 'hero_kelvin'))));
    expect(tl.impactDelay.t).toBeGreaterThan(T.castLead);
  });

  it('Essence Bomb lands, lies armed a beat, and only then bursts', () => {
    const tl = buildFxTimeline([castOf('skill', 'hero_lady_geist'), hit('t', 'skill')]);
    expect(tl.impactDelay.t).toBe(T.castLead + 300 + ESSENCE_ARM);
    const grenade = buildFxTimeline([castOf('skill', 'hero_kelvin'), hit('t', 'skill')]);
    expect(tl.impactDelay.t - grenade.impactDelay.t).toBe(ESSENCE_ARM);
  });

  it('a vacuum grenade lands, sucks the air in, and only then does its damage', () => {
    const tl = buildFxTimeline([castOf('spell', 'vortex_web'), hit('t', 'spell')]);
    expect(tl.impactDelay.t).toBe(T.cardLead + T.castLead + 300 + VORTEX_PULL);
  });

  it("a bomb's thrower sees to itself once it has gone off, not while it is in the air", () => {
    const tl = buildFxTimeline([castOf('skill', 'hero_kelvin'), hit('t', 'skill'), ev({ kind: 'heal', iid: 'c', amount: 3 })]);
    expect(tl.impactDelay.c).toBe(tl.impactDelay.t + AFTER_BLAST + T.stagger);
    // A plain cast's self-effects still land as the charge lets go, long before its bolt.
    const plain = buildFxTimeline([castOf('skill', 'hero_seven'), hit('t', 'skill'), ev({ kind: 'heal', iid: 'c', amount: 3 })]);
    expect(plain.impactDelay.c).toBe(T.selfLead + T.stagger);
    expect(plain.impactDelay.c).toBeLessThan(plain.impactDelay.t);
  });

  it("a black hole's blows wait for it to swallow, then ripple out from the first", () => {
    const tl = buildFxTimeline([castOf('ult', 'ult_dynamo'), hit('a', 'ult'), hit('b', 'ult'), hit('d', 'ult')]);
    const first = T.ultLead + T.castLead + signatureLead({ kind: 'singularity', color: '', hot: '' });
    expect([tl.impactDelay.a, tl.impactDelay.b, tl.impactDelay.d]).toEqual([first, first + T.stagger, first + 2 * T.stagger]);
    expect(first - T.ultLead).toBeGreaterThan(1500);
  });

  it("Spirit Burn's blast follows the hit that set it off", () => {
    const tl = buildFxTimeline([castOf('skill', 'hero_seven'), hit('t', 'skill', { tag: 'spirit_burn', cast: 'proc' }), hit('t', 'skill')]);
    const [burn, main] = tl.items.filter((i) => i.ev.kind === 'hit');
    expect(burn.at - main.at).toBe(TAG_INFO.spirit_burn.lead);
  });

  it("the cast's landings are its own first beat on every other card — not a rider's, not the caster's", () => {
    const cast = castOf('skill', 'hero_kelvin');
    const batch = [
      cast, hit('t', 'skill', { tag: 'spirit_burn', cast: 'proc' }), hit('t', 'skill'),
      ev({ kind: 'shield', iid: 'u', absorbed: 3, broken: false, type: 'spirit', cast: 'skill' }),
      ev({ kind: 'heal', iid: 'c', amount: 2 }),
    ];
    const tl = buildFxTimeline(batch);
    const rect = { left: 0, top: 0, width: 100, height: 140 };
    const rects = new Map([['t', rect], ['u', rect], ['c', rect]]);
    const landed = castLandings(cast, tl, rects);
    expect(landed.map((l) => l.iid).sort()).toEqual(['t', 'u']);
    expect(landed.find((l) => l.iid === 't')!.at).toBe(tl.impactDelay.t);
  });
});

describe('what the stage throws for a signature', () => {
  it('a bomb is lobbed: it climbs high over the table on its way and comes down on its target', () => {
    const to = { x: 400, y: 100 };
    const [b] = lob({ from: at, to, color: '#7af1ff', dur: 600, head: 'crystal' }) as Bolt[];
    expect(b.head).toBe('crystal');
    const world = run([b], 0.3);
    const mid = world.ents[0] as Bolt;
    expect(mid.z).toBeGreaterThan(100);
    // Height climbs the screen, so a lob straight up it swings out to one side as well.
    expect(Math.abs(mid.x - at.x)).toBeGreaterThan(15);
    run([b], 0.32);
    expect(Math.hypot(b.x - to.x, b.y - to.y)).toBeLessThan(25);
    expect(b.z).toBeLessThan(30);
  });

  it('a thing can gather in the hand before it is thrown, and lie armed where it lands', () => {
    const to = { x: 400, y: 100 };
    const [b] = lob({ from: at, to, color: '#8e0b1f', dur: 600, head: 'glob', lead: 240, rest: 280, shed: 'drop', embers: 20 }) as Bolt[];
    expect(b.life).toBeCloseTo(0.24 + 0.6 + 0.28 + 0.12);
    // Gathering: it has not left the hand.
    const held = run([b], 0.2).ents.find((e): e is Bolt => e.t === 'bolt')!;
    expect(held).toMatchObject({ x: at.x, y: at.y, z: 40 });
    expect(held.tail).toHaveLength(0);
    // Armed: it lies on its target, and what it shed on the way is beads of
    // ink that splash where they land.
    const world = run([b], 0.24 + 0.6 + 0.15);
    const armed = world.ents.find((e): e is Bolt => e.t === 'bolt')!;
    expect(armed).toMatchObject({ x: to.x, y: to.y, z: 8 });
    expect(world.ents.some((e) => e.t === 'particle' && e.kind === 'drop') || world.ents.some((e) => e.t === 'decal')).toBe(true);
    expect(world.ents.some((e) => e.t === 'particle' && e.kind === 'ember')).toBe(false);
  });

  it('fire climbs as it burns, and cools to smoke rather than falling', () => {
    const fl = flames({ at, seed: 3, count: 6, color: '#ff5a14', hot: '#ffd04a' }) as Particle[];
    expect(fl.every((f) => f.kind === 'flame' && f.gravity < 0)).toBe(true);
    const z0 = fl.map((f) => f.z);
    run(fl, 0.3);
    fl.forEach((f, i) => expect(f.z).toBeGreaterThan(z0[i]));
  });

  it('a fireball is fire, light, debris and smoke, and burns a scorch into the paper', () => {
    const ents = fireball({ at, r: 60, color: '#ff5a14', hot: '#ffd04a', seed: 9 });
    // The fire is the blast: no bubble of light over it to wash it out.
    expect(kinds(ents)).toEqual(new Set(['flash', 'flame', 'ring', 'spark', 'ember', 'scrap', 'puff', 'decal']));
    expect((ents.find((e) => e.t === 'decal') as Decal).style).toBe('scorch');
    // A ball of fire is many tongues — fewer than it was, each now a shaped tongue rather than a blob.
    expect(ents.filter((e) => e.t === 'particle' && e.kind === 'flame').length).toBeGreaterThanOrEqual(18);
    expect(fireball({ at, r: 60, color: '#ff5a14', hot: '#ffd04a', seed: 9, scorch: false }).some((e) => e.t === 'decal')).toBe(false);
  });

  it('a frost grenade throws ice and mist, and leaves frost on the paper', () => {
    const ents = frostBurst({ at, r: 60, seed: 4 });
    expect(kinds(ents)).toEqual(new Set(['flash', 'ring', 'tracer', 'shard', 'puff', 'ember', 'decal']));
    expect((ents.find((e) => e.t === 'decal') as Decal).style).toBe('frost');
  });

  it("the frost grenade's star is a snowflake's: six arms of cold, sixty degrees apart", () => {
    const arms = frostBurst({ at, r: 60, seed: 4 }).filter((e): e is Tracer => e.t === 'tracer');
    expect(arms).toHaveLength(6);
    const angles = arms.map((t) => Math.atan2(t.b.y - at.y, t.b.x - at.x)).sort((p, q) => p - q);
    for (let i = 1; i < 6; i++) expect(angles[i] - angles[i - 1]).toBeCloseTo(Math.PI / 3);
  });

  it('ice bursts up out of the card, stands, and only then shatters', () => {
    const ents = frostBurst({ at, r: 60, seed: 4 });
    const spikes = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'shard' && e.z < 0);
    expect(spikes.length).toBeGreaterThanOrEqual(5);
    // Each climbs out of the table and stays standing, with nothing pulling it down.
    const stood = run(spikes.map((p) => ({ ...p, delay: 0 })), 0.3).ents as Particle[];
    for (const p of stood) {
      expect(p.z).toBeGreaterThan(0);
      expect(p.landed).toBe(false);
    }
    // The splinters fly once the last of them has stood its time.
    const lastUp = Math.max(...spikes.map((p) => p.delay));
    const splinters = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'shard' && e.z > 0 && e.vz > 0 && e.gravity > 0);
    expect(splinters.filter((p) => p.delay > lastUp).length).toBeGreaterThanOrEqual(spikes.length);
  });

  it('Essence Bomb bursts into a crown of blood that comes down round the card and on its neighbours', () => {
    const ents = essenceBurst({ at, r: 60, seed: 3, color: '#8e0b1f', hot: '#ff6f6a', dark: 'rgba(34, 4, 12, 0.66)', pale: '#d9f6e6' });
    const blood = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'drop');
    expect(blood.length).toBeGreaterThan(25);
    // It has mass: it erupts out of the card at once as a body of blood — a
    // column and a crown, reaching higher than the card is wide…
    const [gush] = ents.filter((e): e is Gush => e.t === 'gush');
    expect(gush).toMatchObject({ x: at.x, y: at.y, delay: 0 });
    expect(gush.h).toBeGreaterThan(60);
    expect(gush.life).toBeLessThanOrEqual(0.55);
    // …and comes apart into a few heavy gobs among the fine spray.
    const sizes = blood.map((b) => b.size);
    expect(sizes.filter((z) => z >= 5).length).toBeGreaterThanOrEqual(5);
    expect(sizes.filter((z) => z < 3).length).toBeGreaterThanOrEqual(10);
    // No fire in it: it is a splash, not a campfire.
    expect(ents.some((e) => e.t === 'particle' && e.kind === 'flame')).toBe(false);
    const world = run(ents, 1.4);
    const splats = world.ents.filter((e): e is Decal => e.t === 'decal');
    expect(splats.length).toBe(blood.length);
    expect(splats.some((d) => Math.hypot(d.x - at.x, d.y - at.y) > 120)).toBe(true);
  });

  it('Lady Geist draws her blood up off her card to the point she throws from', () => {
    const beads = essenceDraw({ at, r: 60, z: 40, color: '#8e0b1f', seed: 1, dur: 240 }) as Particle[];
    expect(beads.every((b) => b.kind === 'drop' && b.z < 5 && b.vz > 0)).toBe(true);
    // All of them have risen into it by the time it is thrown.
    for (const b of beads) expect(b.delay + b.life).toBeCloseTo(0.24);
    const risen = run(beads.map((b) => ({ ...b, delay: 0 })), 0.12).ents as Particle[];
    for (const b of risen) expect(b.landed).toBe(false);
  });

  it('a flask shatters into glass and fire, and leaves the card burning', () => {
    const burst = flaskBurst({ at, r: 60, color: '#8f45f5', hot: '#ffbdec', glass: '#efbcb4', seed: 2 });
    expect(burst.some((e) => e.t === 'particle' && e.kind === 'shard' && e.color === '#efbcb4')).toBe(true);
    expect(burst.some((e) => e.t === 'particle' && e.kind === 'flame')).toBe(true);
    const pool = firePool({ at, w: 120, h: 170, color: '#8f45f5', hot: '#ffbdec', seed: 5, dur: 1000, count: 12 });
    const fl = pool.filter((e): e is Particle => e.t === 'particle');
    expect(fl).toHaveLength(12);
    // Low flames over the card, lit one after another across the whole time.
    expect(fl.every((f) => f.kind === 'flame' && f.z < 5 && Math.abs(f.x - at.x) <= 60 && Math.abs(f.y - at.y) <= 85)).toBe(true);
    expect(Math.max(...fl.map((f) => f.delay))).toBeGreaterThan(0.8);
    expect((pool.find((e) => e.t === 'decal') as Decal).style).toBe('scorch');
  });

  it('a vacuum grenade draws the air in to its middle, then pops into a web that winds itself tight', () => {
    const ents = vortexPop({ at, r: 60, color: '#8f9dff', seed: 5, pull: 200, tight: 340 });
    // The air: motes from all round, gone into the middle by the pop.
    const air = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'ember' && e.delay + e.life <= 0.2 + 1e-6);
    expect(air.length).toBeGreaterThan(8);
    expect(air.every((m) => Math.hypot(m.x - at.x, m.y - at.y) > 60)).toBe(true);
    run(air, 0.19);
    for (const m of air) expect(Math.hypot(m.x - at.x, m.y - at.y)).toBeLessThan(15);
    // The web pops as the air is gone, wide — well past the card it lands on —
    // and is tightest as the blow lands.
    const [w] = ents.filter((e): e is Web => e.t === 'web');
    expect(w.delay).toBeCloseTo(0.2);
    expect(w.r).toBeGreaterThan(60 * 2);
    expect(w.tight).toBeCloseTo(0.34);
    expect(w.life).toBeGreaterThan(w.tight + 0.3);
    // What it catches is dragged in along it while it winds, and is in by the snap.
    const caught = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'ember' && e.delay >= 0.2 - 1e-6 && Math.abs(e.delay + e.life - 0.52) < 0.01);
    expect(caught.length).toBeGreaterThan(5);
    for (const m of caught) expect(Math.hypot(m.x - at.x, m.y - at.y)).toBeGreaterThan(w.r * 0.6);
    for (const m of caught) {
      const end = run([{ ...m, delay: 0 }], m.life - 0.02).ents[0] as Particle;
      expect(Math.hypot(end.x - at.x, end.y - at.y)).toBeLessThan(w.r * 0.2);
    }
    // The snap: a flash at its heart as it is pulled tight.
    expect(ents.some((e) => e.t === 'flash' && Math.abs(e.delay - 0.54) < 1e-6)).toBe(true);
  });

  it('blood sprays out of a wound and splashes where it lands', () => {
    const ents = bloodSpray({ at, seed: 2, count: 8, dir: -Math.PI / 2 });
    const drops = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'drop');
    expect(drops).toHaveLength(8);
    // Into a cone up the table.
    expect(drops.every((d) => d.vy < 0)).toBe(true);
    const world = run(ents, 1.4);
    expect(world.ents.filter((e) => e.t === 'decal').length).toBe(8);
  });

  it('a black hole hangs where it is told and swallows: what falls in spirals down to it', () => {
    const ents = blackHole({ at, z: 50, r: 25, color: '#ffb347', hot: '#fff1c4', life: 1500, seed: 7 });
    const [hole] = ents.filter((e): e is Hole => e.t === 'hole');
    expect(hole).toMatchObject({ x: at.x, y: at.y, z: 50, r: 25, burst: 0 });
    expect(hole.life).toBeCloseTo(1.5);
    const matter = ents.filter((e): e is Particle => e.t === 'particle');
    expect(matter.length).toBeGreaterThan(40);
    // Every bit of it starts well out from the hole and has fallen in before it collapses.
    for (const m of matter) {
      expect(Math.hypot(m.x - at.x, m.y - at.y)).toBeGreaterThan(25 * 2.5);
      expect(m.delay + m.life).toBeLessThanOrEqual(hole.life - hole.close + 1e-6);
    }
    // …down to its rim, at its height, where it goes out.
    const one = matter[0];
    expect(one.kind).toBe('ember');
    const r0 = Math.hypot(one.x - at.x, one.y - at.y);
    const fallen = run([{ ...one, delay: 0 }], one.life - 0.02).ents[0] as Particle;
    expect(Math.hypot(fallen.x - at.x, fallen.y - at.y)).toBeLessThan(r0 * 0.25);
    expect(Math.abs(fallen.z - 50)).toBeLessThan(6);
    // Grit and dust are lifted off the paper beneath, up to it.
    const lifted = matter.filter((m) => m.kind === 'scrap' || m.kind === 'puff');
    expect(lifted.length).toBeGreaterThan(5);
    for (const m of lifted) {
      expect(m.z).toBeLessThan(2);
      const up = run([{ ...m, delay: 0 }], m.life - 0.02).ents[0] as Particle;
      expect(up.z).toBeGreaterThan(40);
    }
    // Light falls straight in from all round, and goes out at its glass.
    const streaks = matter.filter((m) => m.kind === 'spark');
    expect(streaks.length).toBeGreaterThan(8);
    for (const m of streaks) {
      const d0 = Math.hypot(m.x - at.x, m.y - at.y, m.z - 50);
      const end = run([{ ...m, delay: 0 }], m.life - 0.01, 1 / 240).ents[0] as Particle;
      expect(Math.hypot(end.x - at.x, end.y - at.y, end.z - 50)).toBeLessThan(Math.min(d0 * 0.6, 25 * 1.6));
    }
    // And the table under it is drawn in, ring after ring.
    const drawn = ents.filter((e): e is Ring => e.t === 'ring');
    expect(drawn.length).toBeGreaterThanOrEqual(2);
    for (const g of drawn) expect(g.r1).toBeLessThan(g.r0);
  });

  it('a singularity falls in, then lets go in one blast: its arcs flung out, its stars spilled', () => {
    const ents = singularity({ at, z: 50, r: 25, color: '#ffb347', hot: '#fff1c4', life: 1500, seed: 7 });
    const [hole] = ents.filter((e): e is Hole => e.t === 'hole');
    // The globe is gone at its life; the hole lives on as long as its arcs fly.
    expect(hole.burst).toBeGreaterThan(0.2);
    expect(hole.life).toBeCloseTo(1.5 + hole.burst);
    // The blast — a flash and shockwaves running out — comes as it falls in.
    const blast = ents.filter((e) => e.t === 'flash' || (e.t === 'ring' && e.r1 > e.r0));
    expect(blast.length).toBeGreaterThanOrEqual(3);
    for (const b of blast) expect(b.delay).toBeGreaterThan(1.4);
    // Just before it, the table is drawn in hard.
    expect(ents.some((e) => e.t === 'ring' && e.r1 < e.r0 && e.delay > 1.2 && e.delay < 1.5 && e.r0 > 25 * 6)).toBe(true);
    // The sparks are thrown from the hole, in the air, not off the paper; its stars spill out.
    const sparks = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'spark' && e.delay > 1.4);
    expect(sparks.length).toBeGreaterThan(10);
    expect(sparks.every((s) => s.z > 40)).toBe(true);
    const stars = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'star');
    expect(stars.length).toBeGreaterThan(6);
    expect(stars.every((s) => s.delay >= 1.5 - 1e-6 && s.z > 40)).toBe(true);
  });

  it('a card the singularity lets go of is thrown down onto the table: dust blown out from under it', () => {
    const ents = thrownDown({ at, r: 50, color: '#ffb347', hot: '#fff1c4', seed: 3 });
    expect(kinds(ents)).toEqual(new Set(['puff', 'scrap', 'ring', 'spark']));
    const dust = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'puff');
    // From under the card's edge, outward.
    for (const d of dust) {
      const out = (d.x - at.x) * d.vx + (d.y - at.y) * d.vy;
      expect(out).toBeGreaterThan(0);
    }
  });

  it('blood flies in strings, not beads: a heavy drop leads, smaller ones follow it on the same arc', () => {
    const ents = bloodSpray({ at, seed: 4, count: 9, dir: -Math.PI / 2 });
    const drops = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'drop');
    expect(drops).toHaveLength(9);
    // Followers: a smaller drop a beat behind the one before it, going the same way.
    const followers = drops.filter((d, i) => i > 0 && d.delay > drops[i - 1].delay && d.size < drops[i - 1].size
      && Math.abs(Math.atan2(d.vy, d.vx) - Math.atan2(drops[i - 1].vy, drops[i - 1].vx)) < 1e-6);
    expect(followers.length).toBeGreaterThanOrEqual(3);
    expect(drops.every((d) => d.color === BLOOD)).toBe(true);
  });

  it('a splat lands drawn out the way its drop was going, and lies a while as a pool', () => {
    const world = run(bloodSpray({ at, seed: 4, count: 3, dir: 0, spread: 0.01, power: 1.4 }), 0.9);
    const pools = world.ents.filter((e): e is Decal => e.t === 'decal');
    expect(pools).toHaveLength(3);
    for (const p of pools) {
      expect(Math.abs(p.angle!)).toBeLessThan(0.05);
      expect(p.stretch!).toBeGreaterThan(0.2);
      expect(p.life).toBeGreaterThan(2);
    }
  });

  it('blood drips off the card where its runs reach the edge, one after another', () => {
    const drips = bleedSpill({ at, width: 80, seed: 1, count: 6, xs: [380, 420], gap: 150 }) as Particle[];
    expect(drips).toHaveLength(6);
    expect(new Set(drips.map((d) => Math.round(d.x / 10) * 10))).toEqual(new Set([380, 420]));
    // Each run's drips come in turn, not at once.
    const fromFirst = drips.filter((d) => Math.abs(d.x - 380) < 5).map((d) => d.delay);
    expect(Math.max(...fromFirst) - Math.min(...fromFirst)).toBeGreaterThan(0.2);
  });

  it("Djinn's Mark: one eye per stack hangs over the card's top, in a row", () => {
    const row = markRow(at, 100, 140, 3);
    expect(row).toHaveLength(3);
    expect(row.every((m) => m.y < at.y && m.z > 40)).toBe(true);
    expect(row[0].x).toBeLessThan(row[1].x);
    expect(row[1].x).toBeLessThan(row[2].x);
    expect(markRow(at, 100, 140, 9)).toHaveLength(4);
  });

  it("Djinn's Mark gathering: the stacks' eyes fly in and one great eye opens over the card, going off as the gathering ends", () => {
    const dur = 640;
    const ents = djinnGather({ at, w: 100, h: 140, stacks: 3, color: '#e6a861', hot: '#ffe2a8', seed: 2, dur });
    const eyes = ents.filter((e): e is Sigil => e.t === 'sigil' && e.form === 'eye');
    const small = eyes.filter((e) => e.move);
    const [great] = eyes.filter((e) => e.burst != null);
    expect(small).toHaveLength(3);
    // They hang where the row is, and arrive where the great eye opens, as it opens.
    for (const e of small) {
      expect(e.move!.y).toBeLessThan(at.y);
      expect(e.x).toBe(great.x);
      expect(e.delay + e.life).toBeCloseTo(great.delay, 1);
    }
    expect(great.r).toBeGreaterThan(small[0].r * 2);
    expect(great.open).toBeGreaterThan(0);
    expect(great.delay + great.burst!).toBeCloseTo(dur / 1000, 5);
    // And a ring round it, art-deco.
    expect(ents.some((e) => e.t === 'sigil' && e.form === 'ring')).toBe(true);
  });

  it('a mark that makes the cap hands its eyes to the gathering; one that does not hangs its time', () => {
    const add = (handOver?: number) => (djinnMarkAdd({ at, w: 100, h: 140, stacks: 2, color: '#e6a861', hot: '#ffe2a8', seed: 1, hold: 900, handOver })
      .filter((e): e is Sigil => e.t === 'sigil'));
    const plain = add();
    expect(plain).toHaveLength(2);
    // The new one drops out of the air into its place.
    const fresh = plain.find((e) => e.move)!;
    expect(fresh.move!.z).toBeGreaterThan(fresh.z + 100);
    for (const e of plain) expect(e.delay + e.life).toBeCloseTo(0.9, 5);
    for (const e of add(350)) expect(e.delay + e.life).toBeCloseTo(0.35, 5);
    expect(MARKS_HANG).toBeGreaterThan(0);
  });

  it('the djinn let out: a twisting column out of the card, taller for more stacks, sand and fire wound up round it', () => {
    const ents = djinnRelease({ at, r: 50, stacks: 3, color: '#e6a861', hot: '#ffe2a8', seed: 3 });
    const [col] = ents.filter((e): e is Sigil => e.t === 'sigil' && e.form === 'column');
    expect(col).toMatchObject({ x: at.x, y: at.y });
    const tall = (stacks: number) => (djinnRelease({ at, r: 50, stacks, color: '', hot: '', seed: 3 }).find((e) => e.t === 'sigil') as Sigil).h!;
    expect(tall(3)).toBeGreaterThan(tall(1));
    const sand = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'puff' && !!e.orbit);
    expect(sand.length).toBeGreaterThan(6);
    // Wound round the column, and out from it as it climbs.
    expect(sand.every((p) => p.orbit!.pull < 0 && p.gravity < 0)).toBe(true);
    // Grains flung off its edge on the whirl, falling back.
    const grains = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'shard');
    expect(grains.length).toBeGreaterThan(4);
    expect(grains.every((g) => g.gravity > 0 && g.z > 0)).toBe(true);
    // Fire in its foot and core, climbing — but no fireball: no ball of blast.
    const fire = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'flame');
    expect(fire.length).toBeGreaterThan(3);
    expect(fire.every((f) => Math.hypot(f.x - at.x, f.y - at.y) < 50 * 0.2 && f.gravity < 0)).toBe(true);
    expect(ents.some((e) => e.t === 'dome')).toBe(false);
  });

  it("the djinn's column stops where the table does", () => {
    const h = (maxH?: number) => (djinnRelease({ at, r: 50, stacks: 3, color: '', hot: '', seed: 3, maxH }).find((e) => e.t === 'sigil') as Sigil).h!;
    expect(h(60)).toBe(60);
    expect(h(1000)).toBe(h());
    // Never squashed flat.
    expect(h(5)).toBeGreaterThanOrEqual(50);
  });

  it('a sigil is a ring unless it is told otherwise', () => {
    const [s] = sigil({ at, r: 70, color: '#e6a861', seed: 1, life: 900, z: 70 }) as Sigil[];
    expect(s).toMatchObject({ t: 'sigil', form: 'ring', x: at.x, y: at.y, z: 70, r: 70 });
  });

  it('Serrated Knives: a glint where it goes in, sparks kicked back, blood thrown on the way it was going', () => {
    const ents = knifeStrike({ at, dir: 0, seed: 5 });
    expect(kinds(ents)).toEqual(new Set(['flash', 'spark', 'drop', 'puff']));
    const sparks = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'spark');
    expect(sparks.every((p) => p.vx < 0)).toBe(true);
    const drops = ents.filter((e): e is Particle => e.t === 'particle' && e.kind === 'drop');
    expect(drops.every((p) => p.vx > 0)).toBe(true);
  });

  it('a web is strung from its middle, shoots out, and winds itself tight before it fades', () => {
    const [w] = web({ at, r: 80, color: '#8f9dff', seed: 3, strands: 7, pop: 120, tight: 340, life: 1100 }) as Web[];
    expect(w).toMatchObject({ t: 'web', x: at.x, y: at.y, r: 80, strands: 7 });
    expect(w.pop).toBeCloseTo(0.12);
    expect(w.tight).toBeCloseTo(0.34);
    expect(w.pop).toBeLessThan(w.tight);
    expect(w.tight).toBeLessThan(w.life);
    // A web that would be tight after it is gone is tight before it fades.
    const [late] = web({ at, r: 80, color: '#8f9dff', seed: 3, tight: 900, life: 600 }) as Web[];
    expect(late.tight).toBeLessThan(late.life);
  });
});
