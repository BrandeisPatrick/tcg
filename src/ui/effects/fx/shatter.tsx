/**
 * The print breaks. Two effects here take the card itself apart rather than
 * drawing damage over it: a kill shatters it (ShatterPieces), and a pure hit
 * tears it in two for a moment (TearHalves). Both work on still clones of
 * the live tile, clipped to their piece and moved in 3D.
 *
 * On a kill the card comes apart — not a drawing of
 * a crack over it. `planShatter` (shatterPlan.ts) cuts the card's rect into
 * shards along cracks radiating from the impact point; `ShatterPieces`
 * clones the live tile once per shard, clips each clone to its shard, and
 * throws the shards off the table: outward from the impact, up toward the
 * viewer, tumbling, then falling away. Underneath, a dark backing stands in
 * for the emptied frame until the tile has taken on its corpse look.
 *
 * The shards tile the rect exactly, so the instant before they move the
 * clones are indistinguishable from the tile they cover.
 *
 * A piece of the card is a solid thing: `CardPiece` gives the clone a depth
 * (card stock behind the print, a paper back) so a shard that turns shows
 * its edge and then its back, darkens as it tips from the light, and drops
 * its shadow on the table as it comes up off it.
 */
import { useCallback } from 'react';
import { motion } from 'framer-motion';
import type { CSSProperties, ReactNode } from 'react';
import { poster } from '../../poster';
import { FX_INK } from './fxCatalog';
import { useFxCalm } from './FxMotionContext';
import { type Pt, type Rect, seeded } from './geometry';
import { EASE_OUT, Fixed, sec } from './primitives';
import { planShatter } from './shatterPlan';
import { useStageEngine } from './stage/FxStage';

/** A still copy of the live tile, laid out at its own size and scaled to the
 *  rect it was measured at (the board is fit-scaled; the rect is not). */
function cloneTile(source: HTMLElement, rect: Rect): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement;
  const w = source.offsetWidth || rect.width;
  const h = source.offsetHeight || rect.height;
  clone.setAttribute('aria-hidden', 'true');
  clone.removeAttribute('aria-label');
  clone.tabIndex = -1;
  Object.assign(clone.style, {
    position: 'absolute', left: '0', top: '0', width: `${w}px`, height: `${h}px`, margin: '0',
    transformOrigin: '0 0', transform: `scale(${rect.width / w}, ${rect.height / h})`,
    boxShadow: 'none', pointerEvents: 'none',
  });
  // The portraits are lazy, async-decoded images: a clone must paint on its
  // first frame or the shards would fly off blank.
  clone.querySelectorAll('img').forEach((img) => { img.loading = 'eager'; img.decoding = 'sync'; });
  return clone;
}

/** How thick a card is, in px of depth, and the CSS variable a piece's
 *  layers read their opacity from (a 3D piece cannot fade as one: opacity on
 *  the piece itself would flatten it). */
const CARD_DEPTH = 7;
const PIECE_ALPHA = '--fx-piece';

const layer: CSSProperties = { position: 'absolute', inset: 0, opacity: `var(${PIECE_ALPHA}, 1)` };

/** A flat cut-out of the piece's outline, `z` px behind the print. Drawn as
 *  its own little picture rather than a clipped box, so the compositor moves a
 *  finished bitmap instead of masking a layer every frame. */
function Cutout({ outline, width, height, z, fill, stroke }: { outline: string; width: number; height: number; z: number; fill: string; stroke?: string }) {
  return (
    <svg aria-hidden width={width} height={height} style={{ ...layer, overflow: 'visible', transform: `translateZ(${z.toFixed(2)}px)` }}>
      <polygon points={outline} fill={fill} stroke={stroke} strokeWidth={stroke ? 1.5 : undefined} strokeLinejoin="round" />
    </svg>
  );
}

/** The box a piece of the card fills: its outline's bounds, a little proud
 *  for the keyline, and the outline again in that box's own pixels. Every
 *  layer of a piece is this size — a sixteenth of a card, not a card — which
 *  is what keeps a card in pieces as cheap to move as a card whole. */
interface PieceBox { left: number; top: number; width: number; height: number; local: Pt[] }

function pieceBox(poly: Pt[], pad = 2): PieceBox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  const left = Math.floor(x0) - pad;
  const top = Math.floor(y0) - pad;
  return {
    left, top, width: Math.ceil(x1) + pad - left, height: Math.ceil(y1) + pad - top,
    local: poly.map((p) => ({ x: p.x - left, y: p.y - top })),
  };
}

