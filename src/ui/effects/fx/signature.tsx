/**
 * The signature moves' own effects (signatures.ts says which moves those
 * are), and the tagged effects that earned a look of their own: Bleed,
 * Djinn's Mark, Spirit Burn.
 *
 *   SignatureCast   what a signature cast sends out: a bomb lobbed high over
 *                   the table at each target (Lady Geist's essence, Kelvin's
 *                   frost grenade, Vortex Web's vacuum grenade, a flask of
 *                   Alchemical Fire), or a black hole opened over the enemy
 *                   line that drags their cards toward it (Singularity)
 *   BombBlast       the bomb going off on the card it lands on — a crown of
 *                   blood, a snowflake of frost, a vacuum that pops into a
 *                   web, a flask of fire that leaves the card burning
 *   BleedGash       wounds torn across a card, blood sprayed from them in
 *                   time with a heartbeat
 *   DjinnSigil      Djinn's Mark gathering: a ring of runes under the card,
 *                   another hanging over it, a flame per stack circling in
 *   DjinnBlast      …and going off in a column of amber fire
 *   SpiritBurnBlast Spirit Burn: its eye opens in pink fire, and the card burns
 *
 * As everywhere in the FX layer, the card carries the print (washes, wounds,
 * rime) and the stage throws everything that leaves it.
 */
import { useContext, useEffect } from 'react';
import { motion } from 'framer-motion';
import type { CastFx } from '@/engine/types';
import { CARDS_BY_ID } from '@/cards';
import { heroAbilities } from '@/engine/query';
import { poster } from '../../poster';
import { FX_INK, FX_TIMING, TAG_INFO } from './fxCatalog';
import type { FxTimeline } from './fxTimeline';
import { FxImpulseContext, PULL_RELEASE } from './FxImpulse';
import { useFxCalm } from './FxMotionContext';
import { type Pt, type Rect, angleOf, center, clamp, seeded } from './geometry';
import { Fixed, FxCardContext, Numeral, Wash, numeralSize, sec } from './primitives';
import { LOB_FLIGHT, type Signature, VORTEX_PULL, VORTEX_SUCK } from './signatures';
import { useStage } from './stage/FxStage';
import {
  bloodSpray, bolt, djinnWisps, embers, essenceBurst, essenceDraw, fireball, firePool, flaskBurst, frostBurst, lob, pillar, ring, sigil, singularity, thrownDown, vortexPop,
} from './stage/emitters';

type Bomb = Extract<Signature, { kind: 'bomb' }>;
type Hole = Extract<Signature, { kind: 'singularity' }>;

/** Where a cast lands: the first beat of its own on every card but the
 *  caster's — the hit, or the Shield or the shrug that met it. */
export function castLandings(cast: CastFx, timeline: FxTimeline, rects: Map<string, Rect>): { iid: string; rect: Rect; at: number }[] {
  const first = new Map<string, number>();
  for (const it of timeline.items) {
    const e = it.ev;
    if (e.kind !== 'hit' && e.kind !== 'shield' && e.kind !== 'immune') continue;
    if (e.iid === cast.iid || e.cast !== cast.castKind || (e.kind === 'hit' && e.tag)) continue;
    first.set(e.iid, Math.min(first.get(e.iid) ?? Infinity, it.at));
  }
  return [...first].flatMap(([iid, at]) => {
    const rect = rects.get(iid);
    return rect ? [{ iid, rect, at }] : [];
  });
}

/** The HP a hero's skill cost it, if it costs any (Essence Bomb's). */
function hpCostOf(cast: CastFx): number {
  const data = CARDS_BY_ID[cast.cardId];
  if (cast.castKind !== 'skill' || data?.type !== 'hero') return 0;
  return heroAbilities(data).find((k) => k.kind === 'skill')?.ability.hpCost ?? 0;
}

// ---------------------------------------------------------------------------
// The cast.
// ---------------------------------------------------------------------------

