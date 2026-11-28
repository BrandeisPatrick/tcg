/**
 * Signature moves — the casts that look like nothing else. Most moves take
 * their look from what they do (a spirit hit bursts, a heal rises, a bolt
 * carries a skill to its target); the ones named here bring their own:
 *
 *   bomb         something lobbed high over the table — a glob of blood, a
 *                frost grenade, a vacuum grenade, a flask of fire — that comes
 *                down on its target and goes off there (a glob of essence
 *                lies armed a beat first)
 *   singularity  Dynamo's globe of stars opened over the enemy line: it hangs
 *                there swallowing, lifts the cards toward it, and falls in on
 *                itself into the blast that is the damage
 *   knife        Shiv's serrated knife, thrown flat and fast and spinning; it
 *                stands in the card a moment, in the cut its Bleed runs from
 *
 * Keyed by the card a cast names (`CastFx.cardId`): a hero's for its skill
 * (every hero has one), an ultimate's own, an item's. Pure, so the timeline
 * can read how much longer a signature needs before its effect lands.
 */
import type { CastFx } from '@/engine/types';

export type BombFlavor = 'essence' | 'frost' | 'vortex' | 'fire';

export type Signature =
  | {
    kind: 'bomb';
    flavor: BombFlavor;
    /** The light it gives off, and its white-hot heart. */
    color: string; hot: string;
    /** What flies: a ball of plasma, a glob of blood, or a thing — a
     *  grenade's shell, a pineapple grenade, a flask, a chunk of ice. */
    head: 'plasma' | 'ball' | 'crystal' | 'grenade' | 'flask' | 'glob';
    /** The shell's own colour, for a thing. */
    shell?: string;
    /** ms it lies armed where it lands before it goes off (Essence Bomb's arm
     *  time); none for a bomb that goes off as it lands. */
    arm?: number;
  }
  | { kind: 'singularity'; color: string; hot: string }
  | { kind: 'knife'; color: string; hot: string };

/** How long Essence Bomb lies armed on its target before it bursts, ms. */
export const ESSENCE_ARM = 280;

const SIGNATURES: Record<string, Signature> = {
  // Lady Geist — Essence Bomb: a glob of her own blood (the ability's icon is
  // a heavy drop of it, falling), which lies armed a beat where it lands.
  hero_lady_geist: { kind: 'bomb', flavor: 'essence', color: '#8e0b1f', hot: '#ff6f6a', head: 'glob', arm: ESSENCE_ARM },
  // Kelvin — Frost Grenade: a pineapple grenade stamped with a snowflake.
  hero_kelvin: { kind: 'bomb', flavor: 'frost', color: '#7af1ff', hot: '#ffffff', head: 'grenade', shell: '#6cc0e2' },
  // Vortex Web — the vacuum grenade that pulls a hero in. Periwinkle on deep
  // indigo, the item's own art (public/spells/vortex_web.webp).
  vortex_web: { kind: 'bomb', flavor: 'vortex', color: '#8f9dff', hot: '#eef0ff', head: 'ball', shell: '#2c2766' },
  // Alchemical Fire — a flask of pink glass, at every enemy, burning violet
  // to pink as the item's art does.
  alchemical_fire: { kind: 'bomb', flavor: 'fire', color: '#8f45f5', hot: '#ffbdec', head: 'flask', shell: '#efbcb4' },
  // Dynamo — Singularity: what is in his dome, a night of amber stars.
  ult_dynamo: { kind: 'singularity', color: '#ffb347', hot: '#fff1c4' },
  // Shiv — Serrated Knives: the knife itself, thrown.
  hero_shiv: { kind: 'knife', color: '#ff7a3d', hot: '#ffe1c8' },
};

export function signatureOf(cast: CastFx | null | undefined): Signature | null {
  if (!cast || cast.castKind === 'equip') return null;
  return SIGNATURES[cast.cardId] ?? null;
}

/** How long a bomb is in the air, ms. */
export const LOB_FLIGHT = 620;
/** How long a vacuum grenade takes from landing to its blow: it sucks the air
 *  in for `VORTEX_SUCK`, pops into its web, and the web winds itself tight
 *  round the hero for the rest — the blow is the web pulled tight. */
export const VORTEX_PULL = 540;
export const VORTEX_SUCK = 200;
/** Where a bomb's thrower sees to itself (Kelvin's grenade heals him) — once
 *  it has gone off, not while it is still in the air: ms after the cast lead. */
export const AFTER_BLAST = 220;

/** How much longer than a plain cast's bolt a signature takes to land on its
 *  targets, ms: a lob is slower than a bolt, an armed bomb lies a beat where
 *  it lands, and a black hole needs its time to swallow before it lets go. */
export function signatureLead(sig: Signature | null): number {
  if (!sig) return 0;
  if (sig.kind === 'singularity') return 1200;
  // A thrown knife is as quick as a bolt.
  if (sig.kind === 'knife') return 0;
  if (sig.arm) return 300 + sig.arm;
  return sig.flavor === 'vortex' ? 300 + VORTEX_PULL : 300;
}
