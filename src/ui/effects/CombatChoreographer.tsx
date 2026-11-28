import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { AttackPlan, AttackStep } from '@/engine/forecast';
import type { PlayerID } from '@/engine/types';
import { TYPE, fonts } from '../tokens';
import { poster, chamfer, clipBoth } from '../poster';
import { GunBurst, KoShatter, KoSticker } from './fx/hits';
import { ShieldDeflect } from './fx/support';
import { Fixed, FxCardContext, Gunfire, ImpactFlash, Numeral, Wash, numeralSize } from './fx/primitives';
import { FX_TIMING, NUMERAL_INK } from './fx/fxCatalog';
import { FxImpulseContext, type FxImpulse, hitStrength } from './fx/FxImpulse';
import { useFxCalm } from './fx/FxMotionContext';
import { quake, tableCenter } from './fx/FxLayer';
import { lightOver } from './fx/stage/camera';
import { type Rect, center, edgePoint, restRect } from './fx/geometry';
import { OnFxLayer, useStage, useStageEngine } from './fx/stage/FxStage';

/**
 * Animated walk-through of the turn's attack, from its forecast (`forecastAttack`).
 *
 * Each beat is one swing, and it is one-way — the defender does not shoot
 * back: the attacker's tile comes up off the table and kicks back with every
 * round (FxImpulse), the FX stage throws the muzzle flash, the casings and a
 * volley of tracers in the attacker's colour, and the rounds land on the
 * target — holes punched into its print (GunBurst, the same family the FX
 * layer uses for skill-sourced bullets), the tile rocking under them, the
 * amount in stencil digits and a DamageBanner sticker. A lethal blow breaks
 * the card into shards (KoShatter) and every other card on the table jumps.
 * Walks `plan.steps` one at a time (the swing, then any Extra Attacks), then
 * invokes `onComplete` so the engine can make the attack for real; the HP
 * numbers on the cards move then (`useStatTick` in HeroSlot). A card that
 * went down stays under a grey veil until that happens, so it never stands
 * back up between beats.
 */
interface Props {
  plan: AttackPlan;
  /** The local player. The attack is printed in its attacker's colour —
   *  your gold when the plan's attacker is you, the rival's sapphire otherwise. */
  me: PlayerID;
  /** Map of slot iid → DOM element for measuring positions. */
  slotRefs: Map<string, HTMLElement>;
  /** Called after all steps animate (or skip is clicked). */
  onComplete: () => void;
  /** ms per step (default 1100). Controls combat tempo. */
  stepDuration?: number;
  /** Notifies parents (Board → CombatProgressContext → TurnCompass) of
   *  every beat tick so the compass can drive its combat-mode ring. */
  onBeatIndexChange?: (beat: number) => void;
}

interface ActiveBeat {
  step: AttackStep;
  index: number;
  attackerRect: Rect | null;
  targetRect: Rect | null;
  /** The target's live tile — a lethal blow cuts it into shards. */
  targetTile: HTMLElement | null;
  /** Every card on the table, for the jolt when one breaks. */
  rects: Map<string, Rect>;
}

/** The beat's clock, as fractions of one step: wind-up, the volley in
 *  flight, then the impact and its readable hold. The HP number on the
 *  target moves when the engine applies the damage, after the walk-through. */
const beatTiming = (stepDuration: number) => {
  const projectileDelay = stepDuration * 0.15;
  const projectileDuration = stepDuration * 0.22;
  const impactDelay = stepDuration * 0.35;
  // Each round flies for most of the projectile window; the three are
  // spaced so the last one lands on the impact beat.
  const roundGap = projectileDuration * 0.12;
  const roundMs = Math.max(120, projectileDuration - 2 * roundGap);
  return { projectileDelay, impactDelay, roundGap, roundMs, damagePersist: stepDuration - impactDelay };
};

/** Where Skip waits: the table's seat for it (Board's `data-skip-seat`, the
 *  free paper left of your Active), or a top corner where no table shows. */
function skipSeat(): { left: number; top: number } | { right: number; top: number } {
  const seat = typeof document !== 'undefined' ? document.querySelector<HTMLElement>('[data-skip-seat]') : null;
  if (!seat) return { top: 16, right: 62 };
  const r = seat.getBoundingClientRect();
  return { left: Math.round(r.left), top: Math.round(r.top) };
}

