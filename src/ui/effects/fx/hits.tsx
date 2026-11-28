/**
 * "Card got hit" — one animation family per damage type, and a unique intro
 * for every tagged effect. Each family leaves its mark on the card (a blink of
 * white as the blow lands, light off the impact, craters, a cut, the amount)
 * and throws the rest into the air on the FX stage, where it is light and
 * debris with height that falls back to the table. The tile itself rocks via
 * FxImpulse, and the stage dims the scene, shakes the table and holds a frame.
 *
 *   bullet  gunfire — a tongue of flame, casings, tracers of light; each
 *           round lands in a burst of orange-white and leaves a crater with a
 *           rim that glows hot and cools, chads of the card flung up
 *   spirit  arcane — a ball of plasma in the ink swells out of the print with
 *           comets racing round it, a bubble of force rolls off the card and a
 *           column of light stands in it, embers winding toward the viewer
 *   pure    raw — a slash of light crosses the card; its halves curl up off
 *           the table over the light coming through the cut, glass thrown off
 *           either side; Bleed instead runs red down the print and drips onto
 *           the paper
 *   KO      the print cracks from the impact point, then the card itself
 *           breaks into shards that fly off the table; the K.O. sticker is
 *           slammed down on what is left
 *
 * Tagged hits add their own lead-in before the impact: Djinn's Mark rings
 * the card in runes while its glyphs converge, then goes up in amber fire, an
 * Echo's hoops drop onto the card, Naptime's letters float off before the
 * burst, a Killing Blow is two slashes of light, a Ricochet bounces in, Tesla
 * arcs across. A signature move's own hit (a bomb landing: signature.tsx)
 * goes off in its own blast instead of the damage type's, and Bleed and
 * Spirit Burn have theirs.
 */
import { motion } from 'framer-motion';
import type { HitFx } from '@/engine/types';
import { poster } from '../../poster';
import { fonts } from '../../tokens';
import { FX_INK, FX_TIMING, TAG_INFO, numeralInk, tagLead } from './fxCatalog';
import { useFxCalm } from './FxMotionContext';
import { type Pt, type Rect, angleOf, center, clamp, edgePoint, scatterInRect, seeded } from './geometry';
import { Bolt, EASE_OUT, Fixed, Gunfire, ImpactFlash, LightningArc, Numeral, Sheen, Stamp, Wash, numeralSize, sec } from './primitives';
import { ShatterPieces, TearHalves } from './shatter';
import { useStage } from './stage/FxStage';
import { bleedSpill, chads, gunImpact, koBlast, pureTear, ring, slash, sparks, spiritBurst, stampDust, wall } from './stage/emitters';
import { BleedGash, BombBlast, DjinnBlast, DjinnSigil, SpiritBurnBlast } from './signature';
import { SingularityBlow } from './signature';
import type { Signature } from './signatures';

const stampSize = (rect: Rect) => clamp(Math.round(rect.width * 0.1), 11, 22);

/** Ink that reads on a sticker of `hex` — dark type on a light ink, paper on a dark one. */
export function onInk(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return poster.paper;
  const n = parseInt(m[1], 16);
  const lum = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return lum > 150 ? poster.ink : poster.paper;
}

// ---------------------------------------------------------------------------
// The dispatcher — one hit event → its intro, its type family, its stickers.
// ---------------------------------------------------------------------------