export function SignatureCast({ sig, cast, at, timeline, rects }: {
  sig: Signature; cast: CastFx; at: number; timeline: FxTimeline; rects: Map<string, Rect>;
}) {
  const casterRect = cast.iid ? rects.get(cast.iid) : undefined;
  const landings = castLandings(cast, timeline, rects);
  if (sig.kind === 'singularity') {
    return landings.length ? <SingularityCast sig={sig} cast={cast} at={at} landings={landings} casterRect={casterRect} /> : null;
  }
  const cost = hpCostOf(cast);
  return (
    <>
      {landings.map((l, i) => (
        <Lob key={l.iid} sig={sig} from={casterRect ? center(casterRect) : offscreen(l.rect, cast.by)} rect={l.rect}
          land={l.at - (sig.flavor === 'vortex' ? VORTEX_PULL : 0) - (sig.arm ?? 0)} seed={cast.seq + i * 31}
          lead={sig.head === 'glob' && casterRect ? FX_TIMING.castCharge : 0} />
      ))}
      {casterRect && sig.flavor === 'essence' && <EssenceWindUp rect={casterRect} at={at} sig={sig} seed={cast.seq} cost={cost} />}
      {sig.flavor === 'vortex' && landings.map((l) => <VortexSnare key={`snare-${l.iid}`} iid={l.iid} at={l.at} />)}
    </>
  );
}

/** A thrower nobody can point at throws from their own edge of the screen. */
function offscreen(rect: Rect, by: string): Pt {
  const c = center(rect);
  return { x: c.x, y: by === '0' ? window.innerHeight + 60 : -60 };
}

/** One bomb in the air, landing on `rect` at `land`; a glob of essence first
 *  gathers `lead` ms in its thrower's hand, and an armed bomb lies where it
 *  lands for its arm time. */
function Lob({ sig, from, rect, land, seed, lead = 0 }: { sig: Bomb; from: Pt; rect: Rect; land: number; seed: number; lead?: number }) {
  useStage((s) => s.at(land - LOB_FLIGHT - lead, (stage) => stage.add(lob({
    from, to: center(rect), color: sig.color, alt: sig.shell ?? sig.hot, dur: LOB_FLIGHT,
    size: sig.head === 'glob' || sig.head === 'flask' ? 13 : sig.head === 'plasma' ? 11 : sig.head === 'grenade' ? 14 : sig.head === 'crystal' ? 10 : 9,
    head: sig.head, spin: 9 + seeded(seed)() * 8,
    // A glob sheds beads of blood that splash where they land; the rest, motes.
    embers: sig.head === 'plasma' ? 70 : sig.head === 'glob' ? 16 : 40,
    shed: sig.head === 'glob' ? 'drop' : undefined,
    lead, rest: sig.arm,
  }))));
  return null;
}

/** Lady Geist bleeds for her bomb: her blood is drawn up out of her card and
 *  balled into a glob over it (the lob's own head, swelling), before she
 *  throws. */
function EssenceWindUp({ rect, at, sig, seed, cost }: { rect: Rect; at: number; sig: Bomb; seed: number; cost: number }) {
  const charge = FX_TIMING.castCharge;
  useStage((s) => s.at(at, (stage) => {
    stage.add(essenceDraw({ at: center(rect), r: rect.width * 0.5, z: 40, color: sig.color, seed, dur: charge, density: stage.density }));
  }));
  return (
    <>
      <Fixed rect={rect} clip z={88}>
        <Wash color={poster.red} peak={0.4} at={at} dur={charge + 160} radial holdFrac={0.4} />
      </Fixed>
      {cost > 0 && (
        <Fixed rect={rect} z={89}>
          <Numeral text={`−${cost}`} ink={poster.red} at={at + 60} dur={700} size={numeralSize(rect) * 0.7} top="62%" />
        </Fixed>
      )}
    </>
  );
}

/** Singularity: a bolt off the caster to a point over the enemy line, where
 *  Dynamo's globe opens and hangs, swallowing — a night of amber stars in
 *  dark glass, ringed by broken arcs — while the light round it goes and the
 *  table rumbles. The cards it is over are lifted off the table toward it,
 *  turning as they rise, and as it falls in on itself and lets go (the first
 *  blow) they are thrown back down. */