export function CombatChoreographer({ plan, me, slotRefs, onComplete, stepDuration = 1100, onBeatIndexChange }: Props) {
  const [beatIndex, setBeatIndex] = useState(0);
  const [done, setDone] = useState(false);
  const skippedRef = useRef(false);
  // Ref-stashed so the walk effect doesn't list onComplete in its deps;
  // unstable callers (inline arrows in parents) used to retrigger the effect
  // on every parent re-render and replay the same beat multiple times.
  const onCompleteRef = useRef(onComplete);
  useEffect(() => { onCompleteRef.current = onComplete; }, [onComplete]);
  const onBeatIndexChangeRef = useRef(onBeatIndexChange);
  useEffect(() => { onBeatIndexChangeRef.current = onBeatIndexChange; }, [onBeatIndexChange]);
  const stage = useStageEngine();
  // Cards that went down in an earlier beat, and where they lie.
  const fallen = useRef(new Map<string, { rect: Rect; beat: number }>());

  // Broadcast every beat to the ambient CombatProgressContext consumers
  // (notably TurnCompass). Fires on mount (beat 0) and after each tick.
  useEffect(() => {
    onBeatIndexChangeRef.current?.(beatIndex);
  }, [beatIndex]);

  useEffect(() => {
    if (done) return;
    if (beatIndex >= plan.steps.length) {
      setDone(true);
      onCompleteRef.current();
      return;
    }
    const t = setTimeout(() => {
      if (!skippedRef.current) setBeatIndex((i) => i + 1);
    }, stepDuration);
    return () => clearTimeout(t);
  }, [beatIndex, plan.steps.length, stepDuration, done]);

  function skip() {
    skippedRef.current = true;
    stage?.unspot();
    setDone(true);
    onCompleteRef.current();
  }

  // Capture the beat once per beatIndex. Without useMemo, every parent re-render
  // produced a fresh `beat` object identity and framer-motion restarted the
  // tracer/flash animations mid-beat.
  const beat = useMemo<ActiveBeat | null>(() => {
    if (done) return null;
    const step = plan.steps[beatIndex];
    if (!step) return null;
    const rects = new Map<string, Rect>();
    for (const [iid, el] of slotRefs) {
      if (!document.body.contains(el)) continue;
      const rect = restRect(el);
      rects.set(iid, stage ? stage.steady(rect) : rect);
    }
    const table = tableCenter(rects);
    if (table) stage?.lookAt(table);
    const attackerRect = rects.get(step.attackerIid) ?? null;
    const targetRect = rects.get(step.targetIid) ?? null;
    if (step.predictedKO && targetRect) fallen.current.set(step.targetIid, { rect: targetRect, beat: beatIndex });
    // The scene dims round the two of them for the beat: the gunfire is
    // light, and reads as light against the dark.
    const lights = [attackerRect, targetRect].filter((r): r is Rect => !!r).map(lightOver);
    if (lights.length) stage?.spot(lights, 0.55, stepDuration - 180);
    return {
      step,
      index: beatIndex,
      attackerRect,
      targetRect,
      targetTile: slotRefs.get(step.targetIid) ?? null,
      rects,
    };
  }, [beatIndex, plan.steps, slotRefs, done, stage, stepDuration]);

  const { impactDelay } = beatTiming(stepDuration);

  // On the FX layer, so every print moves with the table when the camera
  // shakes. (The scene's dimming is the stage's: see the beat above.)
  return (
    <OnFxLayer>
      {!done && beat && (
        <>
          <AttackBeat key={beatIndex} beat={beat} mine={plan.attackerId === me} stepDuration={stepDuration} />

          {/* Skip button — a chamfered paper plate on the free paper beside
              your Active (the table's skip seat), visible during combat: it
              covers no name bar and no card. */}
          <motion.button
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            onClick={skip}
            style={{
              position: 'fixed',
              ...skipSeat(),
              zIndex: 90,
              pointerEvents: 'auto',
              padding: '8px 16px',
              background: poster.paper,
              color: poster.ink,
              border: `2px solid ${poster.ink}`,
              ...clipBoth(chamfer(6)),
              cursor: 'pointer',
              fontFamily: fonts.display,
              fontSize: TYPE.small,
              letterSpacing: '0.2em',
              textTransform: 'uppercase',
              lineHeight: 1,
            }}
          >
            Skip ▶▶
          </motion.button>
        </>
      )}

      {/* The fallen stay down. The engine only resolves once the whole walk
          is over, so until then a veil greys each card that broke — landing
          under its shatter's backing, and fading as the real corpse look
          takes over. */}
      {[...fallen.current].map(([iid, f]) => (
        <motion.div
          key={iid}
          aria-hidden
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.6 } }}
          transition={{ duration: 0.05, delay: f.beat === beatIndex ? (impactDelay + FX_TIMING.koBreak + 80) / 1000 : 0 }}
          style={{
            position: 'fixed', left: f.rect.left, top: f.rect.top, width: f.rect.width, height: f.rect.height,
            borderRadius: 10, pointerEvents: 'none', zIndex: 79,
            backdropFilter: 'grayscale(0.95) brightness(0.4) contrast(0.9)',
            WebkitBackdropFilter: 'grayscale(0.95) brightness(0.4) contrast(0.9)',
          }}
        />
      ))}
    </OnFxLayer>
  );
}

