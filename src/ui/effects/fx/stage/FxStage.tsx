/**
 * The FX stage: one canvas over the whole viewport, a world of particles in
 * table space (sim.ts), and a frame loop that only runs while something is
 * in the air. The FX components stay declarative — a hit mounts, and through
 * `useStage` it books the bursts its beat needs ("sparks at the impact, the
 * shatter 140 ms later"); unmounting cancels whatever has not fired.
 *
 * The stage is also the scene's lighting and its camera. A blow dims the
 * board round the cards it concerns (`spot`), so what the stage draws — light,
 * mostly — reads as light; it shakes the table and punches in (`shake`), and
 * it holds the world still for a few frames at the instant of a heavy impact
 * (`hold`). Everything the FX layer prints rides one layer (`FxLayerContext`,
 * `OnFxLayer`) that moves with the table, so a print stays on its card as the
 * camera shakes.
 *
 * The loop reads its time from requestAnimationFrame, so the QA virtual
 * clock steps it frame by frame with everything else. Under calm motion the
 * hook books nothing — sparks and shakes are exactly the "things that move" a
 * reduced-motion player asked not to see.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useFxCalm } from '../FxMotionContext';
import type { Pt, Rect } from '../geometry';
import { DIM_OUT, LIGHT_REACH, REST, type CameraPose, type Light, type Shake, cameraPose, dimAt, shakeFor } from './camera';
import { type Bounds, boundsOf, paint } from './draw';
import { EASY_FRAME, STALL, type Camera, type Ent, type World, advance, createWorld, overworked, relief, seatCamera, strained } from './sim';

/** A cue this late was booked for a frame that never came (a hidden tab
 *  stalls the loop) — playing it now would be a burst out of nowhere. */
const STALE_MS = 400;
/** How many backing pixels the canvas has to a CSS pixel, at most: the full
 *  count on a big screen, fewer on a small one — and one, on either, once the
 *  frames have been coming slowly (`overworked`). The stage is mostly glow,
 *  which is soft anyway; the pixels are what a slow machine pays for. */
const SHARP = { wide: 2, small: 1.5, lean: 1 } as const;

/** The FX layer's place in the screen: over the board and the hand, under
 *  the banners and the sheets. Inside it, the stage's canvas sits above every
 *  wash and sticker and below the numerals. */
const LAYER_Z = 86;
const STAGE_Z = 88;
/** The dimmer is a soft picture: painted small and stretched. It overhangs
 *  the screen so a shake never shows its edge. */
const DIM_SCALE = 1 / 8;
const DIM_BLEED = 48;
const DIM_INK = '#07060d';
/** What the camera moves besides the FX layer: the table itself. */
const TABLE = '[data-fx-table], [data-sheet]';

interface Cue { due: number; fn: () => void; dead: boolean }
interface Spot { lights: Light[]; strength: number; start: number; end: number }

class FxStageEngine {
  readonly world: World = createWorld();
  /** The share of each burst the screen asks for (less on a small one). */
  private base = 1;
  /** How hard the frames are to make, as a running mean of their times (ms). */
  private strain = EASY_FRAME;
  private cues: Cue[] = [];
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private dimmer: HTMLCanvasElement | null = null;
  private layer: HTMLElement | null = null;
  private cam: Camera = seatCamera({ x: 0, y: 0 });
  /** The middle of the table: where the camera looks, and punches in on. */
  private focus: Pt = { x: 0, y: 0 };
  private raf = 0;
  /** A frame is running now. */
  private running = false;
  private last = 0;
  /** What the last frame drew over (CSS px) — all the next one has to clear. */
  private painted: Bounds | null = null;
  private aimed = false;
  private shakes: Shake[] = [];
  /** Where the camera has the table now. */
  private posed: CameraPose = REST;
  /** The table, and where it sat before the camera moved it. */
  private table: { el: HTMLElement; left: number; top: number } | null = null;
  private heldUntil = 0;
  private spotlit: Spot | null = null;
  private dimShown = 0;
  /** The frames were coming too slowly for the full canvas: it is drawn at
   *  one backing pixel to the CSS pixel from then on. */
  private lean = false;

  /** Thins bursts: on a small screen, and on any screen while the frames are
   *  coming slowly — the stage sheds its own load rather than fall behind.
   *  Emitters read it through `add`'s caller. */
  get density(): number {
    return this.base * relief(this.strain);
  }

