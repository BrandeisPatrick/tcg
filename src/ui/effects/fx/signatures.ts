/**
 * Signature moves — the casts that look like nothing else. Most moves take
 * their look from what they do (a spirit hit bursts, a heal rises, a bolt
 * carries a skill to its target); the ones named here bring their own:
 *
 *   bomb         something lobbed high over the table — a ball of essence, a
 *                frost grenade, a vacuum grenade, a flask of fire — that comes
 *                down on its target and goes off there
 *   singularity  a black hole opened over the enemy line: it hangs there
 *                swallowing, drags the cards toward it, and collapses into the
 *                blast that is the damage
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
    /** What flies: a ball of plasma, or a thing — a grenade's shell, a chunk of ice. */
    head: 'plasma' | 'ball' | 'crystal';
    /** The shell's own colour, for a thing. */
    shell?: string;
  }
  | { kind: 'singularity'; color: string; hot: string }
  | { kind: 'knife'; color: string; hot: string };

const SIGNATURES: Record<string, Signature> = {
  // Lady Geist — Essence Bomb: a ball of her essence, paid for in her own blood.
  hero_lady_geist: { kind: 'bomb', flavor: 'essence', color: '#9a52ff', hot: '#ff8ae0', head: 'plasma' },
  // Kelvin — Frost Grenade.
  hero_kelvin: { kind: 'bomb', flavor: 'frost', color: '#7af1ff', hot: '#ffffff', head: 'crystal', shell: '#d6f8ff' },
  // Vortex Web — the vacuum grenade that pulls a hero in.
  vortex_web: { kind: 'bomb', flavor: 'vortex', color: '#a77bff', hot: '#efe4ff', head: 'ball', shell: '#3b3550' },
  // Alchemical Fire — a flask of it, at every enemy.
  alchemical_fire: { kind: 'bomb', flavor: 'fire', color: '#ff5a14', hot: '#ffd04a', head: 'ball', shell: '#7a4a2a' },
  // Dynamo — Singularity.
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
/** How long a vacuum grenade sucks the air in after it lands, before it pops. */
export const VORTEX_PULL = 260;
/** Where a bomb's thrower sees to itself (Kelvin's grenade heals him) — once
 *  it has gone off, not while it is still in the air: ms after the cast lead. */
export const AFTER_BLAST = 220;

/** How much longer than a plain cast's bolt a signature takes to land on its
 *  targets, ms: a lob is slower than a bolt, and a black hole needs its time
 *  to swallow before it lets go. */
export function signatureLead(sig: Signature | null): number {
  if (!sig) return 0;
  if (sig.kind === 'singularity') return 1200;
  // A thrown knife is as quick as a bolt.
  if (sig.kind === 'knife') return 0;
  return sig.flavor === 'vortex' ? 300 + VORTEX_PULL : 300;
}
