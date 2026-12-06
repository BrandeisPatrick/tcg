/**
 * The signature moves' own effects (signatures.ts says which moves those
 * are), and the tagged effects that earned a look of their own: Bleed,
 * Djinn's Mark, Spirit Burn.
 *
 *   SignatureCast   what a signature cast sends out: a bomb lobbed high over
 *                   the table at each target (Lady Geist's essence, Kelvin's
 *                   frost grenade, Vortex Web's vacuum grenade, a flask of
 *                   Alchemical Fire), or a black hole opened over the enemy
 *                   line that lifts their cards toward it (Singularity), or
 *                   Shiv's serrated knife thrown spinning at its target
 *   BombBlast       the bomb going off on the card it lands on — a crown of
 *                   blood, a snowflake of frost, a vacuum that pops into a
 *                   web, a flask of fire that leaves the card burning
 *   KnifeHit        the knife standing in the card, in the cut it opened
 *   BleedGash       open wounds on a card, beating out blood with a
 *                   heartbeat that wells from them and runs down the print
 *   DjinnSigil      Djinn's Mark gathering: the stacks' eyes over the card
 *                   come together into one great eye that opens
 *   DjinnBlast      …and goes off: the djinn let out in a column of sand
 *                   and fire
 *   SpiritBurnBlast Spirit Burn: its eye opens in pink fire, and the card burns
 *
 * As everywhere in the FX layer, the card carries the print (washes, wounds,
 * rime) and the stage throws everything that leaves it.
 */
import { useContext, useEffect } from 'react';
import { motion } from 'framer-motion';
import type { CastFx } from '@/engine/types';
import { DJINN_CAP } from '@/engine/constants';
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
import { seatCamera } from './stage/sim';
import {
  BLOOD, MARKS_HANG, bleedSpill, bloodSpray, bolt, djinnGather, djinnMarkAdd, djinnRelease, embers, essenceBurst, essenceDraw, fireball, firePool,
  flames, flaskBurst, frostBurst, knifeStrike, lob, ring, singularity, thrownDown, vortexPop,
} from './stage/emitters';
import { StatusMark } from '../../card/statusMarks';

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
  if (sig.kind === 'knife') {
    return <>{landings.map((l) => <KnifeThrow key={l.iid} from={casterRect ? center(casterRect) : offscreen(l.rect, cast.by)} rect={l.rect} land={l.at} />)}</>;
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
      <Wash color={sig.color} peak={0.4} at={at} dur={hold * 0.7} radial holdFrac={0.3} />
      <Wash color={HOLE_NIGHT} peak={0.3} at={at + 140} dur={hold * 0.7} radial holdFrac={0.4} />
    </Fixed>
  );
}

// ---------------------------------------------------------------------------
// Bombs going off.
// ---------------------------------------------------------------------------

/** Lady Geist's essence: the smoke its blood goes up in, and her own pale. */
const ESSENCE_DARK = 'rgba(30, 3, 10, 0.82)';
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
          stage.add(essenceBurst({ at: c, r, seed, color: sig.color, hot: sig.hot, dark: ESSENCE_DARK, pale: ESSENCE_PALE, density: stage.density * share }));
          stage.shake(0.7);
          stage.hold(80);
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
      {/* The blink of the blast — but Essence Bomb's card is drenched instead,
          and a white blink would wash its blood out. */}
      {sig.flavor !== 'essence' && <Wash color={FX_INK.cream} peak={0.5} at={at} dur={200} radial />}
      {sig.flavor === 'fire' && <Wash color="#22102c" peak={0.34} at={at + 120} dur={hold * 0.85} radial holdFrac={0.5} />}
      {sig.flavor === 'essence' && <Wash color="#1c0308" peak={0.36} at={at + 120} dur={hold * 0.8} radial holdFrac={0.5} />}
      {sig.flavor === 'essence' && <EssenceDrench width={w} height={rect.height} at={at} hold={hold} seed={seed} />}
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

/** The card drenched by Essence Bomb: a wet splash of her blood slapped
 *  across the print the instant it bursts — a heavy blot torn into points,
 *  flecks flung past them, a gloss of light on it — which then runs down the
 *  card in drips and dries away. A print on the card, so calm motion has it
 *  too (it only skips the slap). */