const AttackBeat = memo(function AttackBeat({ beat, mine, stepDuration }: {
  beat: ActiveBeat;
  /** The local player is the one swinging. */
  mine: boolean;
  stepDuration: number;
}) {
  const { step, index, attackerRect, targetRect, rects } = beat;
  // Seeds the hole scatter / crack pattern so re-renders within the beat draw
  // the same picture, and each beat draws a different one.
  const seed = index * 7919 + 13;
  const { projectileDelay, impactDelay, roundGap, roundMs, damagePersist } = beatTiming(stepDuration);
  const calm = useFxCalm();

  const attackerC = attackerRect ? center(attackerRect) : { x: 0, y: 0 };
  // The attack is printed in its attacker's colour, read off who is
  // attacking — not off where the card sits: both Actives share the lane, so
  // a card's height on screen says nothing about whose it is.
  const attackerInk = mine ? poster.you : poster.rival;
  // Every swing lands on a card — the rival's living Active. The patron is
  // never shot at: it pays for a knockout, not for the rounds.
  const targetC = targetRect ? center(targetRect) : attackerC;
  const angle = Math.atan2(targetC.y - attackerC.y, targetC.x - attackerC.x);

  // The tiles take their part: the attacker comes up and kicks back with
  // its volley, the target rocks at the impact beat, and a card breaking
  // jolts the table.
  const bus = useContext(FxImpulseContext);
  useEffect(() => {
    if (!bus) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const emit = (iid: string, impulse: FxImpulse, at: number) => { timers.push(setTimeout(() => bus.emit(iid, impulse), at)); };
    emit(step.attackerIid, { kind: 'fire', angle, strength: hitStrength(step.finalDamage), lead: projectileDelay / 1000, gap: roundGap / 1000 }, 0);
    const kind: FxImpulse['kind'] | null = step.finalDamage > 0 ? (step.predictedKO ? 'ko' : 'hit') : step.shieldAbsorbed > 0 ? 'shield' : null;
    if (kind) emit(step.targetIid, { kind, angle, strength: hitStrength(step.finalDamage) }, impactDelay);
    if (step.predictedKO && targetRect) {
      timers.push(...quake(bus, rects, center(targetRect), impactDelay + FX_TIMING.koBreak, 0.9, step.targetIid));
      emit(step.targetIid, { kind: 'slam', strength: 1 }, impactDelay + FX_TIMING.koStamp + 90);
    }
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bus, step]);

  // The camera takes it too: a tremor with every round that leaves, a shake
  // when they land, and on a kill the world hangs a moment as the card breaks.
  useStage((s) => {
    for (let i = 0; i < 3; i++) s.at(projectileDelay + i * roundGap, (st) => st.shake(0.14));
    if (step.finalDamage > 0) {
      const strength = hitStrength(step.finalDamage);
      s.at(impactDelay, (st) => {
        st.shake(step.predictedKO ? 0.75 : strength * 0.6);
        if (strength >= 0.75) st.hold(step.predictedKO ? 60 : 40);
      });
    } else if (step.shieldAbsorbed > 0) {
      s.at(impactDelay, (st) => st.shake(0.3));
    }
    if (step.predictedKO) s.at(impactDelay + FX_TIMING.koBreak, (st) => { st.shake(1); st.hold(70); });
  });

  // Nothing is drawn without both tiles measured: the rounds need a muzzle
  // to leave and a card to land on.
  if (!attackerRect || !targetRect) return null;

  const muzzle = edgePoint(attackerRect, targetC);
  const targetEdge = edgePoint(targetRect, attackerC);
  const shatterAt = impactDelay + FX_TIMING.koBreak;
  const stampAt = impactDelay + FX_TIMING.koStamp;
  const persist = damagePersist * 0.9;

  return (
    <>
      {/* Gunfire — a muzzle flash, a casing and a tracer per round from the
          attacker's edge facing the target, in the attacker's ink; the last
          round lands at the impact beat. */}
      <Gunfire from={muzzle} to={targetEdge} ink={attackerInk} seed={seed + 7} at={projectileDelay} dur={roundMs} rounds={3} gap={roundGap} />
      {/* …and the flash lights the shooter's own card from the muzzle. */}
      <FxCardContext.Provider value={step.attackerIid}>
        <Fixed rect={attackerRect} clip z={80}>
          <Wash color={attackerInk} peak={0.55} at={projectileDelay} dur={2 * roundGap + 260} radial holdFrac={0.5}
            origin={`${(muzzle.x - attackerRect.left).toFixed(0)}px ${(muzzle.y - attackerRect.top).toFixed(0)}px`} />
        </Fixed>
      </FxCardContext.Provider>

      {/* Everything printed on the target rides the target's tile as it rocks. */}
      <FxCardContext.Provider value={step.targetIid}>
        {/* Shield-absorbed deflect — when the target's Shield ate part/all of the
            hit, the shield swings up over the target card so the impact reads
            even when HP doesn't move. */}
        {step.shieldAbsorbed > 0 && (
          <ShieldDeflect
            rect={targetRect}
            absorbed={step.shieldAbsorbed}
            fullyAbsorbed={step.finalDamage === 0}
            at={impactDelay}
            hold={damagePersist}
            seed={seed + 4}
          />
        )}

        {/* Bullets land: holes punched into the target, sparks and chads off
            the far side, and on a lethal blow the card itself breaks. */}
        {step.finalDamage > 0 && (
          <>
            <ImpactFlash rect={targetRect} at={impactDelay} peak={step.predictedKO ? 1 : 0.85} />
            <GunBurst rect={targetRect} amount={step.finalDamage} at={impactDelay} hold={persist} seed={seed} from={attackerC} ownerInk={attackerInk} volley={false} />
            {step.predictedKO && (
              <>
                <KoShatter rect={targetRect} tile={beat.targetTile} at={shatterAt} seed={seed + 1} hold={stepDuration - shatterAt} dir={angle} />
                <KoSticker rect={targetRect} at={stampAt} hold={stepDuration - stampAt} seed={seed + 1} />
              </>
            )}
            {/* The amount, in stencil digits above the banner. */}
            <Fixed rect={targetRect} z={89}>
              <Numeral text={`−${step.finalDamage}`} ink={step.predictedKO ? NUMERAL_INK.ko : NUMERAL_INK.attack}
                at={impactDelay + 30} dur={Math.min(damagePersist * 0.85, 1000)} size={numeralSize(targetRect)} top="26%" />
            </Fixed>
          </>
        )}

        {/* "Damaged" feedback for the PRIMARY target — the hero the attacker
            swung at; a card that broke carries the K.O. sticker instead. */}
        {step.finalDamage > 0 && !step.predictedKO && (
          <DamageBanner
            rect={targetRect}
            calm={calm}
            damagePersist={damagePersist / 1000}
            impactDelay={impactDelay / 1000}
          />
        )}
      </FxCardContext.Provider>

      {/* The HP number itself moves when the engine applies the hit, after
          the walk-through (useStatTick in HeroSlot). */}

      {/* Bonus label (e.g. "Haze +2 vs Stunned") if present — a small ink
          sticker rising off the attacker. */}
      {step.bonusLabel && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: [0, 0, 1, 1, 0], y: -28 }}
          transition={{ duration: damagePersist / 1000 + 0.15, delay: impactDelay / 1000, times: [0, 0.1, 0.25, 0.8, 1] }}
          style={{
            position: 'fixed',
            left: attackerC.x - 80, top: attackerC.y + 24,
            width: 160,
            textAlign: 'center',
            pointerEvents: 'none',
            zIndex: 87,
          }}
        >
          <span style={{
            display: 'inline-block',
            padding: '3px 7px 4px',
            background: poster.ink,
            color: poster.paper,
            ...clipBoth(chamfer(3)),
            fontFamily: fonts.display,
            fontSize: TYPE.small,
            letterSpacing: '0.12em',
            textTransform: 'uppercase',
            lineHeight: 1,
          }}>
            {step.bonusLabel}
          </span>
        </motion.div>
      )}
    </>
  );
});