/** One piece of the card, in its own `box`, with its depth: the paper back
 *  furthest from the viewer, the stock of its edge between, and the print —
 *  the live clone mounted by `mount`, laid out at the size of the whole `card`
 *  and shifted so the piece's part of it shows — on top. The parent keeps
 *  these in one 3D space (`transform-style: preserve-3d`), so turning the
 *  piece shows the edge and, past a quarter turn, the back. Only the print is
 *  clipped; it does not move within the piece, so it is cut once. */
function CardPiece({ box, card, mount, shade, lean = false }: {
  box: PieceBox; card: Rect; mount: (node: HTMLDivElement | null) => void; shade?: ReactNode;
  /** A small screen: the back and the print only, without the stock between. */
  lean?: boolean;
}) {
  const outline = box.local.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const clip = `polygon(${box.local.map((p) => `${p.x.toFixed(1)}px ${p.y.toFixed(1)}px`).join(', ')})`;
  return (
    <>
      <Cutout outline={outline} width={box.width} height={box.height} z={-CARD_DEPTH} fill={poster.paper} stroke={poster.ink} />
      {(lean ? [0.5] : [0.75, 0.5, 0.25]).map((f) => (
        <Cutout key={f} outline={outline} width={box.width} height={box.height} z={-CARD_DEPTH * f} fill="#6d5a44" />
      ))}
      {/* The print is its own plane of the piece, and the cut is made inside
          that plane — a clip on the plane itself would have the compositor
          mask it afresh every frame it moves. */}
      <div style={layer}>
        <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', clipPath: clip, WebkitClipPath: clip }}>
          <div ref={mount} style={{ position: 'absolute', left: -box.left, top: -box.top, width: card.width, height: card.height }} />
        </div>
      </div>
      {/* The shade lies on the print and goes when the piece does. */}
      {shade && <div style={layer}>{shade}</div>}
    </>
  );
}