function EssenceDrench({ width: w, height: h, at, hold, seed }: { width: number; height: number; at: number; hold: number; seed: number }) {
  const calm = useFxCalm();
  const rng = seeded(seed + 77);
  const cx = w * 0.5;
  const cy = h * 0.42;
  const R = w * 0.3;
  const N = 13;
  let d = '';
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + (rng() - 0.5) * 0.3;
    const b = a + (Math.PI * 2) / N / 2;
    const tip = R * (1.35 + rng() * 0.45);
    const neck = R * (0.82 + rng() * 0.15);
    const tw = 0.07 + rng() * 0.05;
    const pt = (ang: number, rr: number) => `${(cx + Math.cos(ang) * rr).toFixed(1)} ${(cy + Math.sin(ang) * rr * 1.1).toFixed(1)}`;
    d += `${i ? 'L' : 'M'} ${pt(a - tw, neck)} L ${pt(a, tip)} L ${pt(a + tw, neck)} Q ${pt(b, R * 1.12)} ${pt(a + (Math.PI * 2) / N - tw, neck)} `;
  }
  d += 'Z';
  const flecks = Array.from({ length: 9 }, () => {
    const a = rng() * Math.PI * 2;
    const rr = R * (1.6 + rng() * 0.7);
    return { x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr * 1.1, r: w * (0.012 + rng() * 0.022) };
  });
  const runs = Array.from({ length: 5 }, (_, i) => ({
    x: cx + (i - 2) * R * 0.42 + (rng() - 0.5) * R * 0.2,
    w: w * (0.035 + rng() * 0.03),
    len: h * (0.22 + rng() * 0.3),
    delay: 120 + rng() * 260,
  }));
  const blood = '#7e0a17';
  const fade = { duration: sec(hold), delay: sec(at), times: [0, 0.04, 0.72, 1] };
  return (
    <motion.svg
      width={w} height={h} viewBox={`0 0 ${w} ${h}`}
      style={{ position: 'absolute', inset: 0, overflow: 'visible', transformOrigin: `${cx}px ${cy}px` }}
      initial={{ opacity: 0 }}
      animate={calm ? { opacity: [0, 0.92, 0.85, 0] } : { opacity: [0, 0.95, 0.85, 0], scale: [0.3, 1.06, 1, 1] }}
      transition={fade}
    >
      {/* Running: drips crawling down from the blot. */}
      {runs.map((r, i) => (
        <motion.rect key={i} x={r.x - r.w / 2} y={cy} width={r.w} height={r.len + R * 0.6} rx={r.w / 2} fill={blood}
          style={{ transformOrigin: `${r.x}px ${cy}px`, transformBox: 'view-box' }}
          initial={{ scaleY: 0.3 }} animate={{ scaleY: 1 }}
          transition={{ duration: sec(900), delay: sec(at + r.delay), ease: 'easeOut' }} />
      ))}
      <path d={d} fill={blood} />
      <path d={d} fill="#b3172a" transform={`translate(${(cx * 0.18).toFixed(1)} ${(cy * 0.18).toFixed(1)}) scale(0.82)`} opacity={0.55} />
      {flecks.map((f, i) => <circle key={i} cx={f.x} cy={f.y} r={f.r} fill={blood} />)}
      {/* Wet: the light lying on it. */}
      <ellipse cx={cx - R * 0.35} cy={cy - R * 0.45} rx={R * 0.32} ry={R * 0.12} fill="#ffffff" opacity={0.45} transform={`rotate(-28 ${cx - R * 0.35} ${cy - R * 0.45})`} />
    </motion.svg>
  );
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

/** A cut on a card, in the card's own px: its middle, the way it runs (from
 *  its lower end to its upper, radians), its half-length and how far its lips
 *  part. */
export interface Wound { x: number; y: number; angle: number; len: number; gape: number }

/** The wounds on a card `w` × `h`: `n` cuts across the art, raked the same
 *  way near enough, one under the next. A single cut is always the same one —
 *  high on the art, left of the sticker, rising to the right — so the cut a thrown
 *  knife opens (KnifeHit) is the one its Bleed then runs from. */