/**
 * Damage feedback clipped to the card the swing hit: a brief desaturation
 * wash plus a sticker slammed down over the art carrying the single word
 * "Damaged" (ink sticker, red fill). The fill charges across the word
 * left→right, like a progress bar. (A lethal blow breaks the card and gets
 * the K.O. sticker instead.)
 *
 * `rect` is the card's bounding box.
 * The whole effect is clipped to it and the type size is derived from the card
 * width, so it scales with the board / browser window.
 */
function DamageBanner({
  rect, calm, damagePersist, impactDelay,
}: {
  rect: Rect;
  calm: boolean;
  damagePersist: number;
  impactDelay: number;
}) {
  const word = 'Damaged';
  const fill = poster.red;          // progress fill
  const sticker = poster.ink;       // the plate under the word
  // Type scales with the card so it tracks the board / window size and never
  // overflows a narrow card the way a fixed 14px line did.
  const fontSize = Math.max(13, Math.min(Math.round(rect.width * 0.15), 34));
  const dur = damagePersist * 0.92;
  return (
    <Fixed rect={rect} clip radius={10} z={84}>
      {/* Drain the card's colour for the beat — reads as "took a hit". */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: [0, 0.9, 0.9, 0] }}
        transition={{ duration: dur, delay: impactDelay, times: [0, 0.1, 0.85, 1] }}
        style={{
          position: 'absolute', inset: 0,
          background: 'rgba(23, 20, 16, 0.6)',
          mixBlendMode: 'saturation',
        }}
      />
      {/* The word — printed in paper on a sticker, centred and clipped to the
          card. The sticker carries legibility over bright art, so no scrim.
          It comes down from the viewer's side and lands with a squash. */}
      <motion.div
        initial={calm ? { opacity: 0, scale: 0.92 } : { opacity: 0, scale: 2.1, rotateX: 38 }}
        animate={calm
          ? { opacity: [0, 1, 1, 0], scale: [0.92, 1, 1, 1] }
          : { opacity: [0, 1, 1, 1, 0], scale: [2.1, 0.93, 1.03, 1, 1], rotateX: [38, -6, 0, 0, 0] }}
        transition={{ duration: dur, delay: impactDelay + 0.09, times: calm ? [0, 0.12, 0.85, 1] : [0, 0.09, 0.16, 0.85, 1], ease: 'easeOut' }}
        style={{
          position: 'absolute', inset: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          transformPerspective: 520,
        }}
      >
        <div style={{
          display: 'inline-block',
          padding: `${Math.round(fontSize * 0.22)}px ${Math.round(fontSize * 0.4)}px`,
          background: sticker,
          borderRadius: 3,
          transform: 'rotate(-4deg)',
          boxShadow: '0 3px 8px rgba(0,0,0,0.35)',
          fontFamily: fonts.display, fontSize,
          letterSpacing: '0.08em', whiteSpace: 'nowrap', lineHeight: 1,
          textTransform: 'uppercase',
        }}>
          <div style={{ position: 'relative', display: 'inline-block' }}>
            {/* Paper word. */}
            <span style={{ color: poster.paper }}>{word}</span>
            {/* Progress fill charging INSIDE the paper word, left→right, with a
                solid leading edge — the "bar fills the text" the design calls for. */}
            <motion.span
              initial={{ width: '0%' }}
              animate={{ width: '100%' }}
              transition={{ duration: dur * 0.5, delay: impactDelay + 0.09, ease: [0.22, 1, 0.36, 1] }}
              style={{
                position: 'absolute', left: 0, top: 0, height: '100%',
                overflow: 'hidden', display: 'block',
                color: fill,
                borderRight: `2px solid ${fill}`,
              }}
            >
              <span style={{ whiteSpace: 'nowrap' }}>{word}</span>
            </motion.span>
          </div>
        </div>
      </motion.div>
    </Fixed>
  );
}