function SingularityCast({ sig, cast, at, landings, casterRect }: {
  sig: Hole; cast: CastFx; at: number; landings: { iid: string; rect: Rect; at: number }[]; casterRect?: Rect;
}) {
  const bus = useContext(FxImpulseContext);
  const first = Math.min(...landings.map((l) => l.at));
  const hole = {
    x: landings.reduce((s, l) => s + center(l.rect).x, 0) / landings.length,
    y: landings.reduce((s, l) => s + center(l.rect).y, 0) / landings.length,
  };
  const width = landings.reduce((s, l) => s + l.rect.width, 0) / landings.length;
  const r = clamp(width * 0.36, 24, 60);
  // Low over the cards: height climbs the screen, and much higher would lift
  // it clear of the line it is swallowing.
  const z = clamp(width * 0.36, 32, 70);
  const openAt = at + FX_TIMING.castCharge + 160;
  const pullAt = openAt + 160;
  useStage((s) => {
    if (casterRect) {
      s.at(openAt - 200, (stage) => stage.add(bolt({ from: center(casterRect), to: hole, color: sig.color, alt: sig.hot, dur: 210, size: 8, z1: z, arc: 30, ease: 1.3 })));
    }
    s.at(openAt, (stage) => {
      // Its life is short of the first blow by the frames the world is held
      // for at the pinch (below) and a little more, so it lets go just as the
      // first blow lands.
      stage.add(singularity({ at: hole, z, r, color: sig.color, hot: sig.hot, life: first - openAt - PINCH - 40, seed: cast.seq, density: stage.density }));
      stage.shake(0.45);
    });
    // The table rumbles while it swallows, harder as it goes.
    for (let t = pullAt; t < first - 260; t += 150) {
      const u = (t - pullAt) / Math.max(1, first - 260 - pullAt);
      s.at(t, (stage) => stage.shake(0.12 + 0.12 * u));
    }
    // It falls in on itself: the table lurches toward it, the world hangs
    // still a moment at the pinch, and it lets go.
    s.at(first - 240, (stage) => stage.shake(0.35));
    s.at(first - PINCH - 100, (stage) => stage.hold(PINCH));
    s.at(first, (stage) => stage.shake(1));
  });
  useEffect(() => {
    if (!bus) return;
    const timers = landings.map((l) => {
      const c = center(l.rect);
      // A card far from it is dragged hard across the table; the one beneath
      // it mostly just rises.
      const reach = clamp(Math.hypot(hole.x - c.x, hole.y - c.y) / Math.max(1, l.rect.width), 0.15, 1);
      return setTimeout(() => bus.emit(l.iid, {
        // Held up until it lets go, then thrown down (a blow landing then
        // takes the card over from wherever it is).
        kind: 'pull', angle: angleOf(c, hole), strength: reach, duration: Math.max(0.3, (first - pullAt) / 1000 + PULL_RELEASE),
      }), pullAt);
    });
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bus]);
  // The light drains out of the cards it hangs over, toward it — a print, so
  // it still tells the story under calm motion.
  return (
    <>
      {landings.map((l) => {
        const c = center(l.rect);
        const ox = clamp(50 + ((hole.x - c.x) / l.rect.width) * 60, 0, 100);
        const oy = clamp(50 + ((hole.y - c.y) / l.rect.height) * 60, 0, 100);
        return (
          <FxCardContext.Provider key={l.iid} value={l.iid}>
            <Fixed rect={l.rect} clip z={79}>
              <Wash color={HOLE_NIGHT} peak={0.5} at={openAt} dur={first - openAt + 260} radial holdFrac={0.8} origin={`${ox.toFixed(0)}% ${oy.toFixed(0)}%`} />
            </Fixed>
          </FxCardContext.Provider>
        );
      })}
    </>
  );
}

/** How long the world hangs still as the singularity pinches shut, ms. */
const PINCH = 110;

/** The night the singularity drains a card to. */
const HOLE_NIGHT = '#0d0a22';

/** Singularity's blow on one card: the globe has let it go and it is thrown
 *  back down onto the table — dust blown out from under it, grit kicked up —
 *  with the globe's amber light flaring on its print and draining away. (The
 *  blast is the globe's own, over the line: SingularityCast.) */