export function HitImpact({ ev, rect, sourceRect, tile, at, hold, ownerInk = FX_INK.gold, index = 0, gunfire = true, signature, crowd = 1 }: {
  ev: HitFx;
  /** The signature move this hit is the landing of (signatures.ts): a bomb
   *  goes off here instead of the damage type's burst. */
  signature?: Signature | null;
  /** How many cards the signature lands on at once. */
  crowd?: number;
  rect: Rect;
  sourceRect?: Rect | null;
  /** The struck card's live tile — a kill cuts it into shards. */
  tile?: HTMLElement | null;
  /** ms into the batch when the impact lands. */
  at: number;
  hold: number;
  /** The source's owner ink (your gold / the rival's sapphire) for tracers. */
  ownerInk?: string;
  /** Which hit on this card within the batch — fans the numerals apart. */
  index?: number;
  /** Whether a hit of gunfire fires its own volley of rounds. Off for a volley's
   *  own hit: its swing already fired the gun (VolleyShot). */
  gunfire?: boolean;
}) {
  const seed = ev.seq;
  const tag = ev.tag;
  const info = tag ? TAG_INFO[tag] : null;
  const lead = tagLead(tag);
  const from = sourceRect ? center(sourceRect) : undefined;
  // Gunfire leaves from the source's edge facing the target, not its middle.
  const muzzle = sourceRect ? edgePoint(sourceRect, center(rect)) : undefined;
  // Ricochet / Tesla draw their own travel; the plain volley would double it.
  const travelsItself = tag === 'ricochet' || tag === 'tesla';
  const fs = stampSize(rect);
  const blow = from && sourceRect !== rect ? angleOf(from, center(rect)) : undefined;
  const bomb = signature?.kind === 'bomb' ? signature : null;

  return (
    <>
      {/* Lead-in */}
      {tag === 'djinns_mark' && <DjinnConverge rect={rect} stacks={ev.stacks ?? 4} at={at - lead} dur={lead} seed={seed} />}
      {tag === 'reverb' && <EchoRings rect={rect} at={at - lead} dur={lead} />}
      {tag === 'naptime' && <SleepLetters rect={rect} at={at - lead} dur={lead} ink={TAG_INFO.naptime.ink} />}
      {tag === 'execute' && <ExecuteSlash rect={rect} at={at - lead} dur={lead} seed={seed} />}
      {tag === 'ricochet' && from && (
        <Bolt from={from} to={center(rect)} color={FX_INK.gold} at={at - lead} dur={lead - 40} bulge={0.38} size={5} arc={60} ease={1.1} />
      )}
      {tag === 'tesla' && from && (
        <LightningArc from={from} to={center(rect)} at={at - lead} dur={lead + 60} seed={seed} />
      )}

      {/* The blink of white a struck card gives, whatever struck it. */}
      {ev.amount > 0 && <ImpactFlash rect={rect} at={at} peak={ev.ko ? 1 : 0.85} />}

      {/* Impact: a signature's own, a tag's own, or the damage type's. */}
      {bomb ? <BombBlast sig={bomb} rect={rect} at={at} hold={hold} seed={seed} crowd={crowd} />
        : signature?.kind === 'singularity' ? <SingularityBlow sig={signature} rect={rect} at={at} hold={hold} seed={seed} />
        : tag === 'djinns_mark' ? <DjinnBlast rect={rect} stacks={ev.stacks ?? 3} at={at} hold={hold} seed={seed} />
          : tag === 'spirit_burn' ? <SpiritBurnBlast rect={rect} at={at} hold={hold} seed={seed} />
            : (
              <>
                {ev.type === 'attack' && (
                  <GunBurst rect={rect} amount={ev.amount} at={at} hold={hold} seed={seed} from={muzzle} ownerInk={ownerInk} volley={gunfire && !!muzzle && !travelsItself} />
                )}
                {ev.type === 'spirit' && (
                  <SpiritBurst rect={rect} at={at} hold={hold} seed={seed}
                    accent={tag === 'life_drain' ? TAG_INFO.life_drain.ink : undefined}
                    big={tag === 'naptime'} />
                )}
                {ev.type === 'pure' && tag === 'bleed' && <BleedDrips rect={rect} amount={ev.amount} at={at} hold={hold} seed={seed} />}
                {ev.type === 'pure' && tag !== 'bleed' && <PureBurst rect={rect} tile={ev.ko ? null : tile} at={at} hold={hold} seed={seed} />}
              </>
            )}

      {/* Sticker for the tagged effects that earn one */}
      {info && STAMPED_TAGS.has(tag!) && (
        <Fixed rect={rect} z={87}>
          <Stamp
            text={tag === 'djinns_mark' ? `${info.label} ×${ev.stacks ?? ''}`.trim() : info.label}
            sticker={info.ink}
            ink={onInk(info.ink)}
            fontSize={fs}
            at={at + 110}
            dur={hold - 110}
            top={tag === 'execute' ? '42%' : '58%'}
            fill={tag === 'execute' ? FX_INK.gold : undefined}
          />
        </Fixed>
      )}

      {/* The amount — stencil digits in the type ink, above everything. */}
      {ev.amount > 0 && (
        <Fixed rect={rect} z={89}>
          <Numeral text={`−${ev.amount}`} ink={numeralInk(ev.type, ev.ko)} at={at + 30} dur={Math.min(hold, 1000)} size={numeralSize(rect)} top={ev.ko ? '24%' : '30%'} index={index} />
        </Fixed>
      )}

      {/* The kill */}
      {ev.ko && <KoShatter rect={rect} tile={tile} at={at + FX_TIMING.koBreak} seed={seed} hold={hold - FX_TIMING.koBreak} dir={blow} />}
      {ev.ko && tag !== 'execute' && <KoSticker rect={rect} at={at + FX_TIMING.koStamp} hold={hold - FX_TIMING.koStamp} seed={seed} />}
    </>
  );
}