  set density(share: number) {
    const was = this.base;
    this.base = share;
    if ((was < 1) !== (share < 1)) this.resize();
  }

  attach(canvas: HTMLCanvasElement | null, dimmer: HTMLCanvasElement | null = null, layer: HTMLElement | null = null): void {
    this.canvas = canvas;
    this.ctx = canvas?.getContext('2d') ?? null;
    this.dimmer = dimmer;
    this.layer = layer;
    if (canvas) this.resize();
  }

  /** Match the backing store to the viewport. */
  resize = (): void => {
    const c = this.canvas;
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, this.lean ? SHARP.lean : this.base < 1 ? SHARP.small : SHARP.wide);
    const w = window.innerWidth;
    const h = window.innerHeight;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!this.aimed) this.aim({ x: w / 2, y: h / 2 });
    this.painted = null;   // resizing the backing store wiped it
    if (this.dimmer) {
      this.dimmer.width = Math.ceil((w + DIM_BLEED * 2) * DIM_SCALE);
      this.dimmer.height = Math.ceil((h + DIM_BLEED * 2) * DIM_SCALE);
      this.paintDimmer();
    }
  };

  private aim(p: Pt): void {
    this.focus = p;
    this.cam = seatCamera(p);
  }

  /** Aim the camera at `p` — the middle of the table, wherever the board
   *  sits in the viewport. It hangs over the player's seat, below that point,
   *  so what flies up climbs the screen (sim.ts `seatCamera`). */
  lookAt(p: Pt): void {
    this.aimed = true;
    this.aim(p);
  }

  /** Run `fn` in `delayMs`, on the frame loop's clock. Returns a cancel. */
  cue(delayMs: number, fn: () => void): () => void {
    const cue: Cue = { due: performance.now() + Math.max(0, delayMs), fn, dead: false };
    this.cues.push(cue);
    this.wake();
    return () => { cue.dead = true; };
  }

  add(ents: Ent[]): void {
    for (const e of ents) this.world.ents.push(e);
    this.wake();
  }

  /** Shake the table for a blow of `strength` 0..1, and punch in on it. */
  shake(strength: number): void {
    const now = performance.now();
    this.shakes.push(shakeFor(strength, now, now / 97));
    this.wake();
  }

  /** A box measured on the screen just now, as it stands when the camera is
   *  at rest. The FX layer moves with the table, so what is anchored to a card
   *  must be anchored to where the card rests, not to where a shake has it. */
  steady(rect: Rect): Rect {
    const p = this.posed;
    if (p.x === 0 && p.y === 0 && p.scale === 1) return rect;
    return {
      left: this.focus.x + (rect.left - p.x - this.focus.x) / p.scale,
      top: this.focus.y + (rect.top - p.y - this.focus.y) / p.scale,
      width: rect.width / p.scale,
      height: rect.height / p.scale,
    };
  }

  /** Hold the world still for `ms` — the frozen frame at a heavy impact. The
   *  camera and the cards keep moving; what is in the air hangs there. */
  hold(ms: number): void {
    this.heldUntil = Math.max(this.heldUntil, performance.now() + ms);
    this.wake();
  }

  /** Dim the scene to `strength` 0..1 for `ms`, but for a pool of light round
   *  each of `lights`. A second call while one is up adds its lights and
   *  keeps whichever is darker and longer. */
  spot(lights: Light[], strength: number, ms: number): void {
    const now = performance.now();
    const live = this.spotlit && now < this.spotlit.end + DIM_OUT ? this.spotlit : null;
    this.spotlit = live
      ? { lights: [...live.lights, ...lights], strength: Math.max(live.strength, strength), start: live.start, end: Math.max(live.end, now + ms) }
      : { lights, strength, start: now, end: now + ms };
    this.paintDimmer();
    this.wake();
  }

  /** Let the scene's light back up now — the attack was skipped. */
  unspot(): void {
    if (this.spotlit) this.spotlit.end = Math.min(this.spotlit.end, performance.now());
  }

  /** Drop everything — the stage is going away. */
  dispose(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.cues = [];
    this.world.ents = [];
    this.shakes = [];
    this.spotlit = null;
    this.pose(0, 0, 1);
    this.showDim(0);
    this.clear();
  }

  /** Book the next frame, unless one is booked — or one is running: that one
   *  books the next as it finishes. (A cue fired inside a frame adds to the
   *  world and wakes the stage; were that to book a frame of its own, it
   *  would start a second loop beside the first, and every cue fired after it
   *  another, each repainting the whole stage every frame.) */
  private wake(): void {
    if (!this.raf && !this.running) this.raf = requestAnimationFrame(this.frame);
  }

  private clear(): void {
    const b = this.painted;
    if (this.ctx && b) this.ctx.clearRect(b.x0 - 2, b.y0 - 2, b.x1 - b.x0 + 4, b.y1 - b.y0 + 4);
    this.painted = null;
  }

  /** The dark, with a hole of light at each lit card. */
  private paintDimmer(): void {
    const c = this.dimmer;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = DIM_INK;
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'destination-out';
    for (const l of this.spotlit?.lights ?? []) {
      // A unit circle of light, stretched to the pool's ellipse: clear to its
      // rim, then falling away slowly — a glow round the card, not a porthole.
      g.save();
      g.translate((l.x + DIM_BLEED) * DIM_SCALE, (l.y + DIM_BLEED) * DIM_SCALE);
      g.scale(l.rx * DIM_SCALE, l.ry * DIM_SCALE);
      const hole = g.createRadialGradient(0, 0, 0, 0, 0, LIGHT_REACH);
      hole.addColorStop(0, 'rgba(0, 0, 0, 1)');
      hole.addColorStop(1 / LIGHT_REACH, 'rgba(0, 0, 0, 0.96)');
      hole.addColorStop(0.62, 'rgba(0, 0, 0, 0.5)');
      hole.addColorStop(0.82, 'rgba(0, 0, 0, 0.16)');
      hole.addColorStop(1, 'rgba(0, 0, 0, 0)');
      g.fillStyle = hole;
      g.fillRect(-LIGHT_REACH, -LIGHT_REACH, LIGHT_REACH * 2, LIGHT_REACH * 2);
      g.restore();
    }
  }

  private showDim(v: number): void {
    if (Math.abs(v - this.dimShown) < 0.004 && (v > 0) === (this.dimShown > 0)) return;
    this.dimShown = v;
    if (this.dimmer) this.dimmer.style.opacity = v <= 0 ? '0' : v.toFixed(3);
  }

  /** Move the table and the FX layer together. */
  private pose(x: number, y: number, scale: number): void {
    const still = x === 0 && y === 0 && scale === 1;
    this.posed = still ? REST : { x, y, scale };
    if (!still && !this.table) {
      const el = document.querySelector<HTMLElement>(TABLE);
      if (el) {
        const r = el.getBoundingClientRect();
        this.table = { el, left: r.left, top: r.top };
      }
    }
    const move = still ? '' : `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${scale.toFixed(4)})`;
    if (this.layer) {
      this.layer.style.transformOrigin = still ? '' : `${this.focus.x}px ${this.focus.y}px`;
      this.layer.style.transform = move;
    }
    if (this.table) {
      const t = this.table;
      t.el.style.transformOrigin = still ? '' : `${this.focus.x - t.left}px ${this.focus.y - t.top}px`;
      t.el.style.transform = move;
      if (still) this.table = null;
    }
  }

  private frame = (t: number): void => {
    this.raf = 0;
    this.running = true;
    let alive = false;
    try {
      alive = this.tick(t);
    } finally {
      this.running = false;
    }
    if (alive) this.raf = requestAnimationFrame(this.frame);
  };

  /** One frame: fire the cues that are due, step and paint the world, move
   *  the camera, light the scene. True while there is more to come. */
  private tick(t: number): boolean {
    const dt = this.last ? (t - this.last) / 1000 : 0;
    this.last = t;
    if (dt > 0 && dt < STALL) this.strain = strained(this.strain, dt * 1000);
    if (this.cues.length) {
      const due = this.cues.filter((c) => c.due <= t);
      if (due.length) {
        this.cues = this.cues.filter((c) => c.due > t);
        for (const c of due) if (!c.dead && t - c.due < STALE_MS) c.fn();
      }
    }
    // Falling behind with things in the air: give up the canvas's extra
    // pixels, for good. (Resizing wipes it; this frame paints it again.)
    if (!this.lean && this.world.ents.length && overworked(this.strain)) {
      this.lean = true;
      this.resize();
    }
    // A held frame: the clock runs, the world does not.
    if (t >= this.heldUntil) advance(this.world, dt);
    this.clear();
    if (this.ctx && this.world.ents.length) {
      paint(this.ctx, this.world, this.cam);
      this.painted = boundsOf(this.world, this.cam);
    }
    if (this.shakes.length) {
      this.shakes = this.shakes.filter((s) => t < s.t0 + s.dur);
      const p = cameraPose(this.shakes, t);
      this.pose(p.x, p.y, p.scale);
    }
    let dimming = false;
    if (this.spotlit) {
      const s = this.spotlit;
      this.showDim(dimAt(s.strength, s.start, s.end, t));
      dimming = t < s.end + DIM_OUT;
      if (!dimming) { this.spotlit = null; this.showDim(0); }
    }
    if (this.world.ents.length || this.shakes.length || dimming || t < this.heldUntil || this.cues.some((c) => !c.dead)) return true;
    this.cues = [];
    this.last = 0;
    return false;
  }
}