export function SingularityBlow({ sig, rect, at, hold, seed, z = 80 }: { sig: Hole; rect: Rect; at: number; hold: number; seed: number; z?: number }) {
  useStage((s) => s.at(at, (stage) => stage.add(thrownDown({
    at: center(rect), r: rect.width / 2, color: sig.color, hot: sig.hot, seed, density: stage.density,
  }))));
  return (
    <Fixed rect={rect} clip z={z}>
      <Wash color={sig.color} peak={0.55} at={at} dur={hold * 0.7} radial holdFrac={0.3} />
      <Wash color={FX_INK.cream} peak={0.45} at={at} dur={200} radial />
      <Wash color={HOLE_NIGHT} peak={0.3} at={at + 140} dur={hold * 0.7} radial holdFrac={0.4} />
    </Fixed>
  );
}

// ---------------------------------------------------------------------------
// Bombs going off.
// ---------------------------------------------------------------------------

/** Lady Geist's essence: the smoke its blood goes up in, and her own pale. */
const ESSENCE_DARK = 'rgba(34, 4, 12, 0.66)';
const ESSENCE_PALE = '#d9f6e6';

export function BombBlast({ sig, rect, at, hold, seed, crowd = 1, z = 80 }: {
  sig: Bomb; rect: Rect; at: number; hold: number; seed: number;
  /** How many of these go off together (a flask at every enemy): they share
   *  one blast's worth of fire between them, near enough. */
  crowd?: number; z?: number;
}) {
  const c = center(rect);
  const r = rect.width / 2;
  const share = 1 / Math.sqrt(Math.max(1, crowd));
  const arm = sig.arm ?? 0;
  useStage((s) => {
    switch (sig.flavor) {
      case 'frost':
        s.at(at, (stage) => {
          stage.add(frostBurst({ at: c, r, seed, color: sig.color, density: stage.density * share }));
          stage.shake(0.3);
        });
        break;
      case 'vortex':
        s.at(at - VORTEX_PULL, (stage) => stage.add(vortexPop({
          at: c, r, color: sig.color, hot: sig.hot, deep: VORTEX_DEEP, seed, pull: VORTEX_SUCK, tight: VORTEX_PULL - VORTEX_SUCK, density: stage.density * share,
        })));
        s.at(at - VORTEX_PULL + VORTEX_SUCK, (stage) => stage.shake(0.25));
        break;
      case 'fire':
        s.at(at, (stage) => {
          // The flask shatters and the fire goes up — and the card goes on
          // burning, in a low pool of it, while its stickers land.
          stage.add(flaskBurst({ at: c, r, color: sig.color, hot: sig.hot, glass: sig.shell ?? sig.hot, seed, density: stage.density * share }));
          stage.add(firePool({ at: c, w: rect.width, h: rect.height, color: sig.color, hot: sig.hot, seed: seed + 9, dur: 1100, count: 10, delay: 140, density: stage.density * share }));
        });
        break;
      case 'essence':
        // Armed, it beats twice on the card; then it bursts.
        for (const beat of [0.36, 0.62]) {
          s.at(at - arm * (1 - beat), (stage) => {
            stage.add(ring({ at: c, r0: r * 0.12, r1: r * 0.75, color: sig.hot, width: 3, life: 300, z: 3 }));
            stage.shake(0.08);
          });
        }
        s.at(at, (stage) => {
          stage.add(essenceBurst({ at: c, r, seed, color: sig.color, dark: ESSENCE_DARK, pale: ESSENCE_PALE, density: stage.density * share }));
          stage.shake(0.4);
        });
        break;
    }
    s.at(at, (stage) => stage.hold(50));
  });
  const w = rect.width;
  return (
    <Fixed rect={rect} clip z={z}>
      {sig.flavor === 'essence' && arm > 0 && (
        // The bomb's heartbeat on the card while it lies armed.
        <>
          <Wash color={poster.red} peak={0.28} at={at - arm * 0.72} dur={150} radial />
          <Wash color={poster.red} peak={0.36} at={at - arm * 0.44} dur={150} radial />
        </>
      )}
      <Wash color={sig.color} peak={0.45} at={at} dur={hold * 0.8} radial holdFrac={0.35} />
      <Wash color={FX_INK.cream} peak={0.5} at={at} dur={200} radial />
      {sig.flavor === 'fire' && <Wash color="#22102c" peak={0.34} at={at + 120} dur={hold * 0.85} radial holdFrac={0.5} />}
      {sig.flavor === 'essence' && <Wash color="#1c0308" peak={0.36} at={at + 120} dur={hold * 0.8} radial holdFrac={0.5} />}
      {sig.flavor === 'frost' && (
        // Rime: the card frosts over from its edges in, and thaws.
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 1, 1, 0] }}
          transition={{ duration: sec(hold), delay: sec(at), times: [0, 0.1, 0.65, 1] }}
          style={{
            position: 'absolute', inset: 0,
            boxShadow: `inset 0 0 ${w * 0.22}px ${w * 0.05}px rgba(220, 250, 255, 0.95)`,
            background: 'radial-gradient(ellipse at center, rgba(200, 245, 255, 0.05), rgba(200, 245, 255, 0.4))',
          }}
        />
      )}
      {sig.flavor === 'vortex' && <VortexPrint sig={sig} w={w} at={at} hold={hold} seed={seed} />}
    </Fixed>
  );
}