const STAMPED_TAGS = new Set<string>(['djinns_mark', 'reverb', 'naptime', 'execute', 'bleed', 'life_drain', 'combo', 'ricochet', 'tesla', 'spirit_burn']);

// ---------------------------------------------------------------------------
// Bullet — gunfire.
// ---------------------------------------------------------------------------

/** The card torn up round a bullet hole: petals of it curled toward the
 *  viewer, in the crater's own 32-unit box. Those on the far side from the
 *  lamp catch it; the rest are in their own shade. */
const HOLE_PETALS = Array.from({ length: 7 }, (_, i) => {
  const a = (i / 7) * Math.PI * 2 + 0.35;
  const tip = 9.2 + (i % 3) * 1.2;
  const at = (ang: number, r: number) => `${(16 + Math.cos(ang) * r).toFixed(2)} ${(16 + Math.sin(ang) * r).toFixed(2)}`;
  return {
    d: `M ${at(a - 0.36, 6)} L ${at(a - 0.05, tip)} L ${at(a + 0.36, 6)} Z`,
    // The lamp is up and to the left: a petal curled up on the lower right
    // faces it.
    lit: Math.cos(a - 0.9) > 0.1,
  };
});

/** A hole punched through the print, with a depth: the card pressed in
 *  round it, torn petals of it standing up off the print and throwing their
 *  shadows, the far wall of the hole showing the card's thickness, dark
 *  beneath. */
function BulletHole({ x, y, size, at, hold, turn = 0 }: { x: number; y: number; size: number; at: number; hold: number; turn?: number }) {
  return (
    <motion.div
      initial={{ scale: 2.4, opacity: 0 }}
      animate={{ scale: [2.4, 0.84, 1.04, 1, 1], opacity: [0, 1, 1, 1, 0] }}
      transition={{ duration: sec(hold), delay: sec(at), times: [0, 0.06, 0.11, 0.8, 1], ease: EASE_OUT }}
      style={{ position: 'absolute', left: x - size / 2, top: y - size / 2, width: size, height: size }}
    >
      <svg viewBox="0 0 32 32" width="100%" height="100%" style={{ overflow: 'visible' }}>
        <defs>
          <radialGradient id="fx-hole-dent">
            <stop offset="0.3" stopColor="#000" stopOpacity="0.62" />
            <stop offset="0.62" stopColor="#000" stopOpacity="0.3" />
            <stop offset="1" stopColor="#000" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="fx-hole-heat">
            <stop offset="0.36" stopColor="#fff2c2" stopOpacity="0.95" />
            <stop offset="0.5" stopColor="#ffa23c" stopOpacity="0.9" />
            <stop offset="0.74" stopColor="#ff5a1f" stopOpacity="0.4" />
            <stop offset="1" stopColor="#ff5a1f" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="fx-hole-wall" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#8a6a48" />
            <stop offset="1" stopColor="#e9d7b2" />
          </linearGradient>
        </defs>
        {/* The dent: the print pressed in round the hole. */}
        <circle cx="16" cy="16" r="16" fill="url(#fx-hole-dent)" />
        {/* Hot from the round: the rim glows and cools. */}
        <motion.circle cx="16" cy="16" r="15" fill="url(#fx-hole-heat)"
          initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 0.55, 0] }}
          transition={{ duration: 0.75, delay: sec(at), times: [0, 0.06, 0.4, 1], ease: 'easeOut' }} />
        <g transform={`rotate(${turn} 16 16)`}>
          <g stroke={poster.ink} strokeWidth="0.9" strokeLinecap="round" opacity="0.55">
            <line x1="16" y1="16" x2="1" y2="6" />
            <line x1="16" y1="16" x2="31" y2="9" />
            <line x1="16" y1="16" x2="21" y2="32" />
            <line x1="16" y1="16" x2="4" y2="28" />
          </g>
          {/* The petals' shadows on the print, then the petals. */}
          <g transform="translate(1.5 2.2)" fill="#000" opacity="0.5">
            {HOLE_PETALS.map((p, i) => <path key={i} d={p.d} />)}
          </g>
          {HOLE_PETALS.map((p, i) => (
            <path key={i} d={p.d} fill={p.lit ? '#e2d2ac' : '#8f7450'} stroke={poster.ink} strokeWidth="0.5" strokeOpacity="0.7" strokeLinejoin="round" />
          ))}
        </g>
        {/* The hole: its far wall is the card's own thickness, lit from above;
            the near lip catches a line of light. */}
        <circle cx="16" cy="16" r="6.4" fill="#0b0908" stroke={poster.ink} strokeWidth="0.8" />
        <path d="M 9.9 14.2 A 6.4 6.4 0 0 1 22.1 14.2 A 8 5.2 0 0 0 9.9 14.2 Z" fill="url(#fx-hole-wall)" />
        <path d="M 11.2 19.6 A 6.2 6.2 0 0 0 20.8 19.6" stroke="rgba(255, 255, 255, 0.7)" strokeWidth="1.1" fill="none" strokeLinecap="round" />
      </svg>
    </motion.div>
  );
}