/** A cut-out of `poly` in one flat ink, filling its box — a shadow, a shade. */
function Silhouette({ poly, width, height, fill = '#000' }: { poly: Pt[]; width: number; height: number; fill?: string }) {
  return (
    <svg aria-hidden width={width} height={height} style={{ position: 'absolute', inset: 0, overflow: 'visible' }}>
      <polygon points={poly.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')} fill={fill} />
    </svg>
  );
}

/** The card's cracks racing out from the impact, then the card thrown apart
 *  along them. `at` is when the print breaks; the cracks lead it by `crack`. */
export function ShatterPieces({ rect, source, at, seed, crack = 180, hold = 1200, dir, z = 84 }: {
  rect: Rect;
  /** The live tile to cut up; without one only the cracks and backing draw. */
  source?: HTMLElement | null;
  at: number;
  seed: number;
  crack?: number;
  hold?: number;
  /** The killing blow's direction — the shards are thrown that way. */
  dir?: number;
  z?: number;
}) {
  const calm = useFxCalm();
  // The stage thins its bursts on a small screen; the card's pieces follow it.
  const lean = (useStageEngine()?.density ?? 1) < 1;
  const plan = planShatter(rect.width, rect.height, seed);
  const rng = seeded(seed + 101);
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (node && source && !node.firstChild) node.appendChild(cloneTile(source, rect));
  }, [source, rect]);
  const reach = Math.max(rect.width, rect.height);
  const fly = 760;
  const push = dir == null ? { x: 0, y: 0 } : { x: Math.cos(dir) * reach * 0.22, y: Math.sin(dir) * reach * 0.22 };

  return (
    <>
      {/* The cracks, drawn over the still-living print. */}
      <Fixed rect={rect} clip z={z}>
        <svg width={rect.width} height={rect.height} style={{ position: 'absolute', inset: 0 }}>
          {plan.cracks.map((d, i) => {
            const tr = { duration: sec(crack + 140), delay: sec(at - crack + (i % 4) * 14), times: [0, 0.55, 0.9, 1], ease: 'easeOut' as const };
            return (
              <g key={i}>
                <motion.path d={d} fill="none" stroke={poster.ink} strokeWidth={2.8} strokeLinejoin="round"
                  initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: [0, 1, 1, 1], opacity: [0, 1, 1, 0] }} transition={tr} />
                <motion.path d={d} fill="none" stroke={FX_INK.cream} strokeWidth={0.9} strokeLinejoin="round"
                  initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: [0, 1, 1, 1], opacity: [0, 0.9, 0.9, 0] }} transition={tr} />
              </g>
            );
          })}
        </svg>
      </Fixed>

      {/* The emptied frame — dark, lit wine from the impact — standing in
          until the tile underneath has turned. */}
      <Fixed rect={rect} clip z={z}>
        <motion.div
          data-fx-backing
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 1, 1, 0, 0] }}
          transition={{ duration: sec(hold), delay: sec(at), times: [0, 0.01, 0.5, 0.8, 1], ease: 'linear' }}
          style={{
            position: 'absolute', inset: 0,
            background: `radial-gradient(ellipse at ${plan.impact.x}px ${plan.impact.y}px, ${FX_INK.ko}, #1c1210 55%, #0c0a09 100%)`,
            boxShadow: 'inset 0 0 0 2px rgba(0, 0, 0, 0.6), inset 0 10px 26px rgba(0, 0, 0, 0.7)',
          }}
        />
      </Fixed>

      {/* The shards. Under calm motion the print does not fly: the backing
          and the K.O. sticker tell it. */}
      {source && !calm && (
        <Fixed rect={rect} z={z + 1}>
          {plan.shards.map((s, i) => {
            const ox = s.centroid.x - plan.impact.x;
            const oy = s.centroid.y - plan.impact.y;
            const d = Math.hypot(ox, oy) || 1;
            // Thrown out from the impact (and along the blow), up at the
            // viewer — which, from the seat, is also up the screen — then
            // down again as it falls away.
            const out = reach * (s.inner ? 0.55 + rng() * 0.5 : 0.3 + rng() * 0.4);
            const x = (ox / d) * out + push.x;
            const y = (oy / d) * out + push.y;
            const up = (s.inner ? 150 : 70) + rng() * 130;
            const fall = reach * (0.18 + rng() * 0.22);
            const rx = (rng() - 0.5) * (s.inner ? 320 : 170);
            const ry = (rng() - 0.5) * (s.inner ? 320 : 170);
            const rz = (rng() - 0.5) * 70;
            const delay = at + (s.inner ? 0 : 35) + rng() * 40;
            const climb = up * 0.55;
            const box = pieceBox(s.poly);
            const boxed: CSSProperties = {
              position: 'absolute', left: box.left, top: box.top, width: box.width, height: box.height,
              transformOrigin: `${(s.centroid.x - box.left).toFixed(1)}px ${(s.centroid.y - box.top).toFixed(1)}px`,
            };
            // How far the shard has tipped from the lamp by the end of its
            // flight — a face turned edge-on is in its own shade.
            const tipped = Math.min(0.6, (Math.abs(rx) + Math.abs(ry)) / 320);
            const flight = { duration: sec(fly), delay: sec(delay), times: [0, 0.45, 1], ease: EASE_OUT };
            const seen = { duration: sec(fly + 70), delay: sec(at), times: [0, 0.01, 0.62, 1], ease: 'linear' as const };
            return (
              <div key={i}>
                {/* Its shadow, left on the table: it slides out under the
                    shard and thins as the shard climbs away from it. */}
                <motion.div
                  aria-hidden
                  initial={{ x: 0, y: 0, opacity: 0, scale: 1 }}
                  animate={{ x: [0, x * 0.72 + up * 0.08, x + up * 0.03], y: [0, y * 0.72 + up * 0.2, y + fall * 0.6], scale: [1, 0.9, 0.78], opacity: [0, 0.26, 0] }}
                  transition={{ ...flight, opacity: { duration: sec(fly * 0.75), delay: sec(delay), times: [0, 0.3, 1], ease: 'linear' } }}
                  style={{ ...boxed, filter: lean ? undefined : 'blur(5px)' }}
                >
                  <Silhouette poly={box.local} width={box.width} height={box.height} />
                </motion.div>
                <motion.div
                  initial={{ x: 0, y: 0, z: 0, rotateX: 0, rotateY: 0, rotateZ: 0, [PIECE_ALPHA]: 0 }}
                  animate={{
                    x: [0, x * 0.72, x], y: [0, y * 0.72 - climb, y + fall - climb * 0.3], z: [0, up, up * 0.35],
                    rotateX: [0, rx * 0.6, rx], rotateY: [0, ry * 0.6, ry], rotateZ: [0, rz * 0.6, rz],
                    [PIECE_ALPHA]: [0, 1, 1, 0],
                  }}
                  // Every shard is in place the instant the backing appears (a
                  // delayed animation holds its first keyframe, so the clones
                  // stay unseen until then); each starts moving a beat later,
                  // the inner ones first.
                  transition={{ ...flight, [PIECE_ALPHA]: seen }}
                  style={{ ...boxed, transformPerspective: 900, transformStyle: 'preserve-3d' }}
                >
                  <CardPiece box={box} card={rect} mount={mount} lean={lean} shade={(
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: [0, tipped * 0.7, tipped] }}
                      transition={flight}
                      style={{ position: 'absolute', inset: 0 }}
                    >
                      <Silhouette poly={box.local} width={box.width} height={box.height} />
                    </motion.div>
                  )} />
                </motion.div>
              </div>
            );
          })}
        </Fixed>
      )}
    </>
  );
}