/** Vortex Web's indigo, the deep its web is strung on. */
const VORTEX_DEEP = '#16113f';

/** What Vortex Web prints on its catch: the card goes the deep indigo of the
 *  item's art while the web is wound round it. Under calm motion, when the
 *  stage throws no web, the web itself is printed there — a spiral of arms
 *  and threads that turns as it tightens — so the card still tells it. */
function VortexPrint({ sig, w, at, hold, seed }: { sig: Bomb; w: number; at: number; hold: number; seed: number }) {
  const calm = useFxCalm();
  const pop = at - VORTEX_PULL + VORTEX_SUCK;
  const tight = VORTEX_PULL - VORTEX_SUCK;
  return (
    <>
      <Wash color={VORTEX_DEEP} peak={0.55} at={pop} dur={tight + hold * 0.6} radial holdFrac={0.6} />
      {calm && (
        <motion.svg
          viewBox="-50 -50 100 100" width={w * 1.3} height={w * 1.3}
          initial={{ opacity: 0, rotate: 0, scale: 1.1 }}
          animate={{ opacity: [0, 1, 1, 0], rotate: [0, 70, 80], scale: [1.1, 0.8, 0.8] }}
          transition={{ duration: sec(tight + hold * 0.6), delay: sec(pop), times: [0, 0.1, 0.6, 1] }}
          style={{ position: 'absolute', left: '50%', top: '50%', marginLeft: -w * 0.65, marginTop: -w * 0.65, overflow: 'visible' }}
        >
          <path d={spiralWebPath(seed)} fill="none" stroke={sig.color} strokeWidth={1.6} strokeLinecap="round" />
        </motion.svg>
      )}
    </>
  );
}

/** A spiral web in a 100-unit box round 0,0: nine arms curving out of the
 *  middle, trailing, and the threads strung between them. */
function spiralWebPath(seed: number): string {
  const rng = seeded(seed);
  const N = 9;
  const arms = Array.from({ length: N }, (_, i) => (i / N) * Math.PI * 2 + (rng() - 0.5) * 0.25);
  const pt = (i: number, u: number) => {
    const a = arms[i] - 2 * Math.pow(u, 0.85);
    return [Math.cos(a) * 46 * u, Math.sin(a) * 46 * u];
  };
  const f = (v: number) => v.toFixed(1);
  let d = '';
  for (let i = 0; i < N; i++) {
    for (let k = 0; k <= 12; k++) {
      const [x, y] = pt(i, 0.04 + (k / 12) * 0.96);
      d += `${k ? 'L' : 'M'} ${f(x)} ${f(y)} `;
    }
  }
  for (const u of [0.2, 0.36, 0.53, 0.71, 0.9]) {
    for (let i = 0; i < N; i++) {
      const [x0, y0] = pt(i, u);
      const [x1, y1] = pt((i + 1) % N, u);
      d += `M ${f(x0)} ${f(y0)} Q ${f((x0 + x1) * 0.4)} ${f((y0 + y1) * 0.4)} ${f(x1)} ${f(y1)} `;
    }
  }
  return d;
}