/** Gunfire landing on a card. With `from` and `volley`, the muzzle flash,
 *  casings and tracer rounds are fired too (the combat choreographer fires
 *  its own). */
export function GunBurst({ rect, amount, at, hold, seed, from, ownerInk = FX_INK.gold, volley = true, z = 80 }: {
  rect: Rect; amount: number; at: number; hold: number; seed: number;
  from?: Pt; ownerInk?: string; volley?: boolean; z?: number;
}) {
  const rng = seeded(seed);
  const holes = clamp(1 + Math.ceil(amount / 2), 2, 5);
  const pts = scatterInRect(rect, holes, rng);
  const holeSize = clamp(rect.width * 0.15, 14, 30);
  const dir = from ? angleOf(from, center(rect)) : Math.PI / 2;
  const gap = 50;
  const travel = FX_TIMING.volleyLead - 2 * gap;
  const power = clamp(amount / 6, 0.2, 1);
  // Each round that lands throws its own sparks and chads, at its own hole;
  // a heavy volley also kicks a shockwave out along the table.
  useStage((s) => {
    pts.forEach((p, i) => s.at(at + i * 65, (stage) => stage.add(gunImpact({
      at: { x: rect.left + p.x, y: rect.top + p.y }, dir, seed: seed + i * 17, power, density: stage.density,
    }))));
    if (power >= 0.6) s.at(at, (stage) => stage.add(ring({ at: center(rect), r0: rect.width * 0.4, r1: rect.width * 1.15, color: FX_INK.bullet, width: 3.5, life: 400 })));
  });
  return (
    <>
      {from && volley && (
        <Gunfire from={from} to={edgePoint(rect, from)} ink={ownerInk} seed={seed + 5} at={at - FX_TIMING.volleyLead} dur={travel} rounds={3} gap={gap} />
      )}
      <Fixed rect={rect} clip z={z}>
        <Wash color={FX_INK.bullet} peak={0.55} at={at} dur={hold * 0.8} radial origin={`${pts[0].x.toFixed(0)}px ${pts[0].y.toFixed(0)}px`} holdFrac={0.4} />
        <Sheen angle={dir} reach={Math.max(rect.width, rect.height)} at={at} />
        {pts.map((p, i) => <BulletHole key={i} x={p.x} y={p.y} size={holeSize} at={at + i * 65} hold={Math.max(400, hold - i * 65)} turn={Math.round(rng() * 360)} />)}
      </Fixed>
    </>
  );
}

/** One swing of a volley — a card swinging at every enemy hero, as an
 *  ultimate's `attackAll` does: the gun goes off on the attacker (the flash
 *  lights its card from the muzzle; a casing and a tracer per round fly at the
 *  target, in the attacker's ink) and the last round lands `at`. The impact is
 *  the swing's own hit, drawn by HitImpact / ShieldDeflect; this is the
 *  shooting — the same pieces the combat choreographer fires for the turn's
 *  attack, so a swing that only meets a Shield or a shrug still fires. */
export function VolleyShot({ from, to, ink, seed, at, z = 80 }: {
  from: Rect; to: Rect; ink: string; seed: number; at: number; z?: number;
}) {
  const muzzle = edgePoint(from, center(to));
  const gap = 50;
  const start = at - FX_TIMING.volleyLead;
  return (
    <>
      <Gunfire from={muzzle} to={edgePoint(to, center(from))} ink={ink} seed={seed + 5} at={start} dur={FX_TIMING.volleyLead - 2 * gap} rounds={3} gap={gap} />
      <Fixed rect={from} clip z={z}>
        {/* A flicker, not a tint: the swings come 220 ms apart, so each flash is
            over by the next and the shooter is never left washed over. */}
        <Wash color={ink} peak={0.42} at={start} dur={2 * gap + 150} radial holdFrac={0.5}
          origin={`${(muzzle.x - from.left).toFixed(0)}px ${(muzzle.y - from.top).toFixed(0)}px`} />
      </Fixed>
    </>
  );
}