export function woundsOn(w: number, h: number, n: number, seed: number): Wound[] {
  if (n <= 1) return [{ x: w * 0.38, y: h * 0.25, angle: -0.6, len: w * 0.25, gape: w * 0.03 }];
  const rng = seeded(seed);
  return Array.from({ length: n }, (_, i) => {
    const off = i - (n - 1) / 2;
    return {
      x: w * (0.5 + off * 0.12 + (rng() - 0.5) * 0.06), y: h * (0.34 + off * 0.13 + (rng() - 0.5) * 0.04),
      angle: -0.55 + (rng() - 0.5) * 0.4, len: w * (0.22 + rng() * 0.07), gape: w * (0.024 + rng() * 0.01),
    };
  });
}

const RIM = '#3a0205';
const GLOSS = '#ffdcd4';

/** A cut's outline, along its own x (−len…len) with its lips `g` apart at the
 *  widest: pointed at both ends, the lower lip sagging a little lower than
 *  the upper rises, both a little ragged — the knife was serrated. */
function lipsPath(len: number, g: number, seed: number): { lens: string; upper: string } {
  const rng = seeded(seed);
  const N = 11;
  const up: string[] = [];
  const down: string[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const x = (t * 2 - 1) * len;
    const p = Math.pow(Math.sin(Math.PI * t), 0.7);
    const rag = i && i < N ? (rng() - 0.5) * 0.4 * g : 0;
    up.push(`${x.toFixed(1)} ${(-g * p + rag).toFixed(1)}`);
    down.push(`${x.toFixed(1)} ${(g * 1.2 * p + rag * 0.6).toFixed(1)}`);
  }
  return {
    lens: `M ${up.join(' L ')} L ${down.reverse().join(' L ')} Z`,
    upper: `M ${up.slice(2, -2).join(' L ')}`,
  };
}

/** A run of blood down the print from (x0, y0) to y1: a body of it that
 *  wanders a little and thins as it goes, ending in the heavier bead that
 *  leads it. Its outline, and the line the lamp catches down its left. */
function runPath(x0: number, y0: number, y1: number, wide: number, seed: number): { body: string; gloss: string; end: number } {
  const rng = seeded(seed);
  const phase = rng() * Math.PI * 2;
  const L = y1 - y0;
  const N = Math.max(4, Math.round(L / 7));
  const left: string[] = [];
  const right: string[] = [];
  const gloss: string[] = [];
  let end = x0;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const y = y0 + L * t;
    const x = x0 + Math.sin(phase + t * 5) * wide * 0.35 + t * (rng() - 0.5) * wide * 0.4;
    const half = (wide / 2) * (1.3 - 0.5 * t) * (0.88 + rng() * 0.24);
    left.push(`${(x - half).toFixed(1)} ${y.toFixed(1)}`);
    right.push(`${(x + half).toFixed(1)} ${y.toFixed(1)}`);
    gloss.push(`${(x - half * 0.45).toFixed(1)} ${y.toFixed(1)}`);
    end = x;
  }
  const b = wide * 0.85;
  return {
    body: `M ${left.join(' L ')} A ${b.toFixed(1)} ${(b * 1.15).toFixed(1)} 0 1 0 ${right[right.length - 1]} L ${right.reverse().join(' L ')} Z`,
    gloss: `M ${gloss.slice(1, -1).join(' L ')}`,
    end,
  };
}

/** Bleed's wounds: `cuts` of them across a card, open, dark inside and wet at
 *  their lips, beating out blood with a heartbeat — a hard beat at `at`, a
 *  softer one after — that is thrown up out of them, wells at their lower
 *  lips and runs down the print from them; what reaches the card's edge
 *  drips onto the paper. A `fresh` cut (a Bleed being put on) opens first;
 *  a tick's wounds are open already: damage over time is a wound that has
 *  not closed. */