/** Vortex Web wound tight round its catch: the card is wrung into the table
 *  with the winding, from the pop until the web snaps. */
function VortexSnare({ iid, at }: { iid: string; at: number }) {
  const bus = useContext(FxImpulseContext);
  useEffect(() => {
    if (!bus) return;
    const t = setTimeout(() => bus.emit(iid, { kind: 'pull', strength: 1, duration: (VORTEX_PULL - VORTEX_SUCK) / 1000 }), at - VORTEX_PULL + VORTEX_SUCK);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bus]);
  return null;
}

/** Spirit Burn's gold: the heart of its fire, and the eye's iris. */
const BURN_GOLD = '#ffd35c';

/** Spirit Burn: a heavy spirit hit sets the card alight — the item's eye
 *  opens in hot-pink fire over it and burns away, a burst of pink fire with
 *  a gold heart goes up, and the card goes on burning a moment. */
export function SpiritBurnBlast({ rect, at, hold, seed, z = 80 }: { rect: Rect; at: number; hold: number; seed: number; z?: number }) {
  const ink = TAG_INFO.spirit_burn.ink;
  useStage((s) => s.at(at, (stage) => {
    const c = center(rect);
    stage.add(fireball({ at: c, r: rect.width * 0.42, color: ink, hot: BURN_GOLD, seed, scorch: false, density: stage.density }));
    stage.add(firePool({ at: c, w: rect.width, h: rect.height, color: ink, hot: BURN_GOLD, seed: seed + 5, dur: 520, count: 7, delay: 120, density: stage.density }));
  }));
  return (
    <>
      <Fixed rect={rect} clip z={z}>
        <Wash color={ink} peak={0.58} at={at} dur={hold * 0.75} radial holdFrac={0.35} />
        <Wash color="#2a0a1c" peak={0.3} at={at + 120} dur={hold * 0.7} radial holdFrac={0.5} />
      </Fixed>
      {/* Over the card's head, where the numbers and stickers leave it seen. */}
      <Fixed rect={rect} z={90}>
        <BurnEye width={rect.width * 0.84} at={at - 40} />
      </Fixed>
    </>
  );
}

/** The eye of Spirit Burn's icon: an almond of white with a dark iris and a
 *  gold heart, flames licking up off its lid. It opens over the card, stares
 *  an instant, and burns away. */
function BurnEye({ width, at }: { width: number; at: number }) {
  const calm = useFxCalm();
  const ink = TAG_INFO.spirit_burn.ink;
  const lick = (x: number, h: number, lean: number) =>
    `M ${x - 7} 22 C ${x - 7} ${22 - h * 0.45} ${x + lean - 2} ${22 - h * 0.7} ${x + lean} ${22 - h} C ${x + lean + 1} ${22 - h * 0.6} ${x + 7} ${22 - h * 0.4} ${x + 7} 22 Z`;
  const flames = [[22, 16, -5], [36, 26, -3], [50, 32, 1], [64, 25, 4], [78, 15, 6]] as const;
  return (
    <motion.svg
      viewBox="0 -14 100 76" width={width} height={width * 0.76}
      initial={{ opacity: 0 }}
      animate={calm ? { opacity: [0, 1, 1, 0] } : { opacity: [0, 1, 1, 0], scaleY: [0.08, 1.06, 1, 0.92], scale: [0.7, 1.1, 1, 1.12] }}
      transition={{ duration: sec(460), delay: sec(at), times: [0, 0.22, 0.62, 1], ease: 'easeOut' }}
      style={{
        position: 'absolute', left: '50%', top: '2%', marginLeft: -width / 2, marginTop: -width * 0.38, overflow: 'visible',
      }}
    >
      {/* A halo of its pink round it (a filter would cost a phone every frame). */}
      <ellipse cx={50} cy={32} rx={58} ry={40} fill={ink} opacity={0.22} />
      {flames.map(([x, h, lean], i) => <path key={i} d={lick(x, h, lean)} fill={ink} />)}
      {flames.map(([x, h, lean], i) => <path key={`in${i}`} d={lick(x, h * 0.55, lean * 0.6)} fill="#ffa6d2" transform={`translate(${x * 0.3} 6.6) scale(0.7)`} />)}
      <path d="M 4 34 Q 50 -4 96 34 Q 50 72 4 34 Z" fill="#fff3f7" stroke="#3a0a26" strokeWidth={3.5} strokeLinejoin="round" />
      <circle cx={50} cy={34} r={16} fill="#2b0a1f" />
      <circle cx={53} cy={36} r={8} fill={BURN_GOLD} />
      <circle cx={45} cy={28} r={3.2} fill="#ffffff" opacity={0.85} />
    </motion.svg>
  );
}