// ---------------------------------------------------------------------------
// Spirit — arcane.
// ---------------------------------------------------------------------------

function SpiritBurst({ rect, at, hold, seed, accent, big = false, z = 80 }: {
  rect: Rect; at: number; hold: number; seed: number; accent?: string; big?: boolean; z?: number;
}) {
  const calm = useFxCalm();
  const ink = accent ?? FX_INK.spirit;
  const runeSize = clamp(rect.width * (big ? 0.5 : 0.42), 34, 92);
  // The burst itself is the stage's: the ball of the ink and its hoops, the
  // dome rolling off the card, the column of light, the embers.
  useStage((s) => s.at(at, (stage) => stage.add(spiritBurst({ at: center(rect), r: rect.width / 2, ink, seed, big, density: stage.density }))));
  return (
    <>
      <Fixed rect={rect} clip z={z}>
        {/* Light off the burst on the print: the ink pooled round it, then a
            white heart that is gone in a blink. */}
        <Wash color={ink} peak={0.6} at={at} dur={hold * 0.8} radial holdFrac={0.4} />
        <Wash color={FX_INK.cream} peak={0.5} at={at} dur={220} radial />
      </Fixed>
      {/* Under calm motion nothing flies, so the rune stands in for the burst. */}
      {calm && (
        <Fixed rect={rect} z={z + 3}>
          <motion.div
            initial={{ scale: 0.6, opacity: 0 }}
            animate={{ scale: [0.6, 1.12, 1.12, 1.12], opacity: [0, 1, 1, 0] }}
            transition={{ duration: sec(Math.min(hold, 860)), delay: sec(at), times: [0, 0.2, 0.75, 1], ease: EASE_OUT }}
            style={{
              position: 'absolute', left: '50%', top: '50%', width: runeSize, height: runeSize,
              marginLeft: -runeSize / 2, marginTop: -runeSize / 2,
              filter: 'drop-shadow(0 6px 4px rgba(0, 0, 0, 0.45))',
            }}
          >
            <svg viewBox="0 0 16 16" width="100%" height="100%">
              <path d="M8 1 C 11 4, 12 7, 8 13 C 4 7, 5 4, 8 1 Z" fill={ink} stroke={poster.ink} strokeWidth="0.6" />
              <path d="M8 2.6 C 9.6 4.6, 10.2 6.6, 8.6 10 C 9 7, 8.8 4.6, 8 2.6 Z" fill="rgba(255, 255, 255, 0.28)" />
              <circle cx="8" cy="9" r="1.5" fill={FX_INK.cream} />
            </svg>
          </motion.div>
        </Fixed>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Pure — raw, and Bleed.
// ---------------------------------------------------------------------------

/** Pure damage cuts the print across: a slash of light crosses the card,
 *  and where it passed the card is open — with the card's live `tile` the two
 *  halves really part, curling up off the table over the light coming through
 *  the cut, before they close again. The stage throws the slash, the curtain
 *  of light standing in the cut and the glass off either side of it. */
function PureBurst({ rect, tile, at, hold, seed, z = 80 }: {
  rect: Rect; tile?: HTMLElement | null; at: number; hold: number; seed: number; z?: number;
}) {
  const calm = useFxCalm();
  const rng = seeded(seed);
  const tearY = rect.height * 0.45;
  // A cut, not a sawtooth: an almost straight line that wanders a little.
  const N = 14;
  const pts = Array.from({ length: N + 1 }, (_, i) => ({
    x: (i / N) * rect.width,
    y: tearY + (rng() - 0.5) * 2 * (i === 0 || i === N ? 2 : 7),
  }));
  const d = pts.map((p, i) => `${i ? 'L' : 'M'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  useStage((s) => s.at(at, (stage) => stage.add(pureTear({
    a: { x: rect.left - rect.width * 0.12, y: rect.top + tearY }, b: { x: rect.left + rect.width * 1.12, y: rect.top + tearY },
    seed, density: stage.density,
  }))));
  // The cut is drawn in a blink, burns white, and cools to the ink as it goes.
  const cut = { duration: sec(hold * 0.7), delay: sec(at), times: [0, 0.12, 0.5, 1] };
  return (
    <>
      <TearHalves rect={rect} source={tile} line={pts} at={at + 70} z={z - 1} glow={FX_INK.pure} />
      <Fixed rect={rect} clip z={z}>
        <Wash color={FX_INK.pure} peak={0.5} at={at} dur={hold * 0.7} radial origin={`50% ${tearY.toFixed(0)}px`} holdFrac={0.3} />
        <svg width={rect.width} height={rect.height} style={{ position: 'absolute', inset: 0, overflow: 'visible', filter: calm ? undefined : `drop-shadow(0 0 3px ${FX_INK.pure}) drop-shadow(0 0 9px ${FX_INK.pure})` }}>
          <motion.path d={d} fill="none" stroke={FX_INK.pure} strokeWidth={5} strokeLinejoin="round" strokeLinecap="round"
            initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: [0, 1, 1, 1], opacity: [0, 0.9, 0.7, 0] }} transition={cut} />
          <motion.path d={d} fill="none" stroke="#ffffff" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"
            initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: [0, 1, 1, 1], opacity: [0, 1, 0.8, 0] }} transition={cut} />
        </svg>
      </Fixed>
    </>
  );
}

function BleedDrips({ rect, amount, at, hold, seed, z = 80 }: { rect: Rect; amount: number; at: number; hold: number; seed: number; z?: number }) {
  const rng = seeded(seed);
  const n = clamp(1 + amount, 2, 5);
  // Torn open, it beats out blood (BleedGash); what runs down the print
  // drips off its lower edge onto the paper.
  useStage((s) => s.at(at + 420, (stage) => stage.add(bleedSpill({
    at: { x: rect.left + rect.width / 2, y: rect.top + rect.height - 6 }, width: rect.width * 0.7, seed, count: n + 2, density: stage.density,
  }))));
  return (
    <>
    <BleedGash rect={rect} at={at} hold={hold} seed={seed + 3} cuts={amount >= 3 ? 3 : 2} power={clamp(0.7 + amount * 0.1, 0.8, 1.2)} />
    <Fixed rect={rect} clip z={z}>
      <Wash color={poster.redDeep} peak={0.4} at={at} dur={hold * 0.9} />
      {Array.from({ length: n }, (_, i) => {
        const x = rect.width * (0.15 + rng() * 0.7);
        const w = 4 + rng() * 4;
        const h = rect.height * (0.3 + rng() * 0.4);
        return (
          <motion.div key={i}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: [0, h * 0.6, h, h], opacity: [0, 1, 1, 0] }}
            transition={{ duration: sec(hold * 0.85), delay: sec(at + i * 70), times: [0, 0.25, 0.6, 1], ease: 'easeIn' }}
            style={{
              position: 'absolute', left: x - w / 2, top: -2, width: w,
              background: `linear-gradient(90deg, ${poster.red}, ${poster.red} 55%, ${poster.redDeep})`,
              borderRadius: `0 0 ${w}px ${w}px`,
              boxShadow: '1px 2px 0 rgba(0, 0, 0, 0.3)',
            }}
          >
            <div style={{ position: 'absolute', left: -w * 0.35, bottom: -w * 0.6, width: w * 1.7, height: w * 1.7, borderRadius: '50%', background: `radial-gradient(circle at 35% 30%, #f06a5c, ${poster.red} 45%, ${poster.redDeep})`, boxShadow: '1px 2px 0 rgba(0, 0, 0, 0.3)' }} />
          </motion.div>
        );
      })}
    </Fixed>
    </>
  );
}

// ---------------------------------------------------------------------------
// KO — the print breaks.
// ---------------------------------------------------------------------------

/** The card comes apart: `at` is the instant it breaks (the cracks race out
 *  just before). With the card's live `tile` the shards are the card itself;
 *  the stage throws the rest — torn print, sparks, dust rolling out. */
export function KoShatter({ rect, tile, at, seed, hold = 1350, dir, z = 84 }: {
  rect: Rect; tile?: HTMLElement | null; at: number; seed: number; hold?: number; dir?: number; z?: number;
}) {
  const calm = useFxCalm();
  useStage((s) => s.at(at, (stage) => stage.add(koBlast({
    at: center(rect), r: Math.hypot(rect.width, rect.height) / 2, seed: seed + 11, dir, density: stage.density,
  }))));
  return (
    <>
      {/* The room blinks as the card goes. */}
      {!calm && (
        <motion.div
          aria-hidden
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 0.2, 0] }}
          transition={{ duration: 0.18, delay: sec(at), times: [0, 0.25, 1] }}
          style={{ position: 'fixed', inset: 0, background: FX_INK.cream, pointerEvents: 'none', zIndex: z - 5 }}
        />
      )}
      <ShatterPieces rect={rect} source={tile} at={at} seed={seed} hold={hold} dir={dir} z={z} />
    </>
  );
}