export function BleedGash({ rect, at, hold, seed, cuts = 3, power = 1, fresh = false, z = 82 }: {
  rect: Rect; at: number; hold: number; seed: number; cuts?: number; power?: number; fresh?: boolean; z?: number;
}) {
  const calm = useFxCalm();
  const w = rect.width;
  const h = rect.height;
  const wounds = woundsOn(w, h, cuts, seed);
  const rng = seeded(seed + 5);
  const id = `bleed-${seed}`;
  // Where blood runs from each: a point low on its lower lip, straight down
  // the print from there; the runs off the lowest two go all the way to the
  // card's edge and drip off it.
  const runStart = at + (fresh ? 200 : 30);
  const runDur = 760;
  const runs = wounds.map((wd, i) => {
    const along = -0.3 * wd.len + (rng() - 0.5) * wd.len * 0.25;
    const ca = Math.cos(wd.angle), sa = Math.sin(wd.angle);
    const lip = wd.gape * 1.3 * Math.pow(Math.max(0, 1 - (along / wd.len) ** 2), 0.7);
    const x0 = wd.x + ca * along - sa * lip;
    const y0 = wd.y + sa * along + ca * lip;
    const edge = i >= wounds.length - 2;
    const y1 = edge ? h - 2 : y0 + (h - y0) * (0.3 + rng() * 0.3);
    const wide = w * (0.036 + rng() * 0.012);
    return { x0, y0, y1, wide, edge, lag: i * 70, ...runPath(x0, y0, y1, wide, seed + i * 17) };
  });
  const beats = [0, 270];
  useStage((s) => {
    for (const beat of beats) {
      s.at(at + beat, (stage) => {
        wounds.forEach((wd, i) => {
          // Thrown up out of the cut, the way its upper lip faces.
          const out = wd.angle - Math.PI / 2;
          stage.add(bloodSpray({
            at: { x: rect.left + wd.x, y: rect.top + wd.y }, seed: seed + i * 7 + beat, count: beat ? 2 : 4, power: power * (beat ? 0.7 : 0.9),
            dir: -Math.PI / 2 + (out + Math.PI / 2) * 0.6, spread: 1, density: stage.density,
          }));
        });
        if (!beat) stage.shake(0.2);
      });
    }
    const edges = runs.filter((r) => r.edge);
    if (edges.length) {
      s.at(runStart + runDur, (stage) => stage.add(bleedSpill({
        at: { x: rect.left + w / 2, y: rect.top + h - 2 }, width: w * 0.6, seed, count: edges.length * 3,
        xs: edges.map((r) => rect.left + r.end), gap: 170, density: stage.density,
      })));
    }
  });
  const show = { duration: sec(hold + (fresh ? 0 : 80)), delay: sec(at - (fresh ? 0 : 80)), times: [0, 0.04, 0.82, 1] };
  // The lips part: a fresh cut opens past its gape and settles; an open one
  // swells with each beat.
  const gape = fresh
    ? { scaleY: [0.05, 1.2, 1, 1.08, 1], transition: { duration: sec(420), delay: sec(at), times: [0, 0.25, 0.45, 0.7, 1] } }
    : { scaleY: [0.9, 1.15, 0.95, 1.08, 0.97], transition: { duration: sec(520), delay: sec(at), times: [0, 0.12, 0.45, 0.62, 1] } };
  const flow = { ease: [0.4, 0, 0.7, 1] as const };
  return (
    <>
      <Fixed rect={rect} clip z={z - 2}>
        {/* The heartbeat: two pulses of red over the print. */}
        <Wash color={poster.red} peak={fresh ? 0.28 : 0.4} at={at} dur={240} radial />
        <Wash color={poster.red} peak={fresh ? 0.2 : 0.28} at={at + 270} dur={280} radial />
      </Fixed>
      <Fixed rect={rect} clip z={z}>
        <motion.svg width={w} height={h} style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
          initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 1, 0] }} transition={show}>
          <defs>
            <linearGradient id={`${id}-lip`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#6a080d" />
              <stop offset="38%" stopColor="#d02a2e" />
              <stop offset="62%" stopColor="#d02a2e" />
              <stop offset="100%" stopColor="#5c060b" />
            </linearGradient>
            <radialGradient id={`${id}-bruise`}>
              <stop offset="0%" stopColor={RIM} stopOpacity={0.5} />
              <stop offset="100%" stopColor={RIM} stopOpacity={0} />
            </radialGradient>
            <linearGradient id={`${id}-run`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#c3222a" />
              <stop offset="45%" stopColor={BLOOD} />
              <stop offset="100%" stopColor="#5e050a" />
            </linearGradient>
            {runs.map((r, i) => (
              // What has run so far: the run is uncovered from its wound down.
              <clipPath key={i} id={`${id}-c${i}`}>
                <motion.rect x={r.x0 - r.wide * 4} y={r.y0 - r.wide} width={r.wide * 8}
                  initial={{ height: 0 }} animate={{ height: r.y1 - r.y0 + r.wide * 3 }}
                  transition={{ duration: sec(runDur), delay: sec(runStart + r.lag), ...flow }} />
              </clipPath>
            ))}
          </defs>
          {/* What runs down the print, under the wounds it runs from. */}
          {runs.map((r, i) => (
            <g key={`r${i}`}>
              <g clipPath={`url(#${id}-c${i})`}>
                <path d={r.body} fill={`url(#${id}-run)`} stroke={RIM} strokeWidth={0.8} strokeLinejoin="round" />
                <path d={r.gloss} stroke={GLOSS} strokeWidth={Math.max(0.7, r.wide * 0.16)} strokeLinecap="round" fill="none" opacity={0.55} />
              </g>
              {/* The bead leading it, heavier than the run behind. */}
              <motion.ellipse rx={r.wide * 0.62} ry={r.wide * 0.78} fill={BLOOD} stroke={RIM} strokeWidth={0.8}
                initial={{ cx: r.x0, cy: r.y0, opacity: 0 }}
                animate={{ cx: [r.x0, r.end], cy: [r.y0, r.y1], opacity: r.edge ? [0, 1, 1, 0] : [0, 1, 1, 0] }}
                transition={{ duration: sec(runDur), delay: sec(runStart + r.lag), ...flow, opacity: { duration: sec(runDur), delay: sec(runStart + r.lag), times: [0, 0.08, 0.92, 1] } }} />
            </g>
          ))}
          {wounds.map((wd, i) => {
            const g = wd.gape;
            const lips = lipsPath(wd.len, g * 1.7, seed + i * 13);
            const opening = lipsPath(wd.len * 0.9, g * 0.75, seed + i * 13);
            return (
              <g key={i} transform={`translate(${wd.x.toFixed(1)} ${wd.y.toFixed(1)}) rotate(${((wd.angle * 180) / Math.PI).toFixed(1)})`}>
                {/* Bruised round it. */}
                <ellipse rx={wd.len * 1.2} ry={g * 4.2} fill={`url(#${id}-bruise)`} />
                <motion.g initial={{ scaleY: fresh ? 0.05 : 0.9 }} animate={calm ? { scaleY: 1 } : gape}>
                  {/* The lips, swollen and wet, and the dark between them. */}
                  <path d={lips.lens} fill={`url(#${id}-lip)`} />
                  <path d={opening.lens} fill="#120103" stroke="#7a0910" strokeWidth={0.8} />
                  {/* Blood welling at the lower lip, swelling with each beat. */}
                  <motion.ellipse cx={-wd.len * 0.15} cy={g * 1.1} rx={wd.len * 0.42} ry={g * 0.6} fill={BLOOD}
                    initial={{ scale: 0.3 }} animate={{ scale: [0.3, 1, 0.85, 1.05, 0.95] }}
                    transition={{ duration: sec(620), delay: sec(at + (fresh ? 120 : 0)), times: [0, 0.2, 0.45, 0.62, 1] }} />
                  {/* Wet: the lamp along the upper lip, and on the blood welling. */}
                  <path d={lips.upper} stroke={GLOSS} strokeWidth={Math.max(0.8, g * 0.22)} strokeLinecap="round" strokeLinejoin="round" fill="none" opacity={0.75}
                    transform={`translate(0 ${(-g * 0.25).toFixed(1)}) scale(0.92 0.7)`} />
                  <ellipse cx={-wd.len * 0.3} cy={g * 0.95} rx={wd.len * 0.12} ry={Math.max(0.6, g * 0.16)} fill={GLOSS} opacity={0.6} />
                </motion.g>
              </g>
            );
          })}
        </motion.svg>
      </Fixed>
    </>
  );
}