// ---------------------------------------------------------------------------
// Bleed.
// ---------------------------------------------------------------------------

const WOUND = '#5a0a0c';

/** Wounds torn across a card — `cuts` of them, raked from its upper right to
 *  its lower left — and blood sprayed out of them in time with a heartbeat:
 *  a hard beat at `at`, a softer one after. */
export function BleedGash({ rect, at, hold, seed, cuts = 3, power = 1, z = 82 }: {
  rect: Rect; at: number; hold: number; seed: number; cuts?: number; power?: number; z?: number;
}) {
  const calm = useFxCalm();
  const rng = seeded(seed);
  const w = rect.width;
  const h = rect.height;
  const wounds = Array.from({ length: cuts }, (_, i) => {
    const off = (i - (cuts - 1) / 2) * w * 0.17;
    const x0 = w * (0.7 + rng() * 0.1) + off, y0 = h * (0.26 + rng() * 0.06) + off * 0.4;
    const x1 = w * (0.3 - rng() * 0.08) + off, y1 = h * (0.64 + rng() * 0.08) + off * 0.4;
    return { x0, y0, x1, y1, d: `M ${x0.toFixed(1)} ${y0.toFixed(1)} Q ${((x0 + x1) / 2 + w * 0.04).toFixed(1)} ${((y0 + y1) / 2 + h * 0.02).toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}` };
  });
  useStage((s) => {
    for (const beat of [0, 270]) {
      s.at(at + beat, (stage) => {
        wounds.forEach((wd, i) => {
          const mid = { x: rect.left + (wd.x0 + wd.x1) / 2, y: rect.top + (wd.y0 + wd.y1) / 2 };
          stage.add(bloodSpray({
            at: mid, seed: seed + i * 7 + beat, count: beat ? 4 : 7, power: power * (beat ? 0.7 : 1),
            dir: -Math.PI / 2 + (i - (cuts - 1) / 2) * 0.8, spread: 2.2, density: stage.density,
          }));
        });
        if (!beat) stage.shake(0.2);
      });
    }
  });
  const swipe = (i: number) => ({ duration: sec(hold * 0.9), delay: sec(at - 60 + i * 45), times: [0, 0.08, 0.7, 1] });
  return (
    <>
      <Fixed rect={rect} clip z={z - 2}>
        {/* The heartbeat: two pulses of red over the print, then the stain it leaves. */}
        <Wash color={poster.red} peak={0.55} at={at} dur={240} radial />
        <Wash color={poster.red} peak={0.4} at={at + 270} dur={280} radial />
      </Fixed>
      <Fixed rect={rect} z={z}>
        <svg width={w} height={h} style={{ position: 'absolute', inset: 0, overflow: 'visible', filter: calm ? undefined : 'drop-shadow(0 2px 1px rgba(0, 0, 0, 0.45))' }}>
          {wounds.map((wd, i) => (
            <g key={i}>
              <motion.path d={wd.d} stroke={WOUND} strokeWidth={Math.max(5, w * 0.055)} strokeLinecap="round" fill="none"
                initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: [0, 1, 1, 1], opacity: [0, 1, 1, 0] }} transition={swipe(i)} />
              <motion.path d={wd.d} stroke={poster.red} strokeWidth={Math.max(2, w * 0.022)} strokeLinecap="round" fill="none"
                initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: [0, 1, 1, 1], opacity: [0, 1, 0.9, 0] }} transition={swipe(i)} />
              <motion.path d={wd.d} stroke="#ffb4a8" strokeWidth={0.9} strokeLinecap="round" fill="none" transform="translate(-1 -1.5)"
                initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: [0, 1, 1, 1], opacity: [0, 0.8, 0.5, 0] }} transition={swipe(i)} />
            </g>
          ))}
        </svg>
      </Fixed>
    </>
  );
}