/** The K.O. sticker, slammed down on what is left of the card. */
export function KoSticker({ rect, at, hold, seed }: { rect: Rect; at: number; hold: number; seed: number }) {
  useStage((s) => s.at(at + 100, (stage) => stage.add(stampDust({ at: center(rect), width: rect.width, seed: seed + 23, density: stage.density }))));
  return (
    <Fixed rect={rect} z={87}>
      <Stamp text="K.O." sticker={poster.red} ink={poster.paper} fill={FX_INK.gold}
        fontSize={clamp(Math.round(rect.width * 0.2), 14, 44)} at={at} dur={hold} top="50%" />
    </Fixed>
  );
}

// ---------------------------------------------------------------------------
// Unique lead-ins.
// ---------------------------------------------------------------------------

/** Mirage's mark — a crescent with a flame. */
function DjinnGlyph({ color }: { color: string }) {
  return (
    <svg viewBox="0 0 24 24" width="100%" height="100%">
      <path d="M14 3 A 9 9 0 1 0 14 21 A 7 7 0 1 1 14 3 Z" fill={color} stroke={poster.ink} strokeWidth="1" />
      <path d="M16 8 C 19 11, 19 14, 16 17 C 13 14, 13.5 11, 16 8 Z" fill={FX_INK.cream} stroke={poster.ink} strokeWidth="0.8" />
    </svg>
  );
}