// ---------------------------------------------------------------------------
// Serrated Knives — Shiv.
// ---------------------------------------------------------------------------

/** The knife, as Shiv's skill icon draws it (`public/skill/shiv.webp`): a
 *  clip-point blade with its spine serrated, a guard, a dark grip with a
 *  pommel. Drawn pommel at 0 to tip at 100 along x. */
function KnifeArt() {
  // The spine's teeth, along the back of the blade.
  const teeth = Array.from({ length: 6 }, (_, i) => {
    const x = 48 + i * 4.2;
    return `L ${x.toFixed(1)} -6 L ${(x + 2.1).toFixed(1)} -8.6 L ${(x + 4.2).toFixed(1)} -6`;
  }).join(' ');
  const blade = `M 37 -6 L 48 -6 ${teeth} L 82 -6 L 100 -1.5 Q 88 6 62 6.5 L 37 6 Z`;
  return (
    <svg viewBox="-2 -12 104 24" width="100%" height="100%" style={{ overflow: 'visible' }}>
      <defs>
        <linearGradient id="knife-steel" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f4f7fa" />
          <stop offset="45%" stopColor="#c3ccd4" />
          <stop offset="100%" stopColor="#6d7884" />
        </linearGradient>
      </defs>
      <path d={blade} fill="url(#knife-steel)" stroke="#1a1d22" strokeWidth={0.9} strokeLinejoin="round" />
      {/* The fuller, and the bright bevel of the edge. */}
      <path d="M 41 -1.2 L 80 -1.2" stroke="#7e8994" strokeWidth={1.3} strokeLinecap="round" />
      <path d="M 40 5.3 L 62 5.6 Q 86 5 98.5 -1" stroke="#ffffff" strokeWidth={1} fill="none" opacity={0.85} strokeLinecap="round" />
      {/* Guard, grip, pommel. */}
      <rect x={33} y={-9} width={4.5} height={18} rx={1.2} fill="#8d969f" stroke="#1a1d22" strokeWidth={0.9} />
      <rect x={4} y={-5.2} width={29.5} height={10.4} rx={3} fill="#2b201b" stroke="#120c09" strokeWidth={0.9} />
      {[10, 16, 22, 28].map((x) => <path key={x} d={`M ${x} -4.6 L ${x} 4.6`} stroke="#4c3a30" strokeWidth={1.4} />)}
      <rect x={-1} y={-6} width={5.5} height={12} rx={2.2} fill="#8d969f" stroke="#1a1d22" strokeWidth={0.9} />
    </svg>
  );
}

