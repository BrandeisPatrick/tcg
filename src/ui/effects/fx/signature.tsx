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
 *   BombBlast       the bomb going off on the card it lands on — a fireball,
 *                   a burst of frost, a vacuum that pops into a web
 *   BleedGash       wounds torn across a card, blood sprayed from them in
 *                   time with a heartbeat
 *   DjinnSigil      Djinn's Mark gathering: a ring of runes under the card,
 *                   another hanging over it, a flame per stack circling in
 *   DjinnBlast      …and going off in a column of amber fire
 *   SpiritBurnBlast Spirit Burn's explosion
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
import { FxImpulseContext } from './FxImpulse';
import { useFxCalm } from './FxMotionContext';
import { type Pt, type Rect, angleOf, center, clamp, seeded } from './geometry';
import { Fixed, Numeral, Wash, numeralSize, sec } from './primitives';
import { LOB_FLIGHT, type Signature, VORTEX_PULL } from './signatures';
import { useStage } from './stage/FxStage';
import {
  bloodSpray, bolt, djinnWisps, embers, fireball, flames, frostBurst, lob, orb, pillar, ring, sigil, singularity, vortexPop,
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
          land={l.at - (sig.flavor === 'vortex' ? VORTEX_PULL : 0)} seed={cast.seq + i * 31} />
      ))}
      {casterRect && sig.flavor === 'essence' && <EssenceWindUp rect={casterRect} at={at} sig={sig} seed={cast.seq} cost={cost} />}
    </>
  );
}

/** A thrower nobody can point at throws from their own edge of the screen. */
function offscreen(rect: Rect, by: string): Pt {
  const c = center(rect);
  return { x: c.x, y: by === '0' ? window.innerHeight + 60 : -60 };
}

/** One bomb in the air, landing on `rect` at `land`. */
function Lob({ sig, from, rect, land, seed }: { sig: Bomb; from: Pt; rect: Rect; land: number; seed: number }) {
  useStage((s) => s.at(land - LOB_FLIGHT, (stage) => stage.add(lob({
    from, to: center(rect), color: sig.color, alt: sig.shell ?? sig.hot, dur: LOB_FLIGHT,
    size: sig.head === 'plasma' ? 11 : sig.head === 'crystal' ? 10 : 9, head: sig.head,
    spin: 9 + seeded(seed)() * 8, embers: sig.head === 'plasma' ? 70 : 40,
  }))));
  return null;
}

/** Lady Geist bleeds for her bomb: her blood is drawn up out of her card and
 *  balled into essence over it, before she throws. */
function EssenceWindUp({ rect, at, sig, seed, cost }: { rect: Rect; at: number; sig: Bomb; seed: number; cost: number }) {
  const charge = FX_TIMING.castCharge;
  useStage((s) => s.at(at, (stage) => {
    const c = center(rect);
    stage.add(embers({
      at: c, seed, count: 12, color: poster.red, alt: sig.hot, radius: [rect.width * 0.1, rect.width * 0.45],
      speed: [5, 30], lift: [120, 200], swirl: 4, pull: 2.6, life: [0.3, 0.45], density: stage.density,
    }));
    stage.add(orb({ at: c, r: 10, z: 46, color: sig.color, seed: seed + 3, hoops: 2, spin: 12, life: charge + 40 }));
  }));
  return cost > 0 ? (
    <Fixed rect={rect} z={89}>
      <Numeral text={`−${cost}`} ink={poster.red} at={at + 60} dur={700} size={numeralSize(rect) * 0.7} top="62%" />
    </Fixed>
  ) : null;
}

/** Singularity: a bolt off the caster to a point over the enemy line, where
 *  a black hole opens and hangs, swallowing; the cards it is over are dragged
 *  toward it and the table rumbles; it collapses as the first blow lands. */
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
  const r = clamp(width * 0.21, 18, 40);
  // Low over the cards: height climbs the screen, and much higher would lift
  // it clear of the line it is swallowing.
  const z = clamp(width * 0.3, 30, 60);
  const openAt = at + FX_TIMING.castCharge + 160;
  const pullAt = openAt + 220;
  useStage((s) => {
    if (casterRect) {
      s.at(openAt - 200, (stage) => stage.add(bolt({ from: center(casterRect), to: hole, color: sig.color, alt: sig.hot, dur: 210, size: 8, z1: z, arc: 30, ease: 1.3 })));
    }
    s.at(openAt, (stage) => {
      stage.add(singularity({ at: hole, z, r, color: sig.color, hot: sig.hot, life: first - openAt, seed: cast.seq, density: stage.density }));
      stage.shake(0.4);
    });
    // The table rumbles while it swallows.
    for (let t = pullAt; t < first - 120; t += 160) s.at(t, (stage) => stage.shake(0.16));
    s.at(first - 20, (stage) => { stage.shake(1); stage.hold(90); });
  });
  useEffect(() => {
    if (!bus) return;
    const timers = landings.map((l) => setTimeout(() => bus.emit(l.iid, {
      kind: 'pull', angle: angleOf(center(l.rect), hole), strength: 1, duration: Math.max(0.3, (first - pullAt) / 1000),
    }), pullAt));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bus]);
  return null;
}