/** The mark's stacks ring the card, spin inward and gather into a glow,
 *  with motes drawn down out of the air after them. */
function DjinnConverge({ rect, stacks, at, dur, seed, z = 85 }: { rect: Rect; stacks: number; at: number; dur: number; seed: number; z?: number }) {
  const n = clamp(stacks, 1, 4);
  const amber = TAG_INFO.djinns_mark.ink;
  const r = rect.width * 0.44;
  const cx = rect.width / 2;
  const cy = rect.height / 2;
  const size = clamp(rect.width * 0.17, 18, 34);
  const glow = rect.width * 0.5;
  return (
    <>
    {/* The runes and the flames of the marks, on the stage. */}
    <DjinnSigil rect={rect} stacks={n} at={at} dur={dur} seed={seed} />
    <Fixed rect={rect} z={z}>
      {Array.from({ length: n }, (_, i) => {
        const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
        const x0 = Math.cos(a) * r;
        const y0 = Math.sin(a) * r;
        return (
          <motion.div key={i}
            initial={{ x: x0, y: y0, scale: 1, opacity: 0, rotate: 0 }}
            animate={{ x: [x0, x0 * 0.75, 0], y: [y0, y0 * 0.75, 0], scale: [1.5, 1.2, 0.45], opacity: [0, 1, 1], rotate: [0, 120, 260] }}
            transition={{ duration: sec(dur), delay: sec(at), ease: [0.4, 0, 0.8, 1], times: [0, 0.35, 1] }}
            style={{ position: 'absolute', left: cx - size / 2, top: cy - size / 2, width: size, height: size, filter: 'drop-shadow(0 6px 3px rgba(0, 0, 0, 0.5))' }}
          >
            <DjinnGlyph color={amber} />
          </motion.div>
        );
      })}
      <motion.div
        initial={{ scale: 0.2, opacity: 0 }}
        animate={{ scale: [0.2, 0.9, 1.1], opacity: [0, 0.5, 0.95] }}
        transition={{ duration: sec(dur), delay: sec(at), ease: 'easeIn' }}
        style={{
          position: 'absolute', left: '50%', top: '50%', width: glow, height: glow, marginLeft: -glow / 2, marginTop: -glow / 2,
          borderRadius: '50%', background: `radial-gradient(circle, ${amber}, ${amber}44 55%, transparent 75%)`,
        }}
      />
    </Fixed>
    </>
  );
}

/** Mystic Reverb — dashed hoops drop out of the air onto the card, each
 *  closing as it comes down. */
function EchoRings({ rect, at, dur }: { rect: Rect; at: number; dur: number }) {
  useStage((s) => {
    for (let i = 0; i < 3; i++) {
      const life = Math.max(140, dur - i * 60);
      const z = 150 - i * 20;
      s.at(at + i * 60, (stage) => stage.add(ring({
        at: center(rect), r0: rect.width * 0.75, r1: rect.width * 0.26, color: FX_INK.spirit, width: 3,
        life, z, rise: -z / (life / 1000), dashed: true,
      })));
    }
  });
  return null;
}