const KNIFE_FLIGHT = 190;
const KNIFE_STAYS = 640;

/** Where the knife strikes a card: the single cut's middle (woundsOn), and
 *  the way the knife lies in it — tip into the cut at its lower end, grip up
 *  toward its upper. Card px, and degrees. */
function knifeSpot(rect: Rect): { x: number; y: number; deg: number; len: number; grip: number } {
  const [wd] = woundsOn(rect.width, rect.height, 1, 0);
  return { x: wd.x, y: wd.y, deg: (wd.angle * 180) / Math.PI + 180, len: clamp(rect.width * 0.62, 44, 120), grip: wd.angle };
}

/** Shiv's Serrated Knives: the knife thrown flat and fast from him at each
 *  target, spinning, landing at `land` (KnifeHit takes it from there). */
function KnifeThrow({ from, rect, land }: { from: Pt; rect: Rect; land: number }) {
  const calm = useFxCalm();
  if (calm) return null;
  const spot = knifeSpot(rect);
  const L = spot.len;
  // It spins about its middle, and comes to rest with its tip in the cut.
  const mid = { x: spot.x + Math.cos(spot.grip) * L * 0.48, y: spot.y + Math.sin(spot.grip) * L * 0.48 };
  const dx = from.x - (rect.left + mid.x);
  const dy = from.y - (rect.top + mid.y);
  const flight = (lag: number) => ({ duration: sec(KNIFE_FLIGHT), delay: sec(land - KNIFE_FLIGHT + lag), ease: 'linear' as const });
  return (
    <Fixed rect={rect} z={88}>
      {/* The knife, and two ghosts of it a few frames behind: it is fast. */}
      {[0, 22, 44].map((lag, i) => (
        <motion.div key={lag}
          initial={{ x: dx, y: dy, rotate: spot.deg - 1080, opacity: 0, scale: 1 }}
          animate={{ x: [dx, dx * 0.5, 0], y: [dy, dy * 0.5 - 10, 0], rotate: spot.deg, opacity: i ? [0, 0.4 / i, 0] : [0, 1, 1, 0], scale: [1, 1.22, 1.04] }}
          transition={{ ...flight(lag), opacity: { ...flight(lag), times: i ? [0, 0.5, 1] : [0, 0.05, 0.98, 1] } }}
          style={{
            position: 'absolute', left: mid.x - L / 2, top: mid.y - L * 0.12, width: L, height: L * 0.24,
            filter: i ? undefined : 'drop-shadow(5px 12px 3px rgba(0, 0, 0, 0.4))',
          }}
        >
          <KnifeArt />
        </motion.div>
      ))}
    </Fixed>
  );
}