/** The print torn in two along `line` — a zigzag across the card, left edge
 *  to right, in the card's own pixels. Both halves are the card itself: they
 *  part, each curling up off the table along its torn edge, hang open over a
 *  dark gap for `open` ms, and close again. */
export function TearHalves({ rect, source, line, at, open = 460, z = 79, glow }: {
  rect: Rect; source?: HTMLElement | null; line: Pt[]; at: number; open?: number; z?: number;
  /** The light coming up through the cut; dark without one. */
  glow?: string;
}) {
  const calm = useFxCalm();
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (node && source && !node.firstChild) node.appendChild(cloneTile(source, rect));
  }, [source, rect]);
  if (!source || calm) return null;
  const w = rect.width;
  const h = rect.height;
  // Each half hinges on its own outer edge, which is also its box's.
  const halves = [
    { box: pieceBox([{ x: 0, y: 0 }, { x: w, y: 0 }, ...[...line].reverse()], 0), origin: '50% 0%', y: -h * 0.05, tip: 24, shade: 0.16 },
    { box: pieceBox([...line, { x: w, y: h }, { x: 0, y: h }], 0), origin: '50% 100%', y: h * 0.05, tip: -24, shade: 0.34 },
  ];
  const tr = { duration: sec(open), delay: sec(at) };
  return (
    <>
      <Fixed rect={rect} clip z={z}>
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 1, 1, 0] }}
          transition={{ ...tr, times: [0, 0.02, 0.96, 1], ease: 'linear' }}
          style={{
            position: 'absolute', inset: 0,
            background: glow
              ? `radial-gradient(ellipse 85% 26% at 50% ${(line[Math.floor(line.length / 2)].y).toFixed(0)}px, #ffffff, ${glow} 45%, #06100f 100%)`
              : '#0b0908',
          }}
        />
      </Fixed>
      <Fixed rect={rect} z={z}>
        {halves.map((half, i) => (
          <motion.div
            key={i}
            initial={{ y: 0, rotateX: 0, [PIECE_ALPHA]: 0 }}
            animate={{ y: [0, half.y, half.y, 0], rotateX: [0, half.tip, half.tip, 0], [PIECE_ALPHA]: [0, 1, 1, 0] }}
            transition={{ ...tr, times: [0, 0.2, 0.7, 1], ease: EASE_OUT, [PIECE_ALPHA]: { ...tr, times: [0, 0.02, 0.96, 1], ease: 'linear' } }}
            style={{
              position: 'absolute', left: half.box.left, top: half.box.top, width: half.box.width, height: half.box.height,
              transformOrigin: half.origin, transformPerspective: 620, transformStyle: 'preserve-3d',
            }}
          >
            {/* The torn edge is the one that comes up, showing the card's
                thickness. The upper half tips its face to the lamp and
                brightens; the lower tips away and falls into shade. */}
            <CardPiece box={half.box} card={rect} mount={mount} shade={(
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: [0, half.shade, half.shade, 0] }}
                transition={{ ...tr, times: [0, 0.2, 0.7, 1], ease: EASE_OUT }}
                style={{ position: 'absolute', inset: 0 }}
              >
                <Silhouette poly={half.box.local} width={half.box.width} height={half.box.height} fill={i ? '#000' : '#fff'} />
              </motion.div>
            )} />
          </motion.div>
        ))}
      </Fixed>
    </>
  );
}