/** Sleep letters drifting off the card — Naptime's wake, and the Sleep stamp.
 *  They float up toward the viewer, growing as they come. */
export function SleepLetters({ rect, at, dur, ink, z = 86 }: { rect: Rect; at: number; dur: number; ink: string; z?: number }) {
  const size = clamp(rect.width * 0.13, 14, 26);
  return (
    <Fixed rect={rect} z={z}>
      {['z', 'Z', 'Z'].map((ch, i) => (
        <motion.div key={i}
          initial={{ opacity: 0, y: 0, x: 0, scale: 0.6 }}
          animate={{ opacity: [0, 1, 1, 0], y: [0, -14 - i * 10, -28 - i * 14], x: [0, 8 + i * 6, 14 + i * 8], scale: [0.6, 1, 1.2, 1.9] }}
          transition={{ duration: sec(dur * 0.9), delay: sec(at + i * 90), ease: 'easeOut', times: [0, 0.2, 0.7, 1] }}
          style={{
            position: 'absolute', right: rect.width * 0.18, top: rect.height * 0.22,
            fontFamily: fonts.display, fontSize: size * (0.8 + i * 0.25), color: ink,
            textShadow: `0 2px 0 rgba(0, 0, 0, 0.6), 0 ${6 + i * 3}px ${4 + i * 2}px rgba(0, 0, 0, 0.3)`, lineHeight: 1,
          }}
        >
          {ch}
        </motion.div>
      ))}
    </Fixed>
  );
}

/** Killing Blow — two slashes of light cut across the card before the hit
 *  lands: each a streak that crosses it in a blink and leaves the cut burning,
 *  a curtain of light standing in it, sparks and strips of the print thrown
 *  along its line. */
function ExecuteSlash({ rect, at, dur, seed, z = 86 }: { rect: Rect; at: number; dur: number; seed: number; z?: number }) {
  const calm = useFxCalm();
  const w = rect.width;
  const h = rect.height;
  const d1 = `M ${-w * 0.2} ${-h * 0.1} L ${w * 1.2} ${h * 1.1}`;
  const d2 = `M ${w * 1.15} ${h * 0.1} L ${-w * 0.15} ${h * 0.9}`;
  const stroke = (d: string, color: string, width: number, delay: number) => (
    <motion.path d={d} stroke={color} strokeWidth={width} strokeLinecap="round" fill="none"
      initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: [0, 1, 1, 1], opacity: [0, 1, 0.8, 0] }}
      transition={{ duration: sec(dur + 520), delay: sec(delay), times: [0, 0.14, 0.6, 1], ease: 'easeOut' }} />
  );
  useStage((s) => {
    const c = center(rect);
    const cuts = [
      { a: { x: rect.left - w * 0.2, y: rect.top - h * 0.1 }, b: { x: rect.left + w * 1.2, y: rect.top + h * 1.1 }, color: poster.red },
      { a: { x: rect.left + w * 1.15, y: rect.top + h * 0.1 }, b: { x: rect.left - w * 0.15, y: rect.top + h * 0.9 }, color: FX_INK.hot },
    ];
    cuts.forEach((cut, i) => s.at(at + i * 110, (stage) => {
      stage.add(slash({ ...cut }));
      stage.add(wall({ ...cut, h: w * 0.6, life: 420, delay: 50 }));
      stage.shake(0.3);
    }));
    [Math.atan2(h, w), Math.atan2(h * 0.8, -w)].forEach((along, i) => s.at(at + 70 + i * 110, (stage) => {
      stage.add(sparks({ at: c, seed: seed + 41 + i, count: 9, color: i ? FX_INK.hot : poster.red, dir: along, spread: 0.5, speed: [300, 640], lift: [80, 300], density: stage.density }));
      stage.add(chads({ at: c, seed: seed + 51 + i, count: 4, colors: [poster.frame, poster.red], dir: along, spread: 0.8, speed: [120, 300], density: stage.density }));
    }));
  });
  return (
    <Fixed rect={rect} z={z}>
      <svg width={w} height={h} style={{ position: 'absolute', inset: 0, overflow: 'visible', filter: calm ? undefined : `drop-shadow(0 0 4px ${poster.red}) drop-shadow(0 0 12px ${poster.red})` }}>
        {stroke(d1, poster.red, 7, at)}
        {stroke(d1, '#ffffff', 2.6, at)}
        {stroke(d2, FX_INK.hot, 5, at + 110)}
        {stroke(d2, '#ffffff', 2, at + 110)}
      </svg>
    </Fixed>
  );
}