/** The knife landing: it strikes the card point first and stands in the
 *  print, quivering, a shadow under it on the card — then is gone, and the
 *  cut it made is the one the Bleed runs from. The stage throws a few sparks
 *  off the steel and the first blood the way the knife was going. */
export function KnifeHit({ rect, at, seed, dir, z = 88 }: { rect: Rect; at: number; seed: number; dir?: number; z?: number }) {
  const calm = useFxCalm();
  const spot = knifeSpot(rect);
  const L = spot.len;
  useStage((s) => s.at(at, (stage) => {
    stage.add(knifeStrike({ at: { x: rect.left + spot.x, y: rect.top + spot.y }, dir: dir ?? -Math.PI / 2, seed, density: stage.density }));
    stage.hold(45);
  }));
  // Stuck in at a slant, the grip stands up off the card toward the lens:
  // the knife pivots on its tip, which is in the cut, and leans out of the
  // card (turned about its tip, under a perspective, so its grip is nearer
  // and larger); its shadow lies flat on the card, shorter, thrown away from
  // the lamp.
  const lean = (shadow: boolean) => (shadow
    ? { transform: `translate(${L * 0.06}px, ${L * 0.14}px) scaleX(0.72)`, filter: 'brightness(0) blur(2px)', opacity: 0.45 }
    : { transform: `perspective(${L * 2.2}px) rotateY(48deg)`, filter: 'drop-shadow(0 1px 0 rgba(0, 0, 0, 0.5))' });
  return (
    <Fixed rect={rect} z={z}>
      <motion.div
        initial={{ opacity: 0 }}
        animate={calm ? { opacity: [0, 1, 1, 0] } : { opacity: [0, 1, 1, 0], x: [0, 0, 0, L * 0.18], y: [0, 0, 0, -L * 0.22], scale: [1, 1, 1, 1.12] }}
        transition={{ duration: sec(KNIFE_STAYS + 160), delay: sec(at), times: [0, 0.01, KNIFE_STAYS / (KNIFE_STAYS + 160), 1] }}
        style={{ position: 'absolute', left: spot.x, top: spot.y, width: 0, height: 0 }}
      >
        {/* The knife's shadow on the card, and the knife — its tip at the cut. */}
        {[true, false].map((shadow) => (
          <motion.div key={String(shadow)}
            initial={{ rotate: calm ? spot.deg : spot.deg + 9 }}
            animate={{ rotate: calm ? spot.deg : [spot.deg + 9, spot.deg - 6, spot.deg + 4, spot.deg - 2, spot.deg] }}
            transition={{ duration: 0.34, delay: sec(at), ease: 'easeOut' }}
            style={{
              position: 'absolute', left: -L * 0.98, top: -L * 0.12, width: L, height: L * 0.24,
              transformOrigin: '98% 50%',
            }}
          >
            <div style={{ width: '100%', height: '100%', transformOrigin: '98% 50%', ...lean(shadow) }}>
              <KnifeArt />
            </div>
          </motion.div>
        ))}
      </motion.div>
    </Fixed>
  );
}

// ---------------------------------------------------------------------------
// Djinn's Mark.
// ---------------------------------------------------------------------------

const DJINN_HOT = '#ffe2a8';
/** Mirage's dusk — the violet the mark's light falls into. */
const DJINN_DUSK = '#2a1636';