// ---------------------------------------------------------------------------
// Djinn's Mark.
// ---------------------------------------------------------------------------

const DJINN_HOT = '#ffd27a';
const DJINN_FIRE = '#ff9a3c';

/** Djinn's Mark gathering over `dur` ms before it goes off: a ring of runes
 *  opens under the card and a smaller one hangs over it turning the other
 *  way, and a flame of the mark for each stack circles high and spirals in. */
export function DjinnSigil({ rect, stacks, at, dur, seed }: { rect: Rect; stacks: number; at: number; dur: number; seed: number }) {
  const amber = TAG_INFO.djinns_mark.ink;
  useStage((s) => s.at(at, (stage) => {
    const c = center(rect);
    stage.add(sigil({ at: c, r: rect.width * 0.62, color: amber, alt: DJINN_HOT, spin: 1.8, seed, life: dur + 520 }));
    stage.add(sigil({ at: c, r: rect.width * 0.36, z: 70, color: DJINN_FIRE, alt: DJINN_HOT, spin: -3, seed: seed + 1, life: dur + 140 }));
    stage.add(djinnWisps({ at: c, r: rect.width * 0.7, count: clamp(stacks, 1, 4), color: DJINN_FIRE, hot: DJINN_HOT, seed, dur }));
  }));
  return null;
}

/** The marks going off: a column of amber fire out of the card, a fireball
 *  round its foot, and the shockwave. */
export function DjinnBlast({ rect, stacks, at, hold, seed, z = 80 }: { rect: Rect; stacks: number; at: number; hold: number; seed: number; z?: number }) {
  const amber = TAG_INFO.djinns_mark.ink;
  const big = clamp(stacks, 1, 4) >= 3;
  useStage((s) => s.at(at, (stage) => {
    const c = center(rect);
    const r = rect.width / 2;
    stage.add(fireball({ at: c, r: r * (big ? 1 : 0.8), color: DJINN_FIRE, hot: DJINN_HOT, seed, debris: [poster.frame, amber, poster.paperBand], density: stage.density }));
    stage.add(pillar({ at: c, r: r * 0.55, h: r * (big ? 4.2 : 3.2), color: amber, alt: DJINN_HOT, life: 700 }));
    stage.add(ring({ at: c, r0: r * 0.5, r1: r * 1.4, color: DJINN_HOT, width: 3, life: 620, z: 10, rise: 260, delay: 60 }));
    stage.hold(60);
  }));
  return (
    <Fixed rect={rect} clip z={z}>
      <Wash color={amber} peak={0.7} at={at} dur={hold * 0.8} radial holdFrac={0.4} />
      <Wash color={FX_INK.cream} peak={0.6} at={at} dur={220} radial />
    </Fixed>
  );
}

/** A mark added: its ring of runes flares under the card, and goes out. */
export function DjinnMarkFlare({ rect, at, seed }: { rect: Rect; at: number; seed: number }) {
  useStage((s) => s.at(at - 80, (stage) => {
    const c = center(rect);
    stage.add(sigil({ at: c, r: rect.width * 0.55, color: TAG_INFO.djinns_mark.ink, alt: DJINN_HOT, spin: 2.4, seed, life: 760 }));
    stage.add(embers({ at: c, seed: seed + 1, count: 6, color: DJINN_FIRE, alt: DJINN_HOT, radius: [rect.width * 0.3, rect.width * 0.5], lift: [140, 260], swirl: 3, density: stage.density }));
  }));
  return null;
}