const FxStageContext = createContext<FxStageEngine | null>(null);
/** The element everything the FX layer prints is mounted on: it moves with
 *  the table when the camera does. Null where no stage is mounted. */
const FxLayerContext = createContext<HTMLElement | null>(null);

/** Mounts the stage — the FX layer with its dimmer and its canvas — and hands
 *  its engine to everything beneath. The canvas sits above the washes and
 *  stickers and below the amounts, so a spark never hides a number. */
export function FxStageProvider({ children, density = 1 }: { children: ReactNode; density?: number }) {
  const engine = useMemo(() => new FxStageEngine(), []);
  const ref = useRef<HTMLCanvasElement>(null);
  const dimRef = useRef<HTMLCanvasElement>(null);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  useEffect(() => { engine.density = density; }, [engine, density]);
  useEffect(() => {
    if (!layer) return;
    engine.attach(ref.current, dimRef.current, layer);
    window.addEventListener('resize', engine.resize);
    return () => {
      window.removeEventListener('resize', engine.resize);
      engine.dispose();
      engine.attach(null);
    };
  }, [engine, layer]);
  return (
    <FxStageContext.Provider value={engine}>
      <FxLayerContext.Provider value={layer}>
        {children}
        <div ref={setLayer} data-fx-layer style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: LAYER_Z }}>
          <canvas
            ref={dimRef}
            aria-hidden
            data-fx-dim
            style={{
              position: 'absolute', left: -DIM_BLEED, top: -DIM_BLEED,
              width: `calc(100% + ${DIM_BLEED * 2}px)`, height: `calc(100% + ${DIM_BLEED * 2}px)`,
              opacity: 0, pointerEvents: 'none',
            }}
          />
          <canvas
            ref={ref}
            aria-hidden
            data-fx-stage
            style={{ position: 'absolute', left: 0, top: 0, width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: STAGE_Z }}
          />
        </div>
      </FxLayerContext.Provider>
    </FxStageContext.Provider>
  );
}

/** Mounts its children on the FX layer, so they move with the table when the
 *  camera shakes; in place where no stage is mounted. */
export function OnFxLayer({ children }: { children: ReactNode }) {
  const layer = useContext(FxLayerContext);
  return layer ? createPortal(children, layer) : <>{children}</>;
}

/** The stage's engine, or null when nothing mounted one. */
export function useStageEngine(): FxStageEngine | null {
  return useContext(FxStageContext);
}

interface StageScope {
  /** Book `fn` for `ms` after this component mounted. */
  at(ms: number, fn: (stage: FxStageEngine) => void): void;
}

/** Book stage cues for the life of the calling component. `setup` runs once
 *  on mount; every cue it books is cancelled on unmount. Books nothing under
 *  calm motion or without a stage. */
export function useStage(setup: (scope: StageScope) => void): void {
  const engine = useContext(FxStageContext);
  const calm = useFxCalm();
  useEffect(() => {
    if (!engine || calm) return;
    const cancels: (() => void)[] = [];
    setup({ at: (ms, fn) => { cancels.push(engine.cue(ms, () => fn(engine))); } });
    return () => cancels.forEach((c) => c());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, calm]);
}