// ---------------------------------------------------------------------------
// Bombs going off.
// ---------------------------------------------------------------------------

export function BombBlast({ sig, rect, at, hold, seed, crowd = 1, z = 80 }: {
  sig: Bomb; rect: Rect; at: number; hold: number; seed: number;
  /** How many of these go off together (a flask at every enemy): they share
   *  one blast's worth of fire between them, near enough. */
  crowd?: number; z?: number;
}) {
  const c = center(rect);
  const r = rect.width / 2;
  const share = 1 / Math.sqrt(Math.max(1, crowd));
  useStage((s) => {
    switch (sig.flavor) {
      case 'frost':
        s.at(at, (stage) => stage.add(frostBurst({ at: c, r, seed, color: sig.color, density: stage.density * share })));
        break;
      case 'vortex':
        s.at(at - VORTEX_PULL, (stage) => stage.add(vortexPop({ at: c, r, color: sig.color, seed, pull: VORTEX_PULL, density: stage.density * share })));
        break;
      case 'fire':
        s.at(at, (stage) => {
          stage.add(fireball({ at: c, r, color: sig.color, hot: sig.hot, seed, density: stage.density * share }));
          // The card goes on burning a moment.
          stage.add(flames({ at: c, seed: seed + 9, count: 7, color: sig.color, hot: sig.hot, ring: r * 0.4, speed: [5, 30], lift: [40, 110], size: [r * 0.1, r * 0.15], buoy: 260, delay: 160, stagger: 520, density: stage.density * share }));
        });
        break;
      case 'essence':
        s.at(at, (stage) => {
          stage.add(fireball({ at: c, r, color: sig.color, hot: sig.hot, seed, debris: [poster.frame, sig.color, poster.paperBand], density: stage.density * share }));
          stage.add(embers({ at: c, seed: seed + 9, count: 12, color: sig.color, radius: [r * 0.2, r * 0.8], lift: [160, 360], swirl: 2.4, density: stage.density }));
        });
        break;
    }
    s.at(at, (stage) => stage.hold(50));
  });
  const w = rect.width;
  return (
    <Fixed rect={rect} clip z={z}>
      <Wash color={sig.color} peak={0.45} at={at} dur={hold * 0.8} radial holdFrac={0.35} />
      <Wash color={FX_INK.cream} peak={0.5} at={at} dur={200} radial />
      {sig.flavor === 'fire' && <Wash color="#2a140a" peak={0.34} at={at + 120} dur={hold * 0.85} radial holdFrac={0.5} />}
      {sig.flavor === 'essence' && <Wash color="#1c0f2a" peak={0.3} at={at + 120} dur={hold * 0.8} radial holdFrac={0.5} />}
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
      {sig.flavor === 'vortex' && (
        // The print is wound in toward the middle as the air is pulled out.
        <motion.div
          initial={{ opacity: 0, rotate: 0, scale: 1.5 }}
          animate={{ opacity: [0, 0.85, 0], rotate: [0, 420], scale: [1.5, 0.3] }}
          transition={{ duration: sec(VORTEX_PULL + 60), delay: sec(at - VORTEX_PULL), ease: 'easeIn', times: [0, 0.6, 1] }}
          style={{
            position: 'absolute', left: '50%', top: '50%', width: w * 1.2, height: w * 1.2, marginLeft: -w * 0.6, marginTop: -w * 0.6,
            borderRadius: '50%',
            background: `conic-gradient(from 0deg, transparent, ${sig.color}cc, transparent 30%, ${sig.color}cc 55%, transparent 70%, ${sig.color}cc 90%, transparent)`,
            maskImage: 'radial-gradient(circle, black 30%, transparent 70%)',
            WebkitMaskImage: 'radial-gradient(circle, black 30%, transparent 70%)',
          }}
        />
      )}
    </Fixed>
  );
}

/** Spirit Burn: a heavy spirit hit sets off a second, smaller fireball of
 *  spirit fire on its target. */
export function SpiritBurnBlast({ rect, at, hold, seed, z = 80 }: { rect: Rect; at: number; hold: number; seed: number; z?: number }) {
  const ink = TAG_INFO.spirit_burn.ink;
  useStage((s) => s.at(at, (stage) => stage.add(fireball({
    at: center(rect), r: rect.width * 0.42, color: ink, hot: '#ffb0d8', seed, scorch: false, density: stage.density,
  }))));
  return (
    <Fixed rect={rect} clip z={z}>
      <Wash color={ink} peak={0.58} at={at} dur={hold * 0.75} radial holdFrac={0.35} />
      <Wash color="#2a0f22" peak={0.3} at={at + 120} dur={hold * 0.7} radial holdFrac={0.5} />
    </Fixed>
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