/** Djinn's Mark gathering over `dur` ms before it goes off: the stacks' eyes
 *  hang over the card, fly in together over its middle and become one great
 *  eye that opens and kindles; an art-deco ring opens on the table under it
 *  (djinnGather). */
export function DjinnSigil({ rect, stacks, at, dur, seed }: { rect: Rect; stacks: number; at: number; dur: number; seed: number }) {
  useStage((s) => s.at(at, (stage) => stage.add(djinnGather({
    at: center(rect), w: rect.width, h: rect.height, stacks, color: TAG_INFO.djinns_mark.ink, hot: DJINN_HOT, seed, dur, density: stage.density,
  }))));
  return null;
}

/** The marks going off: the great eye blazes and is carried up, and the
 *  djinn is let out of the card — a twisting column of sand and fire, taller
 *  for more stacks (djinnRelease). The card flares amber and falls into dusk.
 *  Under calm motion the eye itself is printed on the card instead. */
/** How high the djinn's column can climb over a card before its top would
 *  leave the table: height climbs the screen (sim.ts `seatCamera`), so a card
 *  on the far row has little room above it before the page's header. */
function columnRoom(rect: Rect): number | undefined {
  const table = document.querySelector('[data-fx-table], [data-sheet]')?.getBoundingClientRect();
  if (!table) return undefined;
  const cam = seatCamera({ x: table.left + table.width / 2, y: table.top + table.height / 2 });
  const y = rect.top + rect.height / 2;
  // Its middle may reach the table's edge; its flare and dust go a little past.
  const limit = Math.max(0, table.top) + 4;
  if (limit >= y) return 0;
  const k = (cam.cy - limit) / (cam.cy - y);
  return cam.f * (1 - 1 / k);
}

export function DjinnBlast({ rect, stacks, at, hold, seed, z = 80 }: { rect: Rect; stacks: number; at: number; hold: number; seed: number; z?: number }) {
  const calm = useFxCalm();
  const amber = TAG_INFO.djinns_mark.ink;
  useStage((s) => s.at(at, (stage) => {
    stage.add(djinnRelease({ at: center(rect), r: rect.width / 2, stacks, color: amber, hot: DJINN_HOT, seed, maxH: columnRoom(rect), density: stage.density }));
    stage.hold(60);
  }));
  const size = rect.width * 0.62;
  return (
    <Fixed rect={rect} clip z={z}>
      <Wash color={amber} peak={0.55} at={at} dur={hold * 0.55} radial holdFrac={0.3} />
      <Wash color={FX_INK.cream} peak={0.35} at={at} dur={160} radial />
      <Wash color={DJINN_DUSK} peak={0.36} at={at + 160} dur={hold * 0.75} radial holdFrac={0.45} />
      {calm && (
        <motion.div
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: [0, 1, 1, 0], scale: [0.8, 1.06, 1, 1.1] }}
          transition={{ duration: sec(hold * 0.7), delay: sec(at - 80), times: [0, 0.12, 0.6, 1] }}
          style={{ position: 'absolute', left: '50%', top: '42%', width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2 }}
        >
          <StatusMark id="djinns_mark" color={amber} outline={poster.ink} size={size} />
        </motion.div>
      )}
    </Fixed>
  );
}

/** A mark added: the eyes the card wears hang over it and the new one drops
 *  into place at the end of the row (djinnMarkAdd). The mark that makes the
 *  cap goes off in the same breath — the engine sends it just before the
 *  blast, so the gathering's lead starts as it lands — and its eyes are
 *  handed over to the gathering as that takes them up. */
export function DjinnMarkFlare({ rect, at, seed, stacks = 1, hold = 900 }: { rect: Rect; at: number; seed: number; stacks?: number; hold?: number }) {
  const early = 80;
  const handOver = stacks >= DJINN_CAP ? early + TAG_INFO.djinns_mark.lead * MARKS_HANG + 20 : undefined;
  useStage((s) => s.at(at - early, (stage) => stage.add(djinnMarkAdd({
    at: center(rect), w: rect.width, h: rect.height, stacks, color: TAG_INFO.djinns_mark.ink, hot: DJINN_HOT, seed, hold, handOver, density: stage.density,
  }))));
  return null;
}
