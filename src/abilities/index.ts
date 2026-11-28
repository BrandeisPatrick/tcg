import type { GameState, CardInstance, DamageType, PlayerID, StatusId } from '@/engine/types';
import { CARDS_BY_ID, cardName } from '@/cards';
import { CC_STATUSES, DEBUFF_IDS, STATUSES_BY_ID } from '@/statuses';
import { counterspellStops, damageUnit, healUnit } from '@/engine/damage';
import { bounceToHand, raiseUnit, resolve, rideOn } from '@/engine/death';
import { addStatus, cleanseDebuffs, grantExtraAttacks } from '@/engine/statusOps';
import {
  abilityAim, attackPower, effectiveAtk, findCardOnBoard, freeBenchSlot, heroData, isBlocked, isBoss, isRespawning, isUntargetable, itemResist, liveBoardCards,
  otherPlayer, effectiveSpirit, isUnit, resolveSkill, seatOf, slottedHeroes, stepInCandidates, ultimateCard, wornItems, type TargetFilter,
} from '@/engine/query';
import { CHEAT_DEATH_WAIT, COUNTERSPELL_HEAL, COUNTERSPELL_TURNS, DJINN_CAP, FLIGHT_TURNS, SKILL_SPIRIT_RATE, TOXIN_BURST, TOXIN_CAP } from '@/engine/constants';
import { pullToActive, swapIntoActive } from '@/engine/actions/board';
import { pushLog } from '@/engine/log';
import { getAbility, registerAbilities } from '@/engine/registry';
import { fireTriggers } from '@/engine/triggers';
import { withCast, currentCast } from '@/engine/castContext';
import { boardNeighbours, expandSkillHit } from '@/engine/expansion';
import { pushFx } from '@/engine/fx';
import { deckHasHero, drawCards, drawHeroes, millDeck, nextRandom, oweDiscard, raiseIntoDeck } from '@/engine/deck';
import { GHOUL, GRAVESTONE } from '@/cards/units';

export type { TargetFilter };
export { getAbility };

// An EffectFn mutates G. It receives the source card (if any), the target (if any),
// and a params bag from the ability/card definition.
export type EffectFn = (
  G: GameState,
  ctx: { movingPlayer: PlayerID },
  args: { source?: CardInstance; target?: CardInstance; params?: Record<string, any> },
) => void;

export interface AbilityDef {
  id: string;
  trigger:
    | 'onPlay'
    | 'startOfTurn'
    | 'endOfTurn'
    | 'onAttack'
    | 'onDeath'
    | 'activate'
    | 'ongoing'
    // Equipment-only reactive triggers — fired by the engine, not the player.
    // The bearer carries the equipment; the helper passes `source: bearer` and
    // `target: the other unit involved` (the damaged enemy, the CC inflicter, etc.).
    | 'onBearerSkillDamage'    // bearer's skill landed damage on target
    | 'onBearerCCSuffered'     // bearer just gained Stun/Silence/Disarm/Sleep
    | 'onBearerSkillUsed'      // bearer used their skill (after run)
    | 'onBearerUltCast'        // bearer (or any ally hero) cast an ultimate
    | 'onBearerDamagedByBullet' // bearer just took bullet (attack-type) damage
    | 'onBearerDamagedBySpirit' // bearer just took spirit damage
    // bearer just took the Active slot by a move its player chose: a Retreat or
    // a card's swap (Rescue Beam, Traveler) — never
    // a promotion off a fallen Active, nor a drag to the front by the rival.
    | 'onBearerStepIn'
    // the bearer's skill, ultimate or spell just healed a unit (itself too):
    // `target` is the one healed, `amount` what it got. Never on regen, lifesteal
    // or a worn item's heal, as Deadlock's Healing Tempo says.
    | 'onBearerHeals'
    // A hero's passive: an enemy hero was knocked out while the bearer stood in
    // its side's Active slot (Drifter's Bloodscent). `target` is the fallen hero.
    | 'onRivalFall'
    // The bearer is falling: its HP has hit 0 and the knockout has not happened
    // yet. Only an `optional` trigger listens for it (Victor's Shocking
    // Reanimation): the prompt asks, and a yes may stand the hero back up.
    | 'onFall';
  /** A "may": an optional trigger. At its moment (`trigger`) the engine does
   *  not run it but asks its player whether to (the trigger prompt system,
   *  engine/prompts.ts), on either player's turn — and only when it can be
   *  used then: its level and its wait (or its charge). A kit ability (a
   *  skill or an ultimate) waits after, as from its button; it cannot be
   *  used from the button at all. The card declares
   *  this and its `run` (the effect, with `source` the hero and `target` the
   *  hero the moment is about); the asking is the system's. */
  optional?: true;
  target: TargetFilter;
  prompt?: string;
  /** A hero skill's or passive's display name ("Frost Grenade"), printed on
   *  the card, the hero sheet and the skill flash. Spells, gear and ultimates
   *  are named by their card. */
  name?: string;
  /** A hero skill's or passive's card text: the mechanical sentence the hero
   *  card prints for it. Spells, gear and ultimates print their own card text. */
  text?: string;
  /** A hero skill only: own turns before it may be used again — 1 is every
   *  turn; absent reads as SKILL_COOLDOWN (3). Counted in
   *  `CardInstance.cooldowns`, ticked at the start of the owner's turn
   *  (docs/stats-model.md §1). An ultimate's is its size's (`ULT_WAIT`). */
  cooldown?: number;
  /** A hero skill only: the uses it holds (a charged skill; absent, one). A
   *  use spends a charge, and the skill's wait brings them back one at a
   *  time, so two charges are two turns running and then the usual pace. The
   *  ones that have them are skills Deadlock gives charges: Serrated Knives
   *  and Frost Grenade hold two there from the start, and Assassinate two
   *  (Lightning Ball and Kinetic Pulse, which had them from their first
   *  upgrade, left the roster on 2026-11-15 and 2026-11-16). */
  charges?: number;
  /** The souls an optional trigger costs to use. No kit ability has a price
   *  since 2026-11-15 (skills and ultimates cost no souls); the field stays
   *  for a card that might. `kitCost` (engine/query.ts) reads it. */
  souls?: number;
  /** What the ability is aimed at when that depends on the board rather than
   *  being fixed (`target`): the filter (and whether the caster is left out)
   *  for `hero` of `pid` now, or null when it cannot be aimed at all (Traveler
   *  away from the Active slot; Audience Participation, which aims as the
   *  ultimate it copies does, with nothing to copy). `abilityAim`
   *  (engine/query.ts) is the one reading of it. */
  aim?: (G: GameState, pid: PlayerID, hero: CardInstance) => { target: TargetFilter; excludeSelf?: boolean } | null;
  /** A hero skill only: HP the caster pays to use it. The skill is blocked
   *  unless the caster has MORE than this (`skillBlocked`'s 'hp'), and the
   *  payment comes straight off its HP before the skill runs — through no Shield
   *  or resist, setting off no trigger, and never enough to kill. */
  hpCost?: number;
  /** A hero passive only: it is a rule of the hero's attack, printed on the
   *  Attack row and the card's Attack line, not as a kit row of its own (Lash's
   *  Ground Strike, Patrick 2026-11-17: "no passive, just attack has that
   *  passive"). `heroAttackRule` reads it; `heroAbilities` leaves it out. */
  attackRule?: true;
  /** A hero skill only: it is used from the bench (Lash's Grapple). Its `aim`
   *  is what keeps it there; this says so, for the button's reason. */
  fromBench?: true;
  /** If true, the hero's Spirit adds to the skill's damage/heal/effect magnitude,
   *  counted SKILL_SPIRIT_RATE times (`spi`). */
  scalesSpirit?: boolean;
  /** A spell only: false while casting it now would do nothing (a hero draw
   *  with no hero left in the deck: Warp Stone, Majestic Leap; a draw from an
   *  empty deck that would only discard: Cultist Sacrifice). `playBlocked`
   *  refuses the cast ('nothing'), so it is never wasted. */
  castable?: (G: GameState, pid: PlayerID) => boolean;
  /** A draw card's draw: the cards it draws and the cards it then makes its
   *  player discard from the hand (the Cooldown family). Its `run` does it;
   *  this says it, for the AI's worth of the card (ai/heuristic.ts). */
  draw?: { cards: number; discard: number };
  /** Base magnitude (dmg/heal/shield). Read by the AI heuristic as its
   *  proxy for how much an ability is worth (ai/heuristic.ts), and pinned
   *  by souls.spec / mystic-burst.spec. Not rendered anywhere. */
  base?: number;
  /** The caster is not a target of its own skill, whatever the filter says.
   *  (Rem's Tag Along puts her ON an ally: aimed at herself it would do
   *  nothing and still spend her ability for the turn.) */
  excludeSelf?: boolean;
  run: EffectFn;

  // ----- Pure hooks -----
  // Optional readings the engine takes of a card that carries this ability
  // (see `abilitySources` in engine/query.ts). They only compute a number: no
  // mutation, no events, so a forecast can call them freely.

  /** A conditional bonus to the bearer's basic swing, read by `attackPower`
   *  with the bearer as it stands (Frenzy: +3 below half HP) and, for a swing
   *  at a known hero, the `target` it is aimed at (Fixation reads the stacks
   *  on it). The card face asks with no target. */
  attackBonus?: (self: CardInstance, target?: CardInstance) => { amount: number; label: string } | null;
  /** Spirit damage the bearer's attack adds this turn, after its bullets (Lash's
   *  Ground Strike: the turn he steps in from the bench). Read by
   *  `attackSpiritBonus` for the Attack row, and by the ability's own `run` on
   *  the swing. 0 or absent: none. */
  attackSpirit?: (G: GameState, self: CardInstance) => number;
  /** The bearer's basic attack may be aimed at any living enemy hero, not only
   *  the rival Active. Read by `hasReach`; `attackTargets` (legality.ts) builds
   *  the list of who it may swing at. */
  reach?: true;
  /** What damage the bearer takes after this ability's say, applied before
   *  any status (Vindicta's flight takes 1 off a bullet). */
  incoming?: (self: CardInstance, amount: number, type: DamageType) => number;
  /** How long a status lands for on the bearer (Superior Duration stretches
   *  its buffs). */
  buffDuration?: (self: CardInstance, statusId: StatusId, duration: number) => number;
  /** How long a debuff (a status whose `hvalue` is below 0) lands for on the
   *  bearer (Debuff Reducer shortens them). Read after `buffDuration`. */
  debuffDuration?: (self: CardInstance, statusId: StatusId, duration: number) => number;
  /** The crowd control (a CC status) the bearer CASTS on an enemy — from its
   *  skill, its ultimate or a spell it casts — lasts this long instead
   *  (Duration Extender, Superior Duration, 2026-11-16). Read before the
   *  target's own `debuffDuration` (Debuff Reducer still shortens it). */
  ccDuration?: (self: CardInstance, statusId: StatusId, duration: number) => number;
  /** An item's own wait, in own turns, after it fires (Cheat Death): kept on
   *  the worn item's `cooldowns` under this ability's id, counted down with
   *  the owner's turns (`tickCooldowns` walks worn items). The item tile's dial
   *  draws it (`itemDial`). */
  itemWait?: number;
  /** Souls off the bearer's Retreat while it stands in the Active slot (Sprint
   *  Boots: 1). Summed over what the hero leaving the slot carries by
   *  `retreatCost` (engine/legality.ts), never below 0. */
  retreatDiscount?: (self: CardInstance) => number;
  /** The bearer cannot be given this status (Enduring Speed: Rooted). Asked by
   *  `addStatus` before anything lands: a status the bearer resists is not
   *  applied, and the log says what turned it away. */
  resists?: (self: CardInstance, statusId: StatusId) => boolean;
  /** Ricochet the bearer's swing carries (the Ricochet item: 2). Summed with a
   *  `ricochet` status by `ricochetPower`, which the swing reads to bounce. */
  ricochet?: (self: CardInstance) => number;
  /** Own turns off the waits the bearer starts: its skill's ('skill', a
   *  charged skill's too, added to its charge item's: Patrick 2026-11-16) or
   *  its ultimate's ('ult') — the Cooldown family (Compress, Superior,
   *  Transcendent Cooldown, equipment again since 2026-11-16). The largest
   *  hook applies (`cooldownCut`); a wait never goes under 1. */
  cooldownCut?: (self: CardInstance, kind: 'skill' | 'ult') => number;
  /** The charge items (Extra Charge, Rapid Recharge), the only cards that
   *  touch a charged skill's charges (Patrick, 2026-11-15): the extra charges
   *  the bearer's charged skill holds while it wears this (`chargeBonus`), and
   *  the own turns sooner each of its charges comes back (`chargeHaste`).
   *  Neither does anything for a skill with no charges, an ultimate or an
   *  active item. Of several worn, the largest applies (query.ts). */
  chargeBonus?: (self: CardInstance) => number;
  chargeHaste?: (self: CardInstance) => number;
  /** Resist the bearer has to a damage type while it wears this (Bullet and
   *  Spirit Resilience). `damageUnit` takes the larger of it and a resist status. */
  resist?: (self: CardInstance, type: DamageType) => number;
  /** Healing Boost the bearer has while it wears this (Healing Booster and
   *  Tempo). `healUnit` takes the larger of it and a Healing Boost status. */
  healingBoost?: (self: CardInstance) => number;
}

/** A hero's skill or passive: an AbilityDef that carries the `name` and `text`
 *  its hero card prints (`heroAbilities`, engine/query.ts, lists them). */
export type HeroAbilityDef = AbilityDef & { name: string; text: string };


// Helper: what a HERO's own skill or passive adds for Spirit, where the source
// IS the hero: its Spirit Power (levels, items, Spirit Power buffs) counted
// SKILL_SPIRIT_RATE times (2026-11-16, docs/balance-model.md §10). Ultimates
// (ultSpi) and spells (activeSpi) count it once.
export function spi(source?: CardInstance): number {
  return source ? SKILL_SPIRIT_RATE * effectiveSpirit(source) : 0;
}

// Helper: spirit scaling sourced from the player's ACTIVE hero. Used by active
// items (spells, where `source` is the item itself, which has no spiritMod):
// "your Active" is the player's Active, whoever wears the item, and its spirit
// boosts the magnitude. Corpse active = no scaling.
export function activeSpi(G: GameState, pid: PlayerID): number {
  const a = G.players[pid].active;
  if (!a || isRespawning(a)) return 0;
  return effectiveSpirit(a);
}

// Helper: spirit scaling for ULTIMATES. An ultimate runs inside
// withCast(hero, 'ult', …), so the hero using it — its own, or Sinclair casting
// a copy as his own — is the cast-context source: read its effective Spirit
// here so a spirit-built hero's ultimate scales (e.g. a Spirit Abrams).
function ultSpi(): number {
  const src = currentCast()?.source;
  return src ? effectiveSpirit(src) : 0;
}

// Helper: the hero an ultimate centred on its caster acts through (Mo & Krill
// and Warden heal). The hero using it — `source`, its own hero or Sinclair
// casting a copy — when it stands on the mover's side; else the
// ultimate's own hero on that side, if one stands there (a handler run without
// a caster).
function ultCaster(G: GameState, pid: PlayerID, source: CardInstance | undefined, heroId: string): CardInstance | undefined {
  const ps = G.players[pid];
  const standing = (c: CardInstance | null | undefined): c is CardInstance => !!c && !isRespawning(c) && c.hp > 0;
  if (standing(source) && heroData(source) && source.ownerId === pid) return source;
  return [ps.active, ...ps.bench].find((c): c is CardInstance => standing(c) && c.cardId === heroId);
}

// Helper: the player's Active, if it is standing (a corpse on the respawn
// timer takes nothing). The "your Active gains …" spells aim here.
function standingActive(G: GameState, pid: PlayerID): CardInstance | undefined {
  const a = G.players[pid].active;
  return a && !isRespawning(a) && a.hp > 0 ? a : undefined;
}

// Helper: deal damage to all of a player's board cards
function eachBoard(G: GameState, pid: PlayerID, fn: (c: CardInstance) => void) {
  for (const c of liveBoardCards(G.players[pid])) fn(c);
  resolve(G);
}

// ----- Active items (spells) -----

// Tier 1. Heals are flat (Spirit Power scales spirit damage only).
const eff_healing_rite: AbilityDef = {
  id: 'eff_healing_rite', trigger: 'onPlay', target: 'allyHero',
  prompt: 'Healing Rite — heal an ally for 5.',
  base: 5,
  run: (G, _ctx, { target }) => {
    if (target) healUnit(G, target, 5);
  },
};

// Canon Rusted Barrel reduces enemy fire rate → mapped to Weaken (-N Bullet Power).
// Patrick, 2026-11-15: the cheap one — 1 soul (its own price, under tier 1's 2)
// for Bullet Power −1.
const eff_rusted_barrel: AbilityDef = {
  id: 'eff_rusted_barrel', trigger: 'onPlay', target: 'enemyActive',
  prompt: 'Rusted Barrel — Bullet Power −1 on enemy Active for 2 turns.',
  run: (G, _ctx, { target }) => {
    if (target) addStatus(G, target, 'weapon_power_down', 1, 2);
  },
};

// Tier 2 spirit burst. 2 + Spirit since step 6's budget (docs/card-design.md):
// 4 + Spirit every second turn priced at four times its tier.
const eff_cold_front: AbilityDef = {
  id: 'eff_cold_front', trigger: 'onPlay', target: 'enemyActive',
  prompt: 'Cold Front — 2 spirit damage to enemy Active.',
  scalesSpirit: true, base: 2,
  run: (G, ctx, { target }) => {
    if (target) damageUnit(G, target, 2 + activeSpi(G, ctx.movingPlayer), 'spirit', 'Cold Front');
  },
};

// Canon Slowing Hex: slows + silences movement. TCG: Silence 1 turn.
const eff_slowing_hex: AbilityDef = {
  id: 'eff_slowing_hex', trigger: 'onPlay', target: 'enemyAny',
  prompt: 'Slowing Hex — Silence any enemy for 2 turns.',
  run: (G, _ctx, { target }) => {
    if (target) addStatus(G, target, 'silenced', 1, 2);
  },
};


// Canon Spirit Sap: reduces target's spirit resist. TCG: Spirit Vulnerable 2 for 2 turns.
const eff_spirit_sap: AbilityDef = {
  id: 'eff_spirit_sap', trigger: 'onPlay', target: 'enemyAny',
  prompt: 'Spirit Sap — Spirit Vulnerable 2 on any enemy for 2 turns.',
  run: (G, _ctx, { target }) => {
    if (target) addStatus(G, target, 'spirit_resist_down', 2, 2);
  },
};

// Tier 3 premium DoT.
const eff_decay: AbilityDef = {
  id: 'eff_decay', trigger: 'onPlay', target: 'enemyActive',
  prompt: 'Decay — apply Bleed 3 for 2 turns.',
  scalesSpirit: false, base: 3,
  run: (G, _ctx, { target }) => {
    if (target) addStatus(G, target, 'bleed', 3, 2);
  },
};

const eff_disarming_hex: AbilityDef = {
  id: 'eff_disarming_hex', trigger: 'onPlay', target: 'enemyAny',
  prompt: 'Disarming Hex — Disarm any enemy for 2 turns.',
  run: (G, _ctx, { target }) => {
    if (target) addStatus(G, target, 'disarm', 1, 2);
  },
};

// Short, sharp hard CC: a clean 1-turn stun (Cursed Relic is the long sister).
// The immediate counter to a channel (Patrick, 2026-11-15): a Stun ends one at
// once (addStatus), so Knockdown on a channelling Seven costs him the rest.
const eff_knockdown: AbilityDef = {
  id: 'eff_knockdown', trigger: 'onPlay', target: 'enemyActive',
  prompt: 'Knockdown — Stun the enemy Active for 1 turn. A Stun ends a channel.',
  run: (G, _ctx, { target }) => {
    if (!target) return;
    addStatus(G, target, 'stun', 1, 1);
  },
};

// ----- Control spell pack (canon active items → spells) -----

// Silence Wave (canon T3 spirit active, once named Silence Glyph — the card id
// keeps the old name so saved decks still load): damage + Silence the enemy
// Active 2 turns.
// Since 2026-11-16 (Patrick: "the side cannot play spells … change Silence
// Wave to a card that targets players") it silences the rival side, not a
// hero: Pokémon's item lock. The rival plays no spells on its next 2 turns.
const eff_silence_glyph: AbilityDef = {
  id: 'eff_silence_glyph', trigger: 'onPlay', target: 'enemyActive',
  base: 2,
  scalesSpirit: true,
  run: (G, ctx, { target }) => {
    if (!target) return;
    damageUnit(G, target, 2 + activeSpi(G, ctx.movingPlayer), 'spirit');
    const rival = G.players[otherPlayer(ctx.movingPlayer)];
    rival.spellLock = Math.max(rival.spellLock ?? 0, 2);
    pushLog(G, `Silence Wave: P${rival.id} plays no spells for 2 turns.`);
  },
};

// Cursed Relic (canon T4 spirit active, once named Curse — the id keeps the
// old name): long lockdown on one enemy hero, Active or bench —
// Silence (no skill) + Disarm (no attack) for 3 turns. On the Active it is
// dead weight that pressures a retreat (no forced swap); on the bench it shuts
// off a caster.
const eff_curse: AbilityDef = {
  id: 'eff_curse', trigger: 'onPlay', target: 'enemyHero',
  prompt: 'Cursed Relic — one enemy hero cannot use its skill or attack for 3 turns.',
  run: (G, _ctx, { target }) => {
    if (!target) return;
    addStatus(G, target, 'silenced', 1, 3);
    addStatus(G, target, 'disarm', 1, 3);
  },
};

// Dispel Magic (canon T3 vitality active, once named Debuff Remover — the id
// keeps the old name): take every debuff off an ally — one on it now (a Stun,
// a Bleed) and one still waiting to go off (Charged, Reverb) alike (Patrick,
// 2026-11-15) — and grant Shield 4; if it took anything off, the ally also
// heals 4 (canon: a heal when a debuff is removed).
const eff_debuff_remover: AbilityDef = {
  id: 'eff_debuff_remover', trigger: 'onPlay', target: 'allyHero',
  prompt: 'Dispel Magic — cleanse an ally and shield it.',
  base: 4,
  run: (G, _ctx, { source, target }) => {
    const t = target ?? source;
    if (!t) return;
    const hadDebuff = t.statuses.some((st) => DEBUFF_IDS.has(st.id));
    cleanseDebuffs(t);
    addStatus(G, t, 'shield', 4, 999);
    if (hadDebuff) healUnit(G, t, 4, 'Dispel Magic');
  },
};

// Unstoppable (canon T4 vitality active): an ally gains Unstoppable for 1 turn
// (cleanses CC on apply; immune to CC) and is Invulnerable for it (immune to
// damage) — the two halves the one status used to be before the hero doc made
// Unstoppable crowd control alone. Strong, so it is a tier 4 price and a
// 3-turn cooldown.
const eff_unstoppable_cast: AbilityDef = {
  id: 'eff_unstoppable_cast', trigger: 'onPlay', target: 'allyHero',
  base: 1,
  run: (G, _ctx, { source, target }) => {
    const t = target ?? source;
    if (!t) return;
    addStatus(G, t, 'unstoppable', 1, 1);
    addStatus(G, t, 'invulnerable', 1, 1);
  },
};

// Echo Shard (canon: recast last ability): the active hero uses their skill
// AGAIN this turn — bypasses the one-ability-a-turn limit and the skill's
// cooldown, and re-fires onBearerSkillUsed so cast-payoff gear (Mystic Burst,
// Surge of Power) triggers a second time. Auto-targets to match the
// skill's filter (enemy Active for offense, the hero itself for buffs). Fizzles
// politely on a skill-less / passive hero. It repeats a skill, never an
// ultimate: after an ultimate it casts the hero's first skill.
const eff_echo_shard: AbilityDef = {
  id: 'eff_echo_shard', trigger: 'onPlay', target: 'noTarget',
  run: (G, ctx, _args) => {
    const ps = G.players[ctx.movingPlayer];
    const hero = ps.active;
    if (!hero || isRespawning(hero)) { pushLog(G, 'Echo Shard fizzled — no active hero.'); return; }
    const data = CARDS_BY_ID[hero.cardId];
    if (data?.type !== 'hero' || data.skills.length === 0) { pushLog(G, 'Echo Shard fizzled — hero has no skill.'); return; }
    // The skill it used this turn, again — else its first.
    const last = resolveSkill(hero, hero.lastSkillUsed);
    const skill = (last?.kind === 'skill' ? last : resolveSkill(hero))?.ability;
    if (!skill) { pushLog(G, 'Echo Shard fizzled.'); return; }
    const enemy = G.players[otherPlayer(ctx.movingPlayer)];
    let target: CardInstance | undefined;
    switch (skill.target) {
      case 'enemyActive': case 'enemyAny': case 'enemyHero': case 'anyBoard':
        target = enemy.active ?? undefined; break;
      case 'allyHero': case 'allyAny': case 'self':
        target = hero; break;
      default: target = undefined;
    }
    pushLog(G, `Echo Shard: ${data.name} casts ${skill.name ?? 'their skill'} again.`);
    const fx0 = G.fx.length;
    withCast(hero, 'skill', () => skill.run(G, { movingPlayer: ctx.movingPlayer }, { source: hero, target }));
    expandSkillHit(G, ctx.movingPlayer, hero, fx0);
    fireTriggers(G, hero, 'onBearerSkillUsed', { reaction: true, movingPlayer: ctx.movingPlayer });
  },
};


// Bullet Resist is flat — Spirit Power scales spirit damage only.
const eff_cast_metal_skin: AbilityDef = {
  id: 'eff_cast_metal_skin', trigger: 'onPlay', target: 'allyHero',
  prompt: 'Metal Skin — Bullet Resist 6 for 3 turns.',
  base: 6,
  run: (G, _ctx, { target }) => {
    if (target) addStatus(G, target, 'bullet_resist', 6, 3);
  },
};

// ----- Movement / protection / draw spells (canon active items) -----

// Guardian Ward (canon T2 vitality active): a barrier on an ally.
const eff_guardian_ward: AbilityDef = {
  id: 'eff_guardian_ward', trigger: 'onPlay', target: 'allyHero',
  prompt: 'Guardian Ward — Shield 7 on an ally.',
  base: 7,
  run: (G, _ctx, { target }) => {
    if (target) addStatus(G, target, 'shield', 7, 999);
  },
};

// Warp Stone (canon T3 vitality active): a short teleport. TCG (Patrick,
// 2026-11-18): it warps a hero to you — draw a hero from the deck, the first one
// from the top (`drawHeroes`). Cast only while the deck holds one.
const eff_warp_stone: AbilityDef = {
  id: 'eff_warp_stone', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Warp Stone — draw a hero from your deck.',
  base: 2,
  draw: { cards: 1, discard: 0 },
  castable: (G, pid) => deckHasHero(G.players[pid]),
  run: (G, ctx) => { drawHeroes(G, ctx.movingPlayer, 1); },
};

// Divine Barrier (canon T4 vitality active): purges every debuff but a stun and
// throws a barrier on the ally. Its Shield is its component Guardian Ward's, 7
// (2026-11-16: it was 4), so the line keeps its order at its own price.
const eff_divine_barrier: AbilityDef = {
  id: 'eff_divine_barrier', trigger: 'onPlay', target: 'allyHero',
  prompt: 'Divine Barrier — cleanse an ally (not Stun) and Shield it 7.',
  base: 7,
  run: (G, _ctx, { target }) => {
    if (!target) return;
    target.statuses = target.statuses.filter((st) => st.id === 'stun' || !DEBUFF_IDS.has(st.id));
    addStatus(G, target, 'shield', 7, 999);
  },
};

// Ethereal Shift (canon T4 spirit active): a moment out of reach, then a
// Spirit Power buff. TCG: Dome for 1 turn (no attack can target it) and
// Spirit Power +1 for 2 turns.
const eff_ethereal_shift: AbilityDef = {
  id: 'eff_ethereal_shift', trigger: 'onPlay', target: 'allyHero',
  prompt: 'Ethereal Shift — an ally cannot be attacked for 1 turn.',
  base: 2,
  run: (G, _ctx, { target }) => {
    if (!target) return;
    addStatus(G, target, 'dome', 1, 1);
    addStatus(G, target, 'spirit_power', 1, 2);
  },
};

// Phantom Strike (canon T4 vitality active): teleport onto an enemy, pull it
// down, hit it and disarm it. TCG: drag an enemy bench hero to the front, then
// deal 2 + Spirit spirit damage and Disarm it 1 turn.
const eff_phantom_strike: AbilityDef = {
  id: 'eff_phantom_strike', trigger: 'onPlay', target: 'enemyBench',
  prompt: 'Phantom Strike — drag an enemy bench hero to the front.',
  scalesSpirit: true, base: 5,
  run: (G, ctx, { target }) => {
    if (!target) return;
    const enemy = G.players[otherPlayer(ctx.movingPlayer)];
    if (!pullToActive(G, enemy, target)) return;
    damageUnit(G, target, 5 + activeSpi(G, ctx.movingPlayer), 'spirit', 'Phantom Strike');
    if (!isRespawning(target)) addStatus(G, target, 'disarm', 1, 1);
    resolve(G);
  },
};

// Witchmail: Spirit Resist 3 and the skill's wait 1 shorter while worn
// (`cooldownCut`, the largest worn applies), and a spirit hit of 3 or more on
// the bearer takes 1 off its skill's wait now — never past its last turn, so
// the turn's tick is still what readies it (and returns a charge).
const eff_witchmail: AbilityDef = {
  id: 'eff_witchmail', trigger: 'ongoing', target: 'self',
  base: 4,
  resist: (_self, type) => (type === 'spirit' ? 3 : 0),
  cooldownCut: (_self, kind) => (kind === 'skill' ? 1 : 0),
  run: () => {},
};
const eff_witchmail_proc: AbilityDef = {
  id: 'eff_witchmail_proc', trigger: 'onBearerDamagedBySpirit', target: 'self',
  run: (_G, _ctx, { source, params }) => {
    if (!source || (params?.amount ?? 0) < 3) return;
    const data = CARDS_BY_ID[source.cardId];
    const skillId = data?.type === 'hero' ? data.skills[0] : undefined;
    const left = skillId ? source.cooldowns?.[skillId] : undefined;
    if (skillId && left !== undefined && left > 1) source.cooldowns![skillId] = left - 1;
  },
};

// Mystic Expansion / Greater Expansion: what they do is expansion.ts's (after
// a skill's cast); the abilities mark the cards for the AI's worth of them.
const eff_mystic_expansion: AbilityDef = { id: 'eff_mystic_expansion', trigger: 'ongoing', target: 'self', base: 1, run: () => {} };
const eff_greater_expansion: AbilityDef = { id: 'eff_greater_expansion', trigger: 'ongoing', target: 'self', base: 4, run: () => {} };

// Trophy Collector: its income is the bank's (`laneIncome`, bank.ts); the
// ability only marks the card for the AI's worth of what it wears.
const eff_trophy_collector: AbilityDef = {
  id: 'eff_trophy_collector', trigger: 'ongoing', target: 'self',
  base: 2,
  run: () => {},
};

// Cultist Sacrifice (canon Weapon T3 active: consume a creep for souls). TCG
// (Patrick, 2026-11-18): it sacrifices cards for cards — draw 4, then discard 2
// of the player's choice (`oweDiscard`; a hero discarded goes back into the
// deck). Cast only while the deck holds a card, or it would only discard. It
// was 8 souls on the next income until then (2026-11-16).
const eff_cultist_sacrifice: AbilityDef = {
  id: 'eff_cultist_sacrifice', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Cultist Sacrifice — draw 4 cards, then discard 2.',
  base: 4,
  draw: { cards: 4, discard: 2 },
  castable: (G, pid) => G.players[pid].deck.length > 0,
  run: (G, ctx) => {
    drawCards(G, ctx.movingPlayer, 4);
    oweDiscard(G, ctx.movingPlayer, 2, 'cultist_sacrifice');
  },
};

// Vortex Web (canon T4 spirit active): a vacuum grenade that pulls enemies in.
// Since 2026-11-16 (Patrick: "make it cheaper, so we're able to pull something
// from bench to active") it is the cheap pull, Pokémon's Boss's Orders: an
// enemy bench hero is pulled into their Active slot, hit for 2 + Spirit and
// Rooted 1 turn, so it cannot Retreat back out. (It was 2 + Spirit to every
// enemy, all Rooted 2 turns.)
const eff_vortex_web: AbilityDef = {
  id: 'eff_vortex_web', trigger: 'onPlay', target: 'enemyBench',
  prompt: 'Vortex Web — pull an enemy bench hero to the front.',
  scalesSpirit: true, base: 2,
  run: (G, ctx, { target }) => {
    if (!target) return;
    const enemy = G.players[otherPlayer(ctx.movingPlayer)];
    if (!pullToActive(G, enemy, target)) return;
    damageUnit(G, target, 2 + activeSpi(G, ctx.movingPlayer), 'spirit', 'Vortex Web');
    if (!isRespawning(target)) addStatus(G, target, 'rooted', 1, 1);
    resolve(G);
  },
};

// Refresher (canon T4 spirit active): resets every cooldown. TCG: your
// Active's skill and its ultimate are ready again — their waits end, and a
// charged skill is back at its full charges.
const eff_refresher: AbilityDef = {
  id: 'eff_refresher', trigger: 'onPlay', target: 'noTarget',
  prompt: "Refresher — your Active's cooldowns are reset.",
  base: 3,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (!mine) return;
    delete mine.cooldowns;
    delete mine.chargesSpent; // a charged skill is back at its full charges
    pushLog(G, `${cardName(mine.cardId)}'s cooldowns are reset (Refresher).`);
  },
};

// Colossus (canon T4 vitality ACTIVE): grow huge — big resists, and nearby
// enemies are slowed. TCG: your Active gains Bullet + Spirit Resist 4 for 2
// turns, and the enemy Active is Rooted 1 turn.
const eff_colossus_cast: AbilityDef = {
  id: 'eff_colossus_cast', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Colossus — your Active gains Bullet and Spirit Resist 5.',
  base: 5,
  run: (G, ctx) => {
    const mine = G.players[ctx.movingPlayer].active;
    if (mine && !isRespawning(mine)) {
      addStatus(G, mine, 'bullet_resist', 5, 3);
      addStatus(G, mine, 'spirit_resist', 5, 3);
    }
    const theirs = G.players[otherPlayer(ctx.movingPlayer)].active;
    if (theirs && !isRespawning(theirs)) addStatus(G, theirs, 'rooted', 1, 1);
  },
};

// ----- More canon active items → spells (docs/card-design.md, 2026-10-30) -----

// Golden Goose Egg (canon T1 spirit active): the egg hatches into souls and a
// permanent stat. TCG: gain 2 souls, and your Active gains +1 max HP for good.
// Golden Goose Egg: the draw card (Patrick, 2026-11-16). Two cards at 1.4
// each is 2.8 against its price of 2 (docs/card-design.md).
const eff_golden_goose_egg: AbilityDef = {
  id: 'eff_golden_goose_egg', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Golden Goose Egg — draw 2 cards.',
  base: 3,
  draw: { cards: 2, discard: 0 },
  run: (G, ctx) => {
    drawCards(G, ctx.movingPlayer, 2);
  },
};

// Grit (canon T1 vitality active): a quick barrier. TCG: your Active gains Shield 2.
const eff_grit: AbilityDef = {
  id: 'eff_grit', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Grit — your Active gains Shield 4.',
  base: 4,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (mine) addStatus(G, mine, 'shield', 4, 999);
  },
};

// Return Fire (canon T2 vitality active): shoots back at whoever hits you.
// TCG: your Active gains Return Fire 2 for 2 turns — an enemy swing that lands
// on it costs the attacker 2 bullet damage (damageUnit, engine/damage.ts).
const eff_return_fire: AbilityDef = {
  id: 'eff_return_fire', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Return Fire — your Active shoots back for 2 turns.',
  base: 2,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (mine) addStatus(G, mine, 'return_fire', 2, 2);
  },
};

// Fleetfoot (canon T2 weapon active): a sprint you can shoot out of. TCG: your
// Active gains Extra Attack 1 this turn and Swift — its Retreat this turn is
// free (before or after its attack: the turn goes on after one).
const eff_fleetfoot: AbilityDef = {
  id: 'eff_fleetfoot', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Fleetfoot — your Active gains Extra Attack 1 and a free Retreat this turn.',
  base: 1,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (!mine) return;
    grantExtraAttacks(mine, 1);
    pushLog(G, `${cardName(mine.cardId)} gains Extra Attack 1 (Fleetfoot).`);
    addStatus(G, mine, 'swift', 1, 1);
  },
};

// Split Shot (canon T2 weapon active): the shot fans out. TCG: your Active
// gains Ricochet 1 this turn — each of its swings that lands bounces for 1 to
// every other enemy hero, carrying the swing's on-hit debuffs (actions/attack.ts).
// Like Swift, `clearTurnFlags` sweeps it when the turn ends.
const eff_split_shot: AbilityDef = {
  id: 'eff_split_shot', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Split Shot — your Active gains Ricochet 2 this turn.',
  base: 2,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (mine) addStatus(G, mine, 'ricochet', 2, 1);
  },
};

// Blood Tribute (canon T3 weapon active): drains your health for fire rate.
// TCG: the price is paid in blood, so it costs 2 souls — your Active pays 3 HP
// (straight off, no trigger, never below 1) and gains Extra Attack 1 and +1
// Bullet Power this turn.
const eff_blood_tribute: AbilityDef = {
  id: 'eff_blood_tribute', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Blood Tribute — your Active pays 3 HP for Extra Attack 1 and +3 Bullet Power.',
  base: 3,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (!mine) return;
    const paid = Math.min(3, mine.hp - 1);
    if (paid > 0) {
      mine.hp -= paid;
      pushLog(G, `${cardName(mine.cardId)} pays ${paid} HP (Blood Tribute).`);
    }
    grantExtraAttacks(mine, 1);
    addStatus(G, mine, 'weapon_power', 3, 1);
  },
};

// Healing Nova (canon T3 vitality active): a heal pulse for you and nearby
// allies. TCG: heal every ally hero 5 (flat, like every heal).
const eff_healing_nova: AbilityDef = {
  id: 'eff_healing_nova', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Healing Nova — heal all allies 5.',
  base: 5,
  run: (G, ctx) => {
    for (const c of liveBoardCards(G.players[ctx.movingPlayer])) healUnit(G, c, 5, 'Healing Nova');
  },
};

// Rescue Beam (canon T3 vitality active): pulls an ally to safety and heals
// it. TCG: a bench ally steps into your Active slot, free, and the Active it
// rescues heals 10 on the bench.
const eff_rescue_beam: AbilityDef = {
  id: 'eff_rescue_beam', trigger: 'onPlay', target: 'allyBench',
  prompt: 'Rescue Beam — swap a bench ally in; the hero it rescues heals 10.',
  base: 10,
  run: (G, ctx, { target }) => {
    if (!target) return;
    const ps = G.players[ctx.movingPlayer];
    const rescued = ps.active;
    if (rescued && swapIntoActive(G, ps, target)) healUnit(G, rescued, 10, 'Rescue Beam');
  },
};

// Fury Trance (canon T3 vitality active): more fire rate and spirit resist,
// but no abilities while it lasts. TCG: your Active gains Extra Attack 1 this
// turn and Spirit Resist 3 for 2 turns, and is Silenced for 2 turns.
const eff_fury_trance: AbilityDef = {
  id: 'eff_fury_trance', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Fury Trance — Extra Attack 2 and Spirit Resist 3, but Silenced.',
  base: 3,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (!mine) return;
    grantExtraAttacks(mine, 2);
    addStatus(G, mine, 'spirit_resist', 3, 2);
    addStatus(G, mine, 'silenced', 1, 1);
  },
};

// Alchemical Fire (canon T3 weapon active): a burning patch that strips
// bullet resist. TCG: 1 + Spirit spirit damage to every enemy hero, and Bullet
// Resist −2 on each for 2 turns — it sets up a gun team.
const eff_alchemical_fire: AbilityDef = {
  id: 'eff_alchemical_fire', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Alchemical Fire — burn every enemy and strip their bullet resist.',
  scalesSpirit: true, base: 1,
  run: (G, ctx) => {
    const dmg = 1 + activeSpi(G, ctx.movingPlayer);
    eachBoard(G, otherPlayer(ctx.movingPlayer), (c) => {
      damageUnit(G, c, dmg, 'spirit', 'Alchemical Fire');
      if (!isRespawning(c)) addStatus(G, c, 'bullet_resist_down', 2, 2);
    });
  },
};

// Heroic Aura (canon T3 weapon active): an aura that speeds up your team's
// guns. TCG: every ally hero gains +2 Bullet Power and Bullet Resist 1 for 2 turns.
const eff_heroic_aura: AbilityDef = {
  id: 'eff_heroic_aura', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Heroic Aura — all allies gain +2 Bullet Power and Bullet Resist 1.',
  base: 1,
  run: (G, ctx) => {
    for (const c of liveBoardCards(G.players[ctx.movingPlayer])) {
      addStatus(G, c, 'weapon_power', 2, 2);
      addStatus(G, c, 'bullet_resist', 1, 2);
    }
  },
};

// Shadow Weave (canon T3 weapon active): stealth, then an ambush bonus — the
// gun twin of Ethereal Shift. TCG: your Active gains Dome for 1 turn (no
// attack can target it) and +2 Bullet Power for 2 turns.
const eff_shadow_weave: AbilityDef = {
  id: 'eff_shadow_weave', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Shadow Weave — your Active cannot be attacked for 1 turn and gains +2 Bullet Power.',
  base: 2,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (!mine) return;
    addStatus(G, mine, 'dome', 1, 1);
    addStatus(G, mine, 'weapon_power', 2, 2);
  },
};

// Infuser (canon T4 vitality active): a burst of spirit power and spirit
// lifesteal. TCG: your Active gains +3 Spirit Power for 2 turns and heals 3.
// Infuser (canon Vitality T4 active: Spirit Power and spirit lifesteal).
// Since 2026-11-16 (Patrick, from the items-cover-heroes review: Mo & Krill's
// and Warden's drains for anyone) the lifesteal is real: Infused, the Active's
// spirit damage from a skill, spell or ultimate heals it that much (damage.ts).
// It was a flat heal of 3.
const eff_infuser: AbilityDef = {
  id: 'eff_infuser', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Infuser — your Active gains +3 Spirit Power, and its spirit damage heals it.',
  base: 4,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (!mine) return;
    addStatus(G, mine, 'spirit_power', 3, 2);
    addStatus(G, mine, 'infused', 1, 2);
  },
};

// Magic Carpet (canon Spirit T4 active: summon a carpet that flies you away).
// Patrick, 2026-11-16: Vindicta's dodge for anyone. The Active is Flying (the
// status her Flight gives) for 2 turns.
const eff_magic_carpet: AbilityDef = {
  id: 'eff_magic_carpet', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Magic Carpet — your Active flies for 2 turns.',
  base: 3,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (mine) addStatus(G, mine, 'flying', 1, 2);
  },
};

// Arctic Blast (canon T4 spirit active): an ice blast that freezes, then
// slows. TCG: 2 + Spirit spirit damage to every enemy hero, then the enemy
// Active it hit — if it is still standing — is Stunned 1 turn.
const eff_arctic_blast: AbilityDef = {
  id: 'eff_arctic_blast', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Arctic Blast — hit every enemy and stun the enemy Active.',
  scalesSpirit: true, base: 2,
  run: (G, ctx) => {
    const enemy = otherPlayer(ctx.movingPlayer);
    const frozen = G.players[enemy].active;
    const dmg = 2 + activeSpi(G, ctx.movingPlayer);
    eachBoard(G, enemy, (c) => { damageUnit(G, c, dmg, 'spirit', 'Arctic Blast'); });
    if (frozen && !isRespawning(frozen) && frozen.hp > 0) addStatus(G, frozen, 'stun', 1, 1);
  },
};

// ----- Added 2026-11-03: the mobility active (docs/card-design.md) -----

// Majestic Leap (canon T3 vitality active): a launch into the air that lands
// you somewhere else. TCG (Patrick, 2026-11-18): two heroes leap in — draw 2
// heroes from the deck (`drawHeroes`; one if only one is left), then discard a
// card of your choice from the hand (`oweDiscard`; a hero discarded goes back
// into the deck). Cast only while the deck holds a hero.
const eff_majestic_leap: AbilityDef = {
  id: 'eff_majestic_leap', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Majestic Leap — draw 2 heroes from your deck, then discard a card.',
  base: 3,
  draw: { cards: 2, discard: 1 },
  castable: (G, pid) => deckHasHero(G.players[pid]),
  run: (G, ctx) => {
    drawHeroes(G, ctx.movingPlayer, 2);
    oweDiscard(G, ctx.movingPlayer, 1, 'majestic_leap');
  },
};

// ----- Equipment passive effects + on-attach -----

// Bullet / Spirit Resilience (canon T3 vitality): a resist of 2 while worn (the
// `resist` hook) and — as in Deadlock, where the item adds resist below 50%
// health — 2 more off each hit of that type while the bearer is below half HP
// (the `incoming` hook). Read off the item, so it moves and sells with it.
const belowHalf = (self: CardInstance) => self.hp < self.hpMax / 2;
const eff_bullet_resist: AbilityDef = {
  id: 'eff_bullet_resist', trigger: 'ongoing', target: 'self',
  base: 2,
  resist: (_self, type) => (type === 'attack' ? 2 : 0),
  incoming: (self, amount, type) => (type === 'attack' && belowHalf(self) ? Math.max(0, amount - 2) : amount),
  run: () => {},
};
const eff_spirit_resist: AbilityDef = {
  id: 'eff_spirit_resist', trigger: 'ongoing', target: 'self',
  base: 2,
  resist: (_self, type) => (type === 'spirit' ? 2 : 0),
  incoming: (self, amount, type) => (type === 'spirit' && belowHalf(self) ? Math.max(0, amount - 2) : amount),
  run: () => {},
};

// Healing chain: Extra Regen (+1 HP) → Healing Booster → Healing Tempo.
// Booster and Tempo give the bearer Healing Boost at escalating magnitudes
// while worn (the `healingBoost` hook): heals it receives and heals it casts.
const eff_healing_booster: AbilityDef = {
  id: 'eff_healing_booster', trigger: 'ongoing', target: 'self',
  base: 2,
  healingBoost: () => 2,
  run: () => {},
};
// ----- The charge items (Extra Charge → Rapid Recharge) -----
// The only cards that add a charged skill's charges (Patrick, 2026-11-15:
// "only these kind of items can allow charged skills to get faster"; since
// 2026-11-16 a Cooldown item's turn off adds to Rapid Recharge's, as the
// charges come back on the skill's wait). Pure
// hooks, read by `kitCharges` and `skillWait` (engine/query.ts); they do
// nothing on a hero whose skill holds no charges. docs/card-design.md.
// `base` is the AI's worth of the card on a hero with a charged skill (their
// budget, 3.0 and 6.5); on any other hero the AI counts nothing for them.
const eff_extra_charge: AbilityDef = {
  id: 'eff_extra_charge', trigger: 'ongoing', target: 'self',
  base: 3,
  chargeBonus: () => 1,
  run: () => {},
};
const eff_rapid_recharge: AbilityDef = {
  id: 'eff_rapid_recharge', trigger: 'ongoing', target: 'self',
  base: 6,
  chargeBonus: () => 2,
  chargeHaste: () => 1,
  run: () => {},
};
const eff_healing_tempo: AbilityDef = {
  id: 'eff_healing_tempo', trigger: 'ongoing', target: 'self',
  base: 4,
  healingBoost: () => 4,
  run: () => {},
};
// Healing Tempo's tempo (Patrick, 2026-11-16: "a hero healed this turn has
// bonus attack and zero retreat cost, so Dynamo with Healing Tempo can
// rearrange and attack"): Deadlock's "applying heal to yourself or an ally
// grants the target bonus fire rate and bonus move speed". A hero the bearer's
// skill, ultimate or spell heals gets +2 Bullet Power (the fire rate) and Swift
// (the move speed: its next Retreat is free) for the turn. A status put on for
// 1 lasts until its side's next turn begins, so a heal on the bearer's own
// turn is that turn's. docs/card-design.md, "Changed 2026-11-16".
const eff_healing_tempo_proc: AbilityDef = {
  id: 'eff_healing_tempo_proc', trigger: 'onBearerHeals', target: 'self',
  run: (G, _ctx, { target }) => {
    if (!target || target.hp <= 0 || isRespawning(target)) return;
    addStatus(G, target, 'weapon_power', 2, 1);
    addStatus(G, target, 'swift', 1, 1);
  },
};

// ----- Equipment reactive triggers -----

// Bullet Resist Shredder (canon Spirit T2, 2026-11-17): spirit damage lowers
// Bullet Resist, so a caster opens the target for the team's guns. When the
// bearer's skill / spell / ult damages an enemy: Bullet Resist −1 for 2 turns
// (stored 2, it covers the target's turn and your next one). Mystic
// Vulnerability's mirror.
const eff_bullet_resist_shredder_proc: AbilityDef = {
  id: 'eff_bullet_resist_shredder_proc', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  run: (G, _ctx, { target }) => { if (target && !isRespawning(target)) addStatus(G, target, 'bullet_resist_down', 1, 2); },
};

// Restorative Shot: after bearer's basic attack, heal 1.
const eff_restorative_shot_proc: AbilityDef = {
  id: 'eff_restorative_shot_proc', trigger: 'onAttack', target: 'self',
  run: (G, _ctx, { source, target, params }) => {
    if (params?.bounce) return; // a self-heal: once a swing, not once a Ricochet bounce
    if (source) healUnit(G, source, 1, 'Restorative Shot', { tag: 'lifesteal', from: target });
  },
};

// Extra Regen: at the start of the bearer's turn, heal 1 (regen-over-time).
const eff_extra_regen_proc: AbilityDef = {
  id: 'eff_extra_regen_proc', trigger: 'startOfTurn', target: 'self',
  run: (G, _ctx, { source }) => { if (source) healUnit(G, source, 1, 'Extra Regen', { tag: 'regen' }); },
};

// Mystic Regeneration: after bearer's skill / spell / ult damages an enemy, heal 1.
const eff_mystic_regeneration_proc: AbilityDef = {
  id: 'eff_mystic_regeneration_proc', trigger: 'onBearerSkillDamage', target: 'self',
  run: (G, _ctx, { source, target }) => { if (source) healUnit(G, source, 1, 'Mystic Regeneration', { tag: 'lifesteal', from: target }); },
};

// Lifesteal family (canon Bullet/Spirit Lifesteal → Leech): the heal-2 tier-up
// of Restorative Shot (on attack) / Mystic Regeneration (on skill damage). The
// T4 Leech runs BOTH — its real canon build path is Bullet + Spirit Lifesteal.
const eff_bullet_lifesteal: AbilityDef = {
  id: 'eff_bullet_lifesteal', trigger: 'onAttack', target: 'self',
  base: 2,
  run: (G, _ctx, { source, target, params }) => {
    if (params?.bounce) return; // a self-heal (Leech's too): once a swing, not once a Ricochet bounce
    if (source) healUnit(G, source, 2, 'Bullet Lifesteal', { tag: 'lifesteal', from: target });
  },
};
const eff_spirit_lifesteal: AbilityDef = {
  id: 'eff_spirit_lifesteal', trigger: 'onBearerSkillDamage', target: 'self',
  base: 2,
  run: (G, _ctx, { source, target }) => { if (source) healUnit(G, source, 2, 'Spirit Lifesteal', { tag: 'lifesteal', from: target }); },
};

// Bullet Shield: after bearer takes bullet damage, gain Shield 2.
const eff_bullet_shield_proc: AbilityDef = {
  id: 'eff_bullet_shield_proc', trigger: 'onBearerDamagedByBullet', target: 'self',
  run: (G, _ctx, { source }) => { if (source) addStatus(G, source, 'shield', 2, 999); },
};

// Spirit Shield: after bearer takes spirit damage, gain Shield 2.
const eff_spirit_shield_proc: AbilityDef = {
  id: 'eff_spirit_shield_proc', trigger: 'onBearerDamagedBySpirit', target: 'self',
  run: (G, _ctx, { source }) => { if (source) addStatus(G, source, 'shield', 2, 999); },
};

// The Cooldown family: worn, each takes turns off the waits its bearer starts
// (`cooldownCut`, read by `skillWait` and `ultWait`; the largest worn applies).
// `base` is the AI's worth of the card (its budget: 3, 6.5, 12).
// docs/card-design.md, "Changed 2026-11-16: the Cooldown family is equipment".
const cut = (skill: number, ult: number): AbilityDef['cooldownCut'] => (_self, kind) => (kind === 'skill' ? skill : ult);
const eff_compress_cooldown: AbilityDef = {
  id: 'eff_compress_cooldown', trigger: 'ongoing', target: 'self',
  base: 3,
  cooldownCut: cut(1, 0),
  run: () => {},
};
const eff_superior_cooldown: AbilityDef = {
  id: 'eff_superior_cooldown', trigger: 'ongoing', target: 'self',
  base: 6,
  cooldownCut: cut(1, 2),
  run: () => {},
};
const eff_transcendent_cooldown: AbilityDef = {
  id: 'eff_transcendent_cooldown', trigger: 'ongoing', target: 'self',
  base: 12,
  cooldownCut: cut(2, 3),
  run: () => {},
};

// Mystic Burst family: each time the bearer uses a skill, hit the enemy active
// with a flat burst of spirit damage (canon Mystic Burst). Runs in the proc
// cast-context so it doesn't re-fire the bearer's own skill-damage triggers,
// but still respects the enemy's resist / reactive spirit shield. Tiers 2 / 3.
function mysticBurst(amount: number, label: string): AbilityDef['run'] {
  return (G, ctx) => {
    const enemy = G.players[otherPlayer(ctx.movingPlayer)].active;
    if (enemy && (enemy.respawnTurnsLeft ?? 0) === 0) damageUnit(G, enemy, amount, 'spirit', label, { tag: 'burst' });
  };
}
const eff_mystic_burst_proc: AbilityDef = {
  id: 'eff_mystic_burst_proc', trigger: 'onBearerSkillUsed', target: 'enemyActive',
  base: 1, run: mysticBurst(1, 'Mystic Burst'),
};
// Tankbuster (canon T3 spirit, once named Improved Burst — the card id keeps the
// old name): a big ability hit deals extra damage that ignores spirit resist.
// TCG: when the bearer's skill / spell / ult deals 2 or more to an enemy, it
// takes 2 more as pure damage.
const eff_improved_burst_proc: AbilityDef = {
  id: 'eff_improved_burst_proc', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  base: 2,
  run: (G, _ctx, { target, params }) => {
    const amount = params?.amount as number | undefined;
    if (!target || isRespawning(target) || !amount || amount < 2) return;
    damageUnit(G, target, 2, 'pure', 'Tankbuster', { tag: 'burst' });
    resolve(G);
  },
};

// ----- Cast-payoff items (functionality tied to skill / ult activation) -----

// Surge of Power: after the bearer uses a skill, gain +2 Bullet Power through
// its next turn (weapon_power, duration 2). The hero who uses its skill gives
// up its attack this turn, so the surge has to outlast the turn to be swung
// with: skill now, the empowered attack next turn. Canon Surge of Power
// empowers you right after a cast.
const eff_surge_of_power: AbilityDef = {
  id: 'eff_surge_of_power', trigger: 'onBearerSkillUsed', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => { if (source) addStatus(G, source, 'weapon_power', 2, 2); },
};

// Diviner's Kevlar: after the bearer casts their ultimate, gain Shield 6 and
// +2 Spirit Power for 2 turns (canon: a barrier and spirit power on ult cast).
// Tied to ult activation (onBearerUltCast), not skill use.
const eff_diviners_kevlar: AbilityDef = {
  id: 'eff_diviners_kevlar', trigger: 'onBearerUltCast', target: 'self',
  base: 6,
  run: (G, _ctx, { source }) => {
    if (!source) return;
    addStatus(G, source, 'shield', 6, 999);
    addStatus(G, source, 'spirit_power', 2, 2);
  },
};


// Ricochet (canon T4 Weapon): bullets ricochet to nearby enemies. TCG: the
// keyword, Ricochet 2 while worn (the `ricochet` hook, read by `ricochetPower`):
// each swing that lands bounces for 2 to every other enemy hero and carries the
// swing's on-hit debuffs with it (actions/attack.ts). Nothing to fire.
const eff_ricochet: AbilityDef = {
  id: 'eff_ricochet', trigger: 'ongoing', target: 'self',
  base: 2,
  ricochet: () => 2,
  run: () => {},
};

// Burst Fire (canon T3 Weapon): a burst of extra shots — grants Extra Attack 1
// each turn. Stacks additively with Fleetfoot / Fixation.
const eff_burst_fire: AbilityDef = {
  id: 'eff_burst_fire', trigger: 'startOfTurn', target: 'self',
  run: (_G, _ctx, { source }) => { if (source) grantExtraAttacks(source, 1); },
};

// Mystic Reverb: canon delayed AoE echo on the struck enemy. TCG mapping: when
// the bearer's skill damages a target, apply a Reverb that detonates at the
// target's NEXT turn start for 50% of the damage dealt (delayed one turn).
// Needs the dealt amount, plumbed through the onBearerSkillDamage trigger.
const eff_mystic_reverb: AbilityDef = {
  id: 'eff_mystic_reverb', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  run: (G, _ctx, { target, params }) => {
    const amount = params?.amount as number | undefined;
    if (!target || !amount || amount <= 0) return;
    const echo = Math.floor(amount / 2);
    if (echo > 0) addStatus(G, target, 'reverb', echo, 1);
  },
};

// ----- Bullet-weapon offense + defensive tech (canon weapon/spirit items) -----

// Toxic Bullets (canon T3 weapon): attacks apply stacking Bleed, 2 a swing.
// Toxic Bullets (canon T3 weapon: bullets build up toxicity, and at full
// build-up the target bleeds). Since 2026-11-16 (Patrick: "Toxic Bullets lets
// you build up and deal delayed damage … like Mirage's Djinn's Mark … it
// should scale with Bullet Power"): each swing adds a Toxin; the one that makes
// TOXIN_CAP bursts for TOXIN_BURST + the bearer's Bullet Power. (It was Bleed 2
// a swing, stacking to 3.)
const eff_toxic_bullets: AbilityDef = {
  id: 'eff_toxic_bullets', trigger: 'onAttack', target: 'self',
  base: 3,
  run: (G, _ctx, { source, target }) => {
    if (!source || !target) return;
    // A swing that drops its target builds nothing on the fallen (as Djinn's Mark).
    if (target.hp <= 0 || source.hp <= 0 || isRespawning(target)) return;
    addStatus(G, target, 'toxin', 1, 3);
    const toxin = target.statuses.find((s) => s.id === 'toxin');
    if (toxin && toxin.value >= TOXIN_CAP) {
      target.statuses = target.statuses.filter((s) => s !== toxin);
      pushLog(G, `${cardName(target.cardId)} — the Toxins burst.`);
      damageUnit(G, target, TOXIN_BURST + effectiveAtk(source), 'attack', 'Toxic Bullets', { source, cast: 'proc' });
    }
  },
};

// Tesla Bullets (canon T3 weapon): the shot "jumps" — chain 2 bullet damage to
// an enemy bench hero. Runs in proc cast-context so it doesn't re-fire onAttack.
// A hero an earlier bounce took down (0 HP, reaped when the attack resolves) is
// no jump.
const eff_tesla_bullets: AbilityDef = {
  id: 'eff_tesla_bullets', trigger: 'onAttack', target: 'self',
  base: 2,
  run: (G, _ctx, { source, params }) => {
    if (!source || params?.bounce) return; // a chain: once a swing, not once a Ricochet bounce
    const enemy = otherPlayer(seatOf(source));
    const jump = G.players[enemy].bench.find((b) => b && !isRespawning(b) && b.hp > 0);
    if (jump) damageUnit(G, jump, 2, 'attack', 'Tesla Bullets', { tag: 'tesla' });
  },
};

// Suppressor (canon T2 spirit): dealing skill damage reduces the target's fire
// rate → Weapon Power −1 for 2 turns (so it survives to their next attack).
const eff_suppressor: AbilityDef = {
  id: 'eff_suppressor', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  run: (G, _ctx, { target }) => { if (target) addStatus(G, target, 'weapon_power_down', 1, 2); },
};

// Reactive Barrier (canon T2 vitality): gain a Shield when the bearer is CC'd.
const eff_reactive_barrier: AbilityDef = {
  id: 'eff_reactive_barrier', trigger: 'onBearerCCSuffered', target: 'self',
  base: 4,
  run: (G, _ctx, { source }) => { if (source) addStatus(G, source, 'shield', 4, 999); },
};

// ----- Premium T3/T4 gear -----

// Escalating Exposure (canon T4 spirit): bearer's skill damage stacks a Spirit
// Amp (Spirit Resist −) on the target, cap 3. The min(cap, cur+1) + addStatus
// (which takes the max) increments without a new stacking rule in addStatus.
const eff_escalating_exposure: AbilityDef = {
  id: 'eff_escalating_exposure', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  run: (G, _ctx, { target }) => {
    if (!target) return;
    const cur = target.statuses.find((s) => s.id === 'spirit_resist_down')?.value ?? 0;
    addStatus(G, target, 'spirit_resist_down', Math.min(3, cur + 1), 2);
  },
};

// Inhibitor (T4 weapon): attacks suppress BOTH offense types — Bullet Power −1
// and Spirit Power −1 (refresh, 2 turns so it bites the enemy's next turn).
const eff_inhibitor: AbilityDef = {
  id: 'eff_inhibitor', trigger: 'onAttack', target: 'self',
  run: (G, _ctx, { target }) => {
    if (!target) return;
    addStatus(G, target, 'weapon_power_down', 1, 2);
    addStatus(G, target, 'spirit_power_down', 1, 2);
  },
};

// Crippling Headshot (T4 weapon): +1 Bullet Power (on the card), and attacks
// apply Vulnerable — Bullet + Spirit Resist −2 (refresh, 2 turns).
const eff_crippling_headshot: AbilityDef = {
  id: 'eff_crippling_headshot', trigger: 'onAttack', target: 'self',
  run: (G, _ctx, { target }) => {
    if (!target) return;
    addStatus(G, target, 'bullet_resist_down', 2, 2);
    addStatus(G, target, 'spirit_resist_down', 2, 2);
  },
};

// Berserker (T3 weapon): take bullet damage → gain +2 Bullet Power, cap +4.
// Stored as a weapon_power status (duration 999) so it clears on death.
const eff_berserker: AbilityDef = {
  id: 'eff_berserker', trigger: 'onBearerDamagedByBullet', target: 'self',
  run: (G, _ctx, { source }) => {
    if (!source) return;
    const cur = source.statuses.find((s) => s.id === 'weapon_power')?.value ?? 0;
    addStatus(G, source, 'weapon_power', Math.min(4, cur + 2), 999);
  },
};

// ----- Passive items moved from spells, and new passives -----

// Healbane (canon T2 vitality PASSIVE): your spirit damage cuts the target's
// healing. TCG: when the bearer's skill / spell / ult damages an enemy, it
// cannot be healed for 2 turns.
const eff_healbane: AbilityDef = {
  id: 'eff_healbane', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  base: 1,
  run: (G, _ctx, { target }) => { if (target && !isRespawning(target)) addStatus(G, target, 'healing_boost_down', 1, 2); },
};

// Long Range (canon T2 weapon): bonus damage at range. TCG: the bearer's
// attack may be aimed at any living enemy hero (the `reach` hook).
const eff_long_range: AbilityDef = {
  id: 'eff_long_range', trigger: 'ongoing', target: 'self',
  base: 1,
  reach: true,
  run: () => {},
};

// Fortitude (canon T3 vitality): health and fast regeneration. TCG: +2 HP (on
// the card) and heal 2 at the start of your turn.
const eff_fortitude: AbilityDef = {
  id: 'eff_fortitude', trigger: 'startOfTurn', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => { if (source) healUnit(G, source, 2, 'Fortitude', { tag: 'regen' }); },
};

// Frenzy (T4 weapon): while the bearer is below half HP, +3 Bullet Power (the
// attackBonus hook, read by attackPower) and heal 2 on attack.
const eff_frenzy: AbilityDef = {
  id: 'eff_frenzy', trigger: 'onAttack', target: 'self',
  base: 2,
  attackBonus: (self) => (self.hp < self.hpMax / 2 ? { amount: 3, label: 'Frenzy: +3 <½ HP' } : null),
  run: (G, _ctx, { source, target, params }) => {
    if (params?.bounce) return; // a self-heal: once a swing, not once a Ricochet bounce
    if (source && source.hp < source.hpMax / 2) healUnit(G, source, 2, 'Frenzy', { tag: 'lifesteal', from: target });
  },
};

// Superior Duration (T3 spirit): the bearer's own buffs last 2 turns longer.
// A pure hook, nothing to fire — `base: 0` keeps it worth nothing to the AI's
// equipment valuation, as it was when the card listed no abilities. Permanent
// buffs (duration 99+) are left alone.
// Since 2026-11-16 (Patrick: "we should have items that extend the duration
// of CC") it also stretches the crowd control its bearer casts by 1 turn: a
// 1-turn Stun becomes 2. docs/card-design.md, "Changed 2026-11-16: the
// Duration items stretch crowd control".
const eff_superior_duration: AbilityDef = {
  id: 'eff_superior_duration', trigger: 'ongoing', target: 'self',
  base: 2,
  buffDuration: (_self, statusId, duration) =>
    (STATUSES_BY_ID[statusId]?.hvalue ?? 0) > 0 && duration < 99 ? duration + 2 : duration,
  ccDuration: (_self, _statusId, duration) => (duration < 99 ? duration + 1 : duration),
  run: () => {},
};

// Siphon Bullets (T4 weapon): attacks steal 1 max HP from the target to the
// bearer, TEMPORARILY — the siphon_drain / siphon_gain statuses revert the
// maxHP on expiry (tickStartOfTurn) and on death (killInPlace), so it's a
// 2-turn swing, not a permanent transfer. hvalue 0 → not cleansable.
const eff_siphon_bullets: AbilityDef = {
  id: 'eff_siphon_bullets', trigger: 'onAttack', target: 'self',
  run: (G, _ctx, { source, target }) => {
    // A corpse is neither robbed nor fed. A Ricochet bounce steals too: the
    // stolen HP is the swing's debuff, and spreads with it.
    if (!source || !target || isRespawning(source) || isRespawning(target)) return;
    const bump = (c: CardInstance, id: StatusId) => {
      let s = c.statuses.find((x) => x.id === id);
      if (!s) { s = { id, value: 0, duration: 2 }; c.statuses.push(s); }
      s.value += 1; s.duration = 2;
    };
    if (target.hpMax > 1) {
      target.hpMax -= 1;
      if (target.hp > target.hpMax) target.hp = target.hpMax;
      bump(target, 'siphon_drain');
      source.hpMax += 1;
      source.hp += 1; // fill the stolen HP
      bump(source, 'siphon_gain');
      const drain = target.statuses.find((x) => x.id === 'siphon_drain')!;
      const gain = source.statuses.find((x) => x.id === 'siphon_gain')!;
      const src = { iid: source.iid, cardId: source.cardId, owner: source.ownerId };
      pushFx(G, { kind: 'status', iid: target.iid, statusId: 'siphon_drain', value: drain.value, duration: 2, debuff: true, tag: 'siphon', source: src });
      pushFx(G, { kind: 'status', iid: source.iid, statusId: 'siphon_gain', value: gain.value, duration: 2, debuff: false, tag: 'siphon', source: src });
    }
  },
};

// ----- More canon passive items → equipment (docs/card-design.md, 2026-10-30) -----

// Headshot Booster (canon T1 weapon): the opening headshot hits harder. TCG:
// the bearer's swing at an enemy at full HP deals +2 (the attackBonus hook).
const eff_headshot_booster: AbilityDef = {
  id: 'eff_headshot_booster', trigger: 'ongoing', target: 'self',
  base: 1,
  attackBonus: (_self, target) => (target && target.hp >= target.hpMax ? { amount: 2, label: 'Headshot Booster: +2 at full HP' } : null),
  run: () => {},
};

// Spirit Strike (canon T1 spirit): bullets that cut spirit resist — the spirit
// twin of Bullet Resist Shredder. TCG: attacks apply Spirit Resist −1 for 2 turns.
const eff_spirit_strike: AbilityDef = {
  id: 'eff_spirit_strike', trigger: 'onAttack', target: 'self',
  run: (G, _ctx, { target }) => { if (target && !isRespawning(target)) addStatus(G, target, 'spirit_resist_down', 1, 2); },
};

// Mystic Vulnerability (canon T2 spirit): your spirit damage lowers the
// target's spirit resist — the cheap Escalating Exposure. TCG: when the bearer's
// skill / spell / ult damages an enemy, Spirit Resist −1 for 2 turns.
const eff_mystic_vulnerability: AbilityDef = {
  id: 'eff_mystic_vulnerability', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  run: (G, _ctx, { target }) => { if (target && !isRespawning(target)) addStatus(G, target, 'spirit_resist_down', 1, 2); },
};

// Mystic Slow (canon T2 spirit): spirit damage slows. TCG: when the bearer's
// skill / spell / ult damages an enemy, it is Rooted for 1 turn (no retreat).
const eff_mystic_slow: AbilityDef = {
  id: 'eff_mystic_slow', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  run: (G, _ctx, { target }) => { if (target && !isRespawning(target)) addStatus(G, target, 'rooted', 1, 1); },
};

// Slowing Bullets (canon T2 weapon): bullets slow — the gun version of Mystic
// Slow. TCG: the bearer's attacks Root the target for 1 turn.
const eff_slowing_bullets: AbilityDef = {
  id: 'eff_slowing_bullets', trigger: 'onAttack', target: 'self',
  run: (G, _ctx, { target }) => { if (target && !isRespawning(target)) addStatus(G, target, 'rooted', 1, 1); },
};

// Debuff Reducer (canon T2 vitality passive: debuffs on you end sooner). TCG
// (Patrick, 2026-11-15: "just remove one of the debuffs randomly"): at the
// start of its owner's turn one debuff on the bearer, picked at random from
// the match's own stream, is taken off — a Stun that would have cost the turn,
// a Bleed, or a delayed one (Charged) before it goes off. With two debuffs on
// the bearer it is a coin toss which goes.
const eff_debuff_reducer: AbilityDef = {
  id: 'eff_debuff_reducer', trigger: 'startOfTurn', target: 'self',
  base: 1,
  run: (G, _ctx, { source }) => {
    if (!source) return;
    const debuffs = source.statuses.filter((st) => DEBUFF_IDS.has(st.id));
    if (debuffs.length === 0) return;
    const gone = debuffs[Math.floor(nextRandom(G) * debuffs.length)];
    source.statuses = source.statuses.filter((st) => st !== gone);
    pushLog(G, `${cardName(source.cardId)} shakes off ${STATUSES_BY_ID[gone.id]?.title ?? gone.id} (Debuff Reducer).`);
    pushFx(G, { kind: 'immune', iid: source.iid, what: gone.id });
  },
};

// Counterspell (canon T3 vitality passive: your next parry protects you from
// the damage and effects of enemy abilities and items, and a parried spell
// heals you). TCG, Patrick's call (2026-11-15): a spell. Cast on one of your
// heroes it puts up the Counterspell status (statuses/, damage.ts) for
// COUNTERSPELL_TURNS turns: the next enemy card that would hit the hero does
// nothing to it. It triggers once, and is gone when its turns run out unused.
const eff_counterspell: AbilityDef = {
  id: 'eff_counterspell', trigger: 'onPlay', target: 'allyHero',
  prompt: 'Counterspell — one of your heroes stops the next enemy card played on it.',
  base: COUNTERSPELL_HEAL,
  run: (G, _ctx, { target }) => { if (target) addStatus(G, target, 'counterspell', 1, COUNTERSPELL_TURNS); },
};

// Spirit Snatch (canon T3 spirit): steals spirit power from the hero you hit.
// TCG: when the bearer's skill / spell / ult damages an enemy, it gets Spirit
// Power −1 and the bearer +1 Spirit Power, both for 2 turns.
const eff_spirit_snatch: AbilityDef = {
  id: 'eff_spirit_snatch', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  base: 1,
  run: (G, _ctx, { source, target }) => {
    if (!source || !target || isRespawning(target)) return;
    addStatus(G, target, 'spirit_power_down', 1, 2);
    addStatus(G, source, 'spirit_power', 1, 2);
  },
};

// Spiritual Overflow (canon T4 weapon): shooting heroes charges up spirit
// power — a gun-to-spirit bridge. TCG: after each swing, +1 Spirit Power for 2
// turns (stacking like Berserker, up to +3) and heal 1.
const eff_spiritual_overflow: AbilityDef = {
  id: 'eff_spiritual_overflow', trigger: 'onAttack', target: 'self',
  base: 1,
  run: (G, _ctx, { source, target, params }) => {
    if (params?.bounce) return; // the bearer's own charge and heal: once a swing, not once a Ricochet bounce
    if (!source || isRespawning(source)) return;
    const cur = source.statuses.find((st) => st.id === 'spirit_power')?.value ?? 0;
    addStatus(G, source, 'spirit_power', Math.min(3, cur + 1), 2);
    healUnit(G, source, 1, 'Spiritual Overflow', { tag: 'lifesteal', from: target });
  },
};

// ----- Added 2026-11-03: the mobility passives (docs/card-design.md) -----

// Sprint Boots (canon T1 vitality): faster on your feet. TCG: the bearer's
// Retreat costs 1 soul less (the retreatDiscount hook).
const eff_sprint_boots: AbilityDef = {
  id: 'eff_sprint_boots', trigger: 'ongoing', target: 'self',
  base: 1,
  retreatDiscount: () => 1,
  run: () => {},
};

// Enduring Speed (canon T2 vitality): more speed, and slows do not hold you.
// TCG: the bearer's Retreat costs 1 less, and it cannot be Rooted (the resists
// hook turns the status away before it lands).
const eff_enduring_speed: AbilityDef = {
  id: 'eff_enduring_speed', trigger: 'ongoing', target: 'self',
  base: 2,
  retreatDiscount: () => 1,
  resists: (_self, statusId) => statusId === 'rooted',
  run: () => {},
};

// Kinetic Dash (canon T2 weapon): a dash that loads the gun. TCG: when the
// bearer steps into the Active slot by a Retreat or a swap (onBearerStepIn),
// +3 Bullet Power this turn — the hero who comes in to make the attack hits harder.
const eff_kinetic_dash: AbilityDef = {
  id: 'eff_kinetic_dash', trigger: 'onBearerStepIn', target: 'self',
  base: 3,
  run: (G, _ctx, { source }) => {
    if (source && !isRespawning(source)) addStatus(G, source, 'weapon_power', 3, 1);
  },
};

// ----- Added 2026-11-05: the full shop (docs/card-design.md) -----
// The canon items step 6 brought in, each translated with the families above:
// a swing bonus read off the bearer or its target (attackBonus), a resist or a
// cut to what it takes while worn, an on-hit or on-cast proc, a turn-edge
// trigger, or a cast effect on the existing targets. The numbers come from the
// budget written beside each card in docs/card-design.md.

/** Above half its max HP: the board's one HP line, where Deadlock's items read 65%. */
const aboveHalf = (c: CardInstance) => c.hp > c.hpMax / 2;

/** The hit that just landed found its target at full HP: what is left of the
 *  target's HP plus the damage the hit dealt (`amount`, which the swing hands
 *  the attacker's on-hit gear) comes to its max. */
const wasAtFull = (target: CardInstance, dealt: unknown) =>
  typeof dealt === 'number' && target.hp + dealt >= target.hpMax;

/** 1 spirit damage on the target of each swing (not a Ricochet bounce): a
 *  bullet that carries spirit (Mystic Shot, Mercurial Magnum). */
function spiritShot(label: string): AbilityDef['run'] {
  return (G, _ctx, { target, params }) => {
    if (params?.bounce || !target || isRespawning(target) || target.hp <= 0) return;
    damageUnit(G, target, 1, 'spirit', label, { tag: 'burst' });
  };
}

// Monster Rounds (canon T1 weapon): more damage to NPCs, and regeneration out
// of combat. TCG: the board's one NPC is the Mid-Boss, so the bearer's swing at
// it deals +1; out of combat is the bench, where it heals 1 at the start of
// your turn.
const eff_monster_rounds: AbilityDef = {
  id: 'eff_monster_rounds', trigger: 'startOfTurn', target: 'self',
  base: 1,
  attackBonus: (_self, target) => (target && isBoss(target) ? { amount: 1, label: 'Monster Rounds: +1 vs the Mid-Boss' } : null),
  run: (G, _ctx, { source }) => {
    if (source && source.zone === 'bench') healUnit(G, source, 1, 'Monster Rounds', { tag: 'regen' });
  },
};

// Intensifying Magazine (canon T2 weapon): weapon damage climbs while you keep
// firing. TCG: each swing (not a bounce) adds +1 Bullet Power for 2 turns, up
// to +2, so a hero that keeps shooting keeps the bonus.
const eff_intensifying_magazine: AbilityDef = {
  id: 'eff_intensifying_magazine', trigger: 'onAttack', target: 'self',
  base: 1,
  run: (G, _ctx, { source, params }) => {
    if (!source || params?.bounce || isRespawning(source)) return;
    const cur = source.statuses.find((s) => s.id === 'weapon_power')?.value ?? 0;
    addStatus(G, source, 'weapon_power', Math.min(2, cur + 1), 2);
  },
};

// Mystic Shot (canon T2 weapon): the next bullet carries bonus spirit damage.
// TCG: after each swing, its target takes 1 spirit damage.
const eff_mystic_shot: AbilityDef = {
  id: 'eff_mystic_shot', trigger: 'onAttack', target: 'self',
  base: 1,
  run: spiritShot('Mystic Shot'),
};

// Opening Rounds (canon T2 weapon): more weapon damage against an enemy above
// half health. TCG: +2 on a swing at an enemy above half HP (the attackBonus
// hook reads the target).
const eff_opening_rounds: AbilityDef = {
  id: 'eff_opening_rounds', trigger: 'ongoing', target: 'self',
  base: 2,
  attackBonus: (_self, target) => (target && aboveHalf(target) ? { amount: 2, label: 'Opening Rounds: +2 above half HP' } : null),
  run: () => {},
};

// Spirit Shredder (canon T2 weapon): bullets cut spirit resist and give spirit
// lifesteal against the hero they cut. TCG: attacks apply Spirit Resist −2 for
// 2 turns, and the bearer's skill / spell / ult damage to an enemy so marked
// heals it 1.
const eff_spirit_shredder: AbilityDef = {
  id: 'eff_spirit_shredder', trigger: 'onAttack', target: 'self',
  base: 2,
  run: (G, _ctx, { target }) => { if (target && !isRespawning(target)) addStatus(G, target, 'spirit_resist_down', 2, 2); },
};
const eff_spirit_shredder_drain: AbilityDef = {
  id: 'eff_spirit_shredder_drain', trigger: 'onBearerSkillDamage', target: 'self',
  base: 1,
  run: (G, _ctx, { source, target }) => {
    if (source && target && target.statuses.some((s) => s.id === 'spirit_resist_down')) {
      healUnit(G, source, 1, 'Spirit Shredder', { tag: 'lifesteal', from: target });
    }
  },
};

// Stalker (canon T2 weapon): weapon damage up close opens a wound that deals
// damage over time and lowers bullet resist. TCG: attacks apply Bleed 1
// (stacks, max 3) and Bullet Resist −1, both for 2 turns.
const eff_stalker: AbilityDef = {
  id: 'eff_stalker', trigger: 'onAttack', target: 'self',
  base: 1,
  run: (G, _ctx, { target }) => {
    if (!target || isRespawning(target)) return;
    addStatus(G, target, 'bleed', 1, 2);
    addStatus(G, target, 'bullet_resist_down', 1, 2);
  },
};

// Weakening Headshot (canon T2 weapon): a headshot lowers bullet resist. TCG:
// the headshot is the swing at an enemy at full HP (as on Headshot Booster),
// read after the hit from the damage it dealt: Bullet Resist −2 for 2 turns.
const eff_weakening_headshot: AbilityDef = {
  id: 'eff_weakening_headshot', trigger: 'onAttack', target: 'self',
  base: 2,
  run: (G, _ctx, { target, params }) => {
    if (target && !isRespawning(target) && wasAtFull(target, params?.amount)) addStatus(G, target, 'bullet_resist_down', 2, 2);
  },
};

// Ballistic Enchantment (canon T3 weapon): damage from the imbued ability
// grants weapon damage for each hero it hits. TCG: each enemy the bearer's
// skill / spell / ult damages gives it +2 Bullet Power for 2 turns, up to +4.
const eff_ballistic_enchantment: AbilityDef = {
  id: 'eff_ballistic_enchantment', trigger: 'onBearerSkillDamage', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => {
    if (!source || isRespawning(source)) return;
    const cur = source.statuses.find((s) => s.id === 'weapon_power')?.value ?? 0;
    addStatus(G, source, 'weapon_power', Math.min(4, cur + 2), 2);
  },
};

// Escalating Resilience (canon T3 weapon): bullets that hit a hero grant
// stacking bullet resist. TCG: +2 Bullet Power (on the card), and after each
// swing (not a bounce) Bullet Resist +1 for 2 turns, up to 3.
const eff_escalating_resilience: AbilityDef = {
  id: 'eff_escalating_resilience', trigger: 'onAttack', target: 'self',
  base: 1,
  run: (G, _ctx, { source, params }) => {
    if (!source || params?.bounce || isRespawning(source)) return;
    const cur = source.statuses.find((s) => s.id === 'bullet_resist')?.value ?? 0;
    addStatus(G, source, 'bullet_resist', Math.min(3, cur + 1), 2);
  },
};

// Express Shot (canon T3 weapon): the next attack fires twice. TCG: +1 Bullet
// Power (on the card), and a swing that leaves its target above half HP fires
// again. The Extra Attack it grants on the turn's first swing rides on that
// attack (actions/attack.ts counts them after the first swing; what a later
// swing grants is swept with the rest), so it is once an attack. Not on a
// bounce, nor in an ultimate's volley (`params.volley`): that is no attack.
const eff_express_shot: AbilityDef = {
  id: 'eff_express_shot', trigger: 'onAttack', target: 'self',
  base: 2,
  run: (G, _ctx, { source, target, params }) => {
    if (!source || !target || params?.bounce || params?.volley || isRespawning(source)) return;
    if (isRespawning(target) || !aboveHalf(target)) return;
    grantExtraAttacks(source, 1);
  },
};

// Headhunter (canon T3 weapon): the next headshot on a hero deals bonus damage
// and heals you. TCG: the headshot is the swing at an enemy at full HP: +3 on
// it (the attackBonus hook), and that swing heals the bearer 2 (read after the
// hit from the damage it dealt).
const eff_headhunter: AbilityDef = {
  id: 'eff_headhunter', trigger: 'onAttack', target: 'self',
  base: 3,
  attackBonus: (_self, target) => (target && target.hp >= target.hpMax ? { amount: 3, label: 'Headhunter: +3 at full HP' } : null),
  run: (G, _ctx, { source, target, params }) => {
    if (!source || !target || params?.bounce) return;
    if (wasAtFull(target, params?.amount)) healUnit(G, source, 2, 'Headhunter', { tag: 'lifesteal', from: target });
  },
};

// Hollow Point (canon T3 weapon): above 65% health, more weapon damage and
// bullets that cut bullet resist. TCG: while the bearer is above half HP, +2 on
// its swing (the attackBonus hook), and its attacks apply Bullet Resist −1 for
// 2 turns.
const eff_hollow_point: AbilityDef = {
  id: 'eff_hollow_point', trigger: 'onAttack', target: 'self',
  base: 2,
  attackBonus: (self) => (aboveHalf(self) ? { amount: 2, label: 'Hollow Point: +2 above half HP' } : null),
  run: (G, _ctx, { source, target }) => {
    if (source && target && !isRespawning(target) && aboveHalf(source)) addStatus(G, target, 'bullet_resist_down', 1, 2);
  },
};

// Hunter's Aura (canon T3 weapon): nearby enemies lose bullet resist and fire
// rate. TCG: at the start of your turn every enemy hero gets Bullet Resist −1
// and Bullet Power −1 for 2 turns, renewed each turn the bearer stands.
const eff_hunters_aura: AbilityDef = {
  id: 'eff_hunters_aura', trigger: 'startOfTurn', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => {
    if (!source || isRespawning(source)) return;
    for (const c of liveBoardCards(G.players[otherPlayer(seatOf(source))])) {
      if (!heroData(c)) continue;
      addStatus(G, c, 'bullet_resist_down', 1, 2);
      addStatus(G, c, 'weapon_power_down', 1, 2);
    }
  },
};

// Sharpshooter (canon T3 weapon): more weapon damage beyond a minimum distance,
// and more range. TCG: Long Range's reach (the bearer's attack may aim at any
// enemy hero), and +3 on a swing at a bench hero, the far target.
const eff_sharpshooter: AbilityDef = {
  id: 'eff_sharpshooter', trigger: 'ongoing', target: 'self',
  base: 2,
  reach: true,
  attackBonus: (_self, target) => (target && target.zone === 'bench' ? { amount: 3, label: 'Sharpshooter: +3 at range' } : null),
  run: () => {},
};

// Spirit Rend (canon T3 weapon): Spirit Shredder's cut, deeper with each hit,
// and spirit lifesteal against the hero it marks. TCG: attacks apply Spirit
// Resist −1 (stacks, max 3) for 2 turns, and the bearer's skill / spell / ult
// damage to an enemy so marked heals it 2.
const eff_spirit_rend: AbilityDef = {
  id: 'eff_spirit_rend', trigger: 'onAttack', target: 'self',
  base: 1,
  run: (G, _ctx, { target }) => {
    if (!target || isRespawning(target)) return;
    const cur = target.statuses.find((s) => s.id === 'spirit_resist_down')?.value ?? 0;
    addStatus(G, target, 'spirit_resist_down', Math.min(3, cur + 1), 2);
  },
};
const eff_spirit_rend_drain: AbilityDef = {
  id: 'eff_spirit_rend_drain', trigger: 'onBearerSkillDamage', target: 'self',
  base: 2,
  run: (G, _ctx, { source, target }) => {
    if (source && target && target.statuses.some((s) => s.id === 'spirit_resist_down')) {
      healUnit(G, source, 2, 'Spirit Rend', { tag: 'lifesteal', from: target });
    }
  },
};

/** A piercing swing's lift (the attackBonus hook, labelled for the item): what
 *  the hero it is aimed at would take off it with its Bullet Resist and its
 *  Shield, so it lands whole. Nothing against the Mid-Boss. */
function throughArmour(label: string): NonNullable<AbilityDef['attackBonus']> {
  return (_self, target) => {
    if (!target || isBoss(target)) return null;
    const resist = Math.max(target.statuses.find((s) => s.id === 'bullet_resist')?.value ?? 0, itemResist(target, 'attack'));
    const shred = target.statuses.find((s) => s.id === 'bullet_resist_down')?.value ?? 0;
    const shield = target.statuses.find((s) => s.id === 'shield')?.value ?? 0;
    const through = Math.max(0, resist - shred) + shield;
    return through > 0 ? { amount: through, label } : null;
  };
}

/** A piercing swing's follow-through: the first enemy bench hero behind the
 *  target takes the swing too, dealt in the proc's frame (the item's `label`),
 *  so no gear fires on it and it does not bounce. Not on a bounce, nor in an
 *  ultimate's volley, which reaches every hero already. */
function pierceBehind(label: string): AbilityDef['run'] {
  return (G, _ctx, { source, target, params }) => {
    if (!source || !target || params?.bounce || params?.volley || isRespawning(source)) return;
    const behind = G.players[otherPlayer(seatOf(source))].bench
      .find((b) => !!b && b !== target && !isRespawning(b) && b.hp > 0 && !isUntargetable(b, 'attack'));
    if (!behind) return;
    const power = attackPower(source, behind).total;
    if (power > 0) damageUnit(G, behind, power, 'attack', label, { tag: 'ricochet' });
  };
}

// Armor Piercer (canon T4 weapon): bullets that pierce through enemies and
// ignore bullet resist. TCG: +2 Bullet Power (on the card). A swing at a hero
// is raised by what its Bullet Resist and Shield would take off (the
// attackBonus hook), so it lands whole, and the first enemy bench hero behind
// the target takes the swing too (`throughArmour`, `pierceBehind`).
const eff_armor_piercer: AbilityDef = {
  id: 'eff_armor_piercer', trigger: 'onAttack', target: 'self',
  base: 3,
  attackBonus: throughArmour('Armor Piercer: through armour'),
  run: pierceBehind('Armor Piercer'),
};

// Silencer (canon T4 weapon): bullets build up to a Silence. TCG: +5 Bullet
// Power (on the card), Spirit Resist 2 while worn (the resist hook), and each
// swing Silences its target for 2 turns.
const eff_silencer: AbilityDef = {
  id: 'eff_silencer', trigger: 'onAttack', target: 'self',
  base: 2,
  resist: (_self, type) => (type === 'spirit' ? 2 : 0),
  run: (G, _ctx, { target }) => { if (target && !isRespawning(target)) addStatus(G, target, 'silenced', 1, 2); },
};

// Spellslinger (canon T4 weapon): each ability or item cast stacks up fire
// rate. TCG: +3 Bullet Power (on the card), and after the bearer uses its skill
// or its ultimate it gains Extra Attack 1 this turn, so a hero that casts and
// then attacks swings twice.
function spellslinger(G: GameState, source: CardInstance | undefined) {
  if (!source || isRespawning(source)) return;
  grantExtraAttacks(source, 1);
  pushLog(G, `${cardName(source.cardId)} gains Extra Attack 1 (Spellslinger).`);
}
const eff_spellslinger: AbilityDef = {
  id: 'eff_spellslinger', trigger: 'onBearerSkillUsed', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => spellslinger(G, source),
};
const eff_spellslinger_ult: AbilityDef = {
  id: 'eff_spellslinger_ult', trigger: 'onBearerUltCast', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => spellslinger(G, source),
};

// Capacitor (canon T4 weapon active): a charge that shocks, chains to nearby
// enemies, slows hard and silences their movement. TCG: {sp:2} spirit damage
// to the enemy Active, 2 to each enemy bench hero, and all of them Rooted for
// 1 turn (no Retreat, no swap): hard crowd control, two charges a match.
const eff_capacitor: AbilityDef = {
  id: 'eff_capacitor', trigger: 'onPlay', target: 'enemyActive',
  prompt: 'Capacitor — shock the enemy Active, chain to their bench and root them all.',
  scalesSpirit: true, base: 2,
  run: (G, ctx, { target }) => {
    if (!target) return;
    const enemy = G.players[otherPlayer(ctx.movingPlayer)];
    damageUnit(G, target, 2 + activeSpi(G, ctx.movingPlayer), 'spirit', 'Capacitor');
    for (const b of enemy.bench) {
      if (b && !isRespawning(b) && b.hp > 0) damageUnit(G, b, 2, 'spirit', 'Capacitor', { tag: 'tesla' });
    }
    for (const c of liveBoardCards(enemy)) if (c.hp > 0) addStatus(G, c, 'rooted', 1, 1);
    resolve(G);
  },
};

// Battle Vest (canon T2 vitality): bullet resist, and above 65% health more
// weapon damage and fire rate. TCG: Bullet Resist 1 while worn (the resist
// hook), and +1 on the swing while the bearer is above half HP.
const eff_battle_vest: AbilityDef = {
  id: 'eff_battle_vest', trigger: 'ongoing', target: 'self',
  base: 1,
  resist: (_self, type) => (type === 'attack' ? 1 : 0),
  attackBonus: (self) => (aboveHalf(self) ? { amount: 1, label: 'Battle Vest: +1 above half HP' } : null),
  run: () => {},
};

// Enchanter's Emblem (canon T2 vitality): spirit resist, and above 65% health
// more spirit power. TCG: Spirit Resist 1 while worn, and at the start of your
// turn, if the bearer is above half HP, +1 Spirit Power for 1 turn. Spirit
// Power is read off statuses, so the trigger puts it on.
const eff_enchanters_emblem: AbilityDef = {
  id: 'eff_enchanters_emblem', trigger: 'startOfTurn', target: 'self',
  base: 1,
  resist: (_self, type) => (type === 'spirit' ? 1 : 0),
  run: (G, _ctx, { source }) => { if (source && aboveHalf(source)) addStatus(G, source, 'spirit_power', 1, 1); },
};

// Restorative Locket (canon T2 vitality active): every ability an enemy uses
// nearby stores a stack, and the locket spends them on a heal and stamina.
// TCG: an enemy hero whose skill is waiting (it was cast, or a charged one is
// short of a charge) is a stack it stored, so the locket heals an ally 1, plus
// 1 for each. An ultimate's wait is no stack: every ultimate opens the match
// on one. The stamina is a free Retreat this turn (Swift).
const eff_restorative_locket: AbilityDef = {
  id: 'eff_restorative_locket', trigger: 'onPlay', target: 'allyHero',
  prompt: 'Restorative Locket — heal an ally 2, plus 2 per enemy hero whose skill is waiting.',
  base: 2,
  run: (G, ctx, { target }) => {
    if (!target) return;
    const stacks = slottedHeroes(G.players[otherPlayer(ctx.movingPlayer)])
      .filter((h) => (heroData(h)?.skills ?? []).some((id) => (h.cooldowns?.[id] ?? 0) > 0)).length;
    healUnit(G, target, 2 + 2 * stacks, 'Restorative Locket');
    addStatus(G, target, 'swift', 1, 1);
  },
};

// Veil Walker (canon T3 vitality): walking through a veil grants stealth, a
// heal and speed. TCG: the veil is the step into the Active slot (a Retreat or
// a swap): the bearer heals 2 and gains Dome (stealth: no attack can target it)
// for 1 turn.
// The Stamina line (2026-11-17). Deadlock's stamina is dashes; here the dash is
// the Retreat. When the bearer steps in by a Retreat or a swap and your side's
// Retreat is spent, it is ready again; then the item waits (`itemWait`, kept on
// the worn item: Extra Stamina 3 turns, Stamina Mastery to the next turn). Not
// spent when there is no Retreat to give back.
function staminaReady(G: GameState, abilityId: string, wait: number, source?: CardInstance, equip?: CardInstance) {
  if (!source || !equip || isRespawning(source) || !G.retreatUsed) return;
  if ((equip.cooldowns?.[abilityId] ?? 0) > 0) return;
  G.retreatUsed = false;
  equip.cooldowns = { ...(equip.cooldowns ?? {}), [abilityId]: wait };
  pushLog(G, `${cardName(equip.cardId)}: ${cardName(source.cardId)}'s side may Retreat again this turn.`);
}
const eff_extra_stamina: AbilityDef = {
  id: 'eff_extra_stamina', trigger: 'onBearerStepIn', target: 'self',
  base: 2,
  itemWait: 3,
  run: (G, _ctx, { source, params }) => staminaReady(G, 'eff_extra_stamina', 3, source, params?.equip as CardInstance | undefined),
};
const eff_stamina_mastery: AbilityDef = {
  id: 'eff_stamina_mastery', trigger: 'onBearerStepIn', target: 'self',
  base: 2,
  itemWait: 1,
  run: (G, _ctx, { source, params }) => staminaReady(G, 'eff_stamina_mastery', 1, source, params?.equip as CardInstance | undefined),
};

// Seraphim Wings (Street Brawl): "when airborne, you deal more damage and take
// reduced damage". Here airborne is the turn it comes down into the lane.
const eff_seraphim_wings: AbilityDef = {
  id: 'eff_seraphim_wings', trigger: 'onBearerStepIn', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => {
    if (!source || isRespawning(source)) return;
    addStatus(G, source, 'weapon_power', 2, 1);
    addStatus(G, source, 'bullet_resist', 2, 1);
    addStatus(G, source, 'spirit_resist', 2, 1);
  },
};

// Electric Slippers (Street Brawl): "when sliding … deal damage to enemies
// around you". Here the slide is the step in: 3 to every enemy, once a turn.
const eff_electric_slippers: AbilityDef = {
  id: 'eff_electric_slippers', trigger: 'onBearerStepIn', target: 'self',
  base: 3,
  itemWait: 1,
  run: (G, _ctx, { source, params }) => {
    const equip = params?.equip as CardInstance | undefined;
    if (!source || !equip || isRespawning(source) || (equip.cooldowns?.eff_electric_slippers ?? 0) > 0) return;
    equip.cooldowns = { ...(equip.cooldowns ?? {}), eff_electric_slippers: 1 };
    pushLog(G, `Electric Slippers: ${cardName(source.cardId)} slides in.`);
    eachBoard(G, otherPlayer(seatOf(source)), (c) => { damageUnit(G, c, 3, 'spirit', 'Electric Slippers'); });
  },
};

// Shadow Strike (Street Brawl): "go invisible on stamina use". Here the step in
// leaves it Shadowed for 1 turn, out of reach of anything aimed.
const eff_shadow_strike: AbilityDef = {
  id: 'eff_shadow_strike', trigger: 'onBearerStepIn', target: 'self',
  base: 3,
  run: (G, _ctx, { source }) => { if (source && !isRespawning(source)) addStatus(G, source, 'shadowed', 1, 1); },
};

const eff_veil_walker: AbilityDef = {
  id: 'eff_veil_walker', trigger: 'onBearerStepIn', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => {
    if (!source || isRespawning(source)) return;
    healUnit(G, source, 2, 'Veil Walker', { tag: 'regen' });
    addStatus(G, source, 'dome', 1, 1);
  },
};

// Cheat Death (canon T4 vitality): lethal damage leaves you briefly immune to
// death instead. TCG: Bullet Resist 2 while worn, and a hit that would fell
// the bearer from 2 HP or more leaves it at 1 HP (the incoming hook, read
// before any status). At 1 HP it can fall.
// Cheat Death (canon Vitality T4 passive: death immunity on a 90 s cooldown).
// Since 2026-11-16 (Patrick: "like a Victor ultimate, but by cooldown"): a hit
// that would fell the bearer leaves it at 1 HP, then the item waits
// CHEAT_DEATH_WAIT own turns. The save is the damage pipeline's (damage.ts,
// `cheatDeathReady`); here only its Bullet Resist and its wait.
const eff_cheat_death: AbilityDef = {
  id: 'eff_cheat_death', trigger: 'ongoing', target: 'self',
  base: 4,
  itemWait: CHEAT_DEATH_WAIT,
  resist: (_self, type) => (type === 'attack' ? 2 : 0),
  run: () => {},
};

// Indomitable (canon T4 vitality): the next stun, silence, sleep or immobilise
// is cleansed at once and leaves a barrier. TCG: Bullet and Spirit Resist 2
// while worn, and when hard CC lands on the bearer it is cleansed of it and
// gains Shield 4.
const eff_indomitable: AbilityDef = {
  id: 'eff_indomitable', trigger: 'onBearerCCSuffered', target: 'self',
  base: 4,
  resist: (_self, type) => (type === 'attack' || type === 'spirit' ? 2 : 0),
  run: (G, _ctx, { source }) => {
    if (!source || isRespawning(source)) return;
    const before = source.statuses.length;
    source.statuses = source.statuses.filter((s) => !CC_STATUSES.has(s.id));
    if (source.statuses.length < before) pushLog(G, `${cardName(source.cardId)} shrugs it off (Indomitable).`);
    addStatus(G, source, 'shield', 4, 999);
  },
};

// Juggernaut (canon T4 vitality): slow resistance, speed and regeneration, and
// enemies that shoot you lose fire rate. TCG: Enduring Speed's lines (its
// component: Retreat costs 1 less, cannot be Rooted), heal 2 at the start of
// your turn, and when the bearer takes bullet damage the enemy Active gets
// Bullet Power −2 for 2 turns.
const eff_juggernaut_regen: AbilityDef = {
  id: 'eff_juggernaut_regen', trigger: 'startOfTurn', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => { if (source) healUnit(G, source, 2, 'Juggernaut', { tag: 'regen' }); },
};
const eff_juggernaut: AbilityDef = {
  id: 'eff_juggernaut', trigger: 'onBearerDamagedByBullet', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => {
    if (!source) return;
    const shooter = G.players[otherPlayer(seatOf(source))].active;
    if (shooter && !isRespawning(shooter) && shooter.hp > 0) addStatus(G, shooter, 'weapon_power_down', 2, 2);
  },
};

// Plated Armor (canon T4 vitality): a chance to deflect bullets whole. TCG: the
// deflection is heavy Bullet Resist, 3 while worn.
const eff_plated_armor: AbilityDef = {
  id: 'eff_plated_armor', trigger: 'ongoing', target: 'self',
  base: 3,
  resist: (_self, type) => (type === 'attack' ? 3 : 0),
  run: () => {},
};

// Spellbreaker (canon T4 vitality): the next heavy spirit hit is cut hard.
// TCG: Debuff Reducer's line (its component: debuffs last 1 turn less), Spirit
// Resist 2 while worn, and a spirit hit of 3 or more on the bearer is halved,
// rounded up (the incoming hook, before the resist).
const eff_spellbreaker: AbilityDef = {
  id: 'eff_spellbreaker', trigger: 'ongoing', target: 'self',
  base: 2,
  resist: (_self, type) => (type === 'spirit' ? 2 : 0),
  incoming: (_self, amount, type) => (type === 'spirit' && amount >= 3 ? Math.ceil(amount / 2) : amount),
  run: () => {},
};

// Vampiric Burst (canon T4 vitality active): a burst of lifesteal, fire rate
// and ammo. TCG: your Active heals 4, gains Extra Attack 2 this turn and +3
// Bullet Power for 2 turns.
const eff_vampiric_burst: AbilityDef = {
  id: 'eff_vampiric_burst', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Vampiric Burst — your Active heals 4, gains Extra Attack 2 and +3 Bullet Power.',
  base: 4,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (!mine) return;
    healUnit(G, mine, 4, 'Vampiric Burst');
    grantExtraAttacks(mine, 2);
    pushLog(G, `${cardName(mine.cardId)} gains Extra Attack 2 (Vampiric Burst).`);
    addStatus(G, mine, 'weapon_power', 3, 2);
  },
};

// Arcane Surge (canon T2 spirit): after a dash-jump, the next ability has more
// spirit power. TCG: the dash is the step into the Active slot (as on Kinetic
// Dash): Sprint Boots' line (Retreat costs 1 less), and on stepping in +3
// Spirit Power for 1 turn.
const eff_arcane_surge: AbilityDef = {
  id: 'eff_arcane_surge', trigger: 'onBearerStepIn', target: 'self',
  base: 3,
  run: (G, _ctx, { source }) => { if (source && !isRespawning(source)) addStatus(G, source, 'spirit_power', 3, 1); },
};

// Duration Extender (canon T2 spirit): the imbued ability lasts longer. TCG:
// the bearer's own buffs of 2 turns or more last 1 turn longer (Superior
// Duration, its upgrade, stretches every buff by 2). Shields and permanent
// marks (99+) are left alone.
// Since 2026-11-16 the crowd control its bearer casts, of 2 turns or more,
// lasts 1 turn longer too (Disarming Hex, Cursed Relic, Naptime, Frozen
// Shelter's Root); the 1-turn kind is Superior Duration's.
const eff_duration_extender: AbilityDef = {
  id: 'eff_duration_extender', trigger: 'ongoing', target: 'self',
  base: 1,
  buffDuration: (_self, statusId, duration) =>
    (STATUSES_BY_ID[statusId]?.hvalue ?? 0) > 0 && duration >= 2 && duration < 99 ? duration + 1 : duration,
  ccDuration: (_self, _statusId, duration) => (duration >= 2 && duration < 99 ? duration + 1 : duration),
  run: () => {},
};

// Quicksilver Reload (canon T2 spirit): the imbued ability charges up bonus
// spirit damage and fire rate. TCG: after the bearer uses a skill, the enemy
// Active takes 1 spirit damage, and the bearer gains +1 Bullet Power for 1 turn.
const eff_quicksilver_reload: AbilityDef = {
  id: 'eff_quicksilver_reload', trigger: 'onBearerSkillUsed', target: 'enemyActive',
  base: 1,
  run: (G, ctx, args) => {
    mysticBurst(1, 'Quicksilver Reload')(G, ctx, args);
    if (args.source && !isRespawning(args.source)) addStatus(G, args.source, 'weapon_power', 1, 1);
  },
};

// Radiant Regeneration (canon T3 spirit): casting an ability heals you. TCG:
// after the bearer uses its skill or its ultimate, it heals 2.
const eff_radiant_regeneration: AbilityDef = {
  id: 'eff_radiant_regeneration', trigger: 'onBearerSkillUsed', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => { if (source) healUnit(G, source, 2, 'Radiant Regeneration', { tag: 'regen' }); },
};
const eff_radiant_regeneration_ult: AbilityDef = {
  id: 'eff_radiant_regeneration_ult', trigger: 'onBearerUltCast', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => { if (source) healUnit(G, source, 2, 'Radiant Regeneration', { tag: 'regen' }); },
};

// Torment Pulse (canon T3 spirit): pulses spirit damage at the two nearest
// enemies. TCG: at the end of your turn the enemy Active and the first enemy
// bench hero each take 1 spirit damage, in the bearer's proc frame.
const eff_torment_pulse: AbilityDef = {
  id: 'eff_torment_pulse', trigger: 'endOfTurn', target: 'self',
  base: 2,
  run: (G, _ctx, { source }) => {
    if (!source || isRespawning(source) || source.hp <= 0) return;
    const foe = G.players[otherPlayer(seatOf(source))];
    const standing = (c: CardInstance | null | undefined): c is CardInstance => !!c && !isRespawning(c) && c.hp > 0;
    const hit = [foe.active, foe.bench.find(standing)].filter(standing);
    withCast(source, 'proc', () => {
      for (const c of hit) damageUnit(G, c, 1, 'spirit', 'Torment Pulse', { tag: 'burst' });
    });
  },
};

// Focus Lens (canon T4 spirit active): Silence a target; part of the damage it
// takes during the Silence lands again when it ends. TCG: Silence any enemy for
// 2 turns, Spirit Resist −2 on it for 2 turns, and a Reverb of 2 that goes off
// at its next turn start: hard crowd control, two charges a match.
const eff_focus_lens: AbilityDef = {
  id: 'eff_focus_lens', trigger: 'onPlay', target: 'enemyAny',
  prompt: 'Focus Lens — Silence any enemy for 2 turns and leave it a Reverb.',
  base: 5,
  run: (G, _ctx, { target }) => {
    if (!target) return;
    addStatus(G, target, 'silenced', 1, 2);
    addStatus(G, target, 'spirit_resist_down', 3, 2);
    addStatus(G, target, 'reverb', 5, 1);
  },
};

// Lightning Scroll (canon T4 spirit): damage from your ultimate stuns and
// deals bonus spirit damage after a delay. TCG: after the bearer casts its
// ultimate, every enemy takes 3 spirit damage and the enemy Active is Stunned
// for 1 turn.
const eff_lightning_scroll: AbilityDef = {
  id: 'eff_lightning_scroll', trigger: 'onBearerUltCast', target: 'self',
  base: 3,
  run: (G, _ctx, { source }) => {
    if (!source) return;
    const enemy = G.players[otherPlayer(seatOf(source))];
    const struck = enemy.active;
    // A hero the ultimate itself dropped to 0 is not reaped yet: it is no target.
    for (const c of liveBoardCards(enemy)) if (c.hp > 0) damageUnit(G, c, 3, 'spirit', 'Lightning Scroll', { tag: 'burst' });
    if (struck && !isRespawning(struck) && struck.hp > 0) addStatus(G, struck, 'stun', 1, 1);
  },
};

// Mercurial Magnum (canon T4 spirit): Quicksilver Reload's charge, and bullets
// that deal spirit damage. TCG: +3 Spirit Power (on the card), after a skill 2
// spirit damage to the enemy Active, and after each swing 1 spirit damage to
// its target.
const eff_mercurial_magnum: AbilityDef = {
  id: 'eff_mercurial_magnum', trigger: 'onBearerSkillUsed', target: 'enemyActive',
  base: 2,
  run: mysticBurst(2, 'Mercurial Magnum'),
};
const eff_mercurial_magnum_shot: AbilityDef = {
  id: 'eff_mercurial_magnum_shot', trigger: 'onAttack', target: 'self',
  base: 1,
  run: spiritShot('Mercurial Magnum'),
};

// Scourge (canon T4 spirit active): spirit resist, debuff resist and an aura
// that burns enemies, on an ally. TCG: an ally is cleansed of its debuffs and
// gains Spirit Resist 3 for 2 turns, and every enemy takes {sp:2} spirit damage.
const eff_scourge: AbilityDef = {
  id: 'eff_scourge', trigger: 'onPlay', target: 'allyHero',
  prompt: 'Scourge — cleanse an ally, shield it from spirit and burn every enemy.',
  scalesSpirit: true, base: 2,
  run: (G, ctx, { target }) => {
    if (target) {
      cleanseDebuffs(target);
      addStatus(G, target, 'spirit_resist', 3, 2);
    }
    const dmg = 2 + activeSpi(G, ctx.movingPlayer);
    eachBoard(G, otherPlayer(ctx.movingPlayer), (c) => { damageUnit(G, c, dmg, 'spirit', 'Scourge'); });
  },
};

// Spirit Burn (canon T4 spirit): a heavy spirit hit sets off an explosion and
// a burn that cuts healing. TCG: +3 Spirit Power (on the card); when the
// bearer's skill / spell / ult deals 3 or more to an enemy, it takes 3 more
// spirit damage, then Bleed 2 and no healing for 2 turns.
const eff_spirit_burn: AbilityDef = {
  id: 'eff_spirit_burn', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  base: 3,
  run: (G, _ctx, { target, params }) => {
    const amount = params?.amount as number | undefined;
    if (!target || isRespawning(target) || !amount || amount < 3) return;
    damageUnit(G, target, 3, 'spirit', 'Spirit Burn', { tag: 'spirit_burn' });
    if (target.hp > 0) {
      addStatus(G, target, 'bleed', 2, 2);
      addStatus(G, target, 'healing_boost_down', 1, 2);
    }
    resolve(G);
  },
};

// ----- Added 2026-11-05: tier 5, Deadlock's 9,999-soul items (docs/card-design.md) -----
// Worn about two own turns, a tier-5 card earns its 24 souls with an effect
// that can decide a late match — a second attack and more, a stun or a wipe of
// buffs on the whole enemy side, a hit on every enemy at once — not with
// stats. The numbers come from the budget written beside each card.

// Haunting Shot (canon T5 weapon): the next bullet haunts — it cuts the
// enemy's damage, healing and speed, deals bonus spirit damage by its current
// health, and is big enough to pass through everyone in line. TCG: after each
// swing of the turn's attack (not a bounce, nor an ultimate's volley) every
// standing enemy hero takes spirit damage of a third of its HP, rounded up,
// then Bullet Power −2, Spirit Power −2 and no healing for 2 turns, and Rooted
// for 1 turn (slowed: no Retreat). Dealt in the bearer's proc frame, so no gear
// of its own fires on it.
const eff_haunting_shot: AbilityDef = {
  id: 'eff_haunting_shot', trigger: 'onAttack', target: 'self',
  base: 3,
  run: (G, _ctx, { source, params }) => {
    if (!source || params?.bounce || params?.volley || isRespawning(source)) return;
    for (const c of liveBoardCards(G.players[otherPlayer(seatOf(source))])) {
      if (!heroData(c) || c.hp <= 0) continue;
      damageUnit(G, c, Math.ceil(c.hp / 3), 'spirit', 'Haunting Shot', { tag: 'burst' });
      if (c.hp <= 0) continue;
      addStatus(G, c, 'weapon_power_down', 2, 2);
      addStatus(G, c, 'spirit_power_down', 2, 2);
      addStatus(G, c, 'healing_boost_down', 1, 2);
      addStatus(G, c, 'rooted', 1, 1);
    }
  },
};

// Infinite Rounds (canon T5 weapon): fire rate, and ammo that never runs out;
// its bullets often turn unavoidable, piercing through enemies and ignoring
// their bullet resist. TCG: the bearer gains Extra Attack 3 each turn (as
// Burst Fire grants one), and its swings pierce as Armor Piercer's do. Worn
// beside Armor Piercer it leaves the piercing to that card: a swing pierces once.
const eff_infinite_rounds: AbilityDef = {
  id: 'eff_infinite_rounds', trigger: 'startOfTurn', target: 'self',
  base: 3,
  run: (_G, _ctx, { source }) => { if (source) grantExtraAttacks(source, 3); },
};
const wearsArmorPiercer = (c: CardInstance | undefined) => !!c && wornItems(c).some((it) => it.cardId === 'armor_piercer');
const infiniteThrough = throughArmour('Infinite Rounds: through armour');
const infinitePierce = pierceBehind('Infinite Rounds');
const eff_infinite_rounds_pierce: AbilityDef = {
  id: 'eff_infinite_rounds_pierce', trigger: 'onAttack', target: 'self',
  base: 3,
  attackBonus: (self, target) => (wearsArmorPiercer(self) ? null : infiniteThrough(self, target)),
  run: (G, ctx, args) => { if (!wearsArmorPiercer(args.source)) infinitePierce(G, ctx, args); },
};

// Frostbite Charm (canon T5 spirit): the imbued ability gains spirit power,
// and what it damages is frozen and takes bonus damage. TCG: +4 Spirit Power
// (on the card); when the bearer's skill / spell / ult damages an enemy, it
// takes 7 more spirit damage and, still standing, is Stunned for 1 turn.
const eff_frostbite_charm: AbilityDef = {
  id: 'eff_frostbite_charm', trigger: 'onBearerSkillDamage', target: 'enemyActive',
  base: 7,
  run: (G, _ctx, { target }) => {
    if (!target || isRespawning(target) || target.hp <= 0) return;
    damageUnit(G, target, 7, 'spirit', 'Frostbite Charm', { tag: 'burst' });
    if (target.hp > 0) addStatus(G, target, 'stun', 1, 1);
    resolve(G);
  },
};

// Mystical Piano (canon T5 spirit active): after a short delay every enemy in
// a wide area is stunned and its stamina drained, then dazed. TCG: every enemy
// hero is Stunned for 2 turns and Rooted for 2 turns (no stamina, no Retreat):
// hard crowd control, two charges a match.
const eff_mystical_piano: AbilityDef = {
  id: 'eff_mystical_piano', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Mystical Piano — stun and root every enemy hero for 2 turns.',
  base: 2,
  run: (G, ctx) => {
    for (const c of liveBoardCards(G.players[otherPlayer(ctx.movingPlayer)])) {
      if (!heroData(c) || c.hp <= 0) continue;
      addStatus(G, c, 'stun', 1, 2);
      addStatus(G, c, 'rooted', 1, 2);
    }
  },
};

// Nullification Burst (canon T5 vitality active): a wave that strips every
// positive effect off the enemies it reaches and stops their stamina and their
// healing. TCG: every enemy hero loses its buffs (a Shield, Unstoppable, a
// Dome, a channel: every status that helps it), takes {sp:1} spirit damage,
// cannot be healed for 2 turns and is Rooted for 2 turns (no stamina, no
// Retreat): hard crowd control, two charges a match.
const eff_nullification_burst: AbilityDef = {
  id: 'eff_nullification_burst', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Nullification Burst — strip every enemy hero of its buffs, burn it, and stop its healing and its Retreat.',
  scalesSpirit: true, base: 1,
  run: (G, ctx) => {
    const dmg = 1 + activeSpi(G, ctx.movingPlayer);
    eachBoard(G, otherPlayer(ctx.movingPlayer), (c) => {
      if (!heroData(c) || c.hp <= 0) return;
      const before = c.statuses.length;
      c.statuses = c.statuses.filter((s) => (STATUSES_BY_ID[s.id]?.hvalue ?? 0) <= 0);
      if (c.statuses.length < before) pushLog(G, `${cardName(c.cardId)} loses its buffs (Nullification Burst).`);
      damageUnit(G, c, dmg, 'spirit', 'Nullification Burst');
      if (c.hp <= 0) return;
      addStatus(G, c, 'healing_boost_down', 1, 2);
      addStatus(G, c, 'rooted', 1, 2);
    });
  },
};

// Prism Blast (canon T5 spirit active): a void state, untargetable and
// invincible, while lasers turn round you and burn everything near. TCG: your
// Active gains Unstoppable for 1 turn (no damage, no crowd control lands), and
// every enemy takes {sp:7} spirit damage.
const eff_prism_blast: AbilityDef = {
  id: 'eff_prism_blast', trigger: 'onPlay', target: 'noTarget',
  prompt: 'Prism Blast — your Active turns untouchable and every enemy takes 7 spirit damage.',
  scalesSpirit: true, base: 7,
  run: (G, ctx) => {
    const mine = standingActive(G, ctx.movingPlayer);
    if (mine) {
      addStatus(G, mine, 'unstoppable', 1, 1);
      addStatus(G, mine, 'invulnerable', 1, 1);
    }
    const dmg = 7 + activeSpi(G, ctx.movingPlayer);
    eachBoard(G, otherPlayer(ctx.movingPlayer), (c) => { damageUnit(G, c, dmg, 'spirit', 'Prism Blast'); });
  },
};

// ----- Hero skills (docs/hero-design.md §8) -----
// A hero has one skill or one passive. A skill costs no souls: it waits
// SKILL_COOLDOWN after a use (4 for the ones that hit every enemy or deny a
// turn), and a charged one holds two uses; the hero uses one ability a turn. A number marked
// {sp:N} adds the hero's Spirit twice (2026-11-16): spi(source) here, the hero using it.

// The enemy Active, if it stands, read BEFORE a skill's damage: what the text
// puts on "the enemy Active" goes on the hero that was there, not on one an AI
// seat promoted into a slot the damage emptied.
function enemyActiveOf(G: GameState, pid: PlayerID): CardInstance | undefined {
  return standingActive(G, otherPlayer(pid));
}

// Mo & Krill — Sand Blast: blind the enemy carry so it can't shoot.
const skill_mo_krill: HeroAbilityDef = {
  id: 'skill_mo_krill', trigger: 'activate', target: 'enemyActive',
  name: 'Sand Blast',
  text: 'Deal {sp:1} spirit damage to the enemy Active and Disarm it 1 turn.',
  base: 1,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    if (!target) return;
    damageUnit(G, target, 1 + spi(source), 'spirit');
    addStatus(G, target, 'disarm', 1, 1);
  },
};

// Viscous — The Cube, his signature (Patrick's call, hero-design §5): one of
// his heroes takes no damage until his next turn. Invulnerable is not crowd
// control, so it ticks at the start of its owner's turn: put on for 1 turn on
// his turn, it covers the rival's turn and is gone when his next one begins.
// Since 2026-11-16 (Patrick: "when you're cubed you can't attack, retreat or
// use a skill, you receive no damage or status, and you heal"), Deadlock's own:
// the hero is encased (the Cube status) until your next turn, and heals.
// Since 2026-11-18 it is your Active, no choice (Patrick: "most skills should
// not have freedom of choosing hero, just active").
const skill_viscous: HeroAbilityDef = {
  id: 'skill_viscous', trigger: 'activate', target: 'noTarget', cooldown: 4,
  name: 'The Cube',
  text: 'Cube your Active until your next turn, and heal it {sp:3}.',
  base: 3,
  scalesSpirit: true,
  run: (G, ctx, { source }) => {
    const target = G.players[ctx.movingPlayer].active;
    if (!target || target.hp <= 0 || isRespawning(target)) return;
    healUnit(G, target, 3 + spi(source), 'The Cube');
    addStatus(G, target, 'cube', 1, 1);
  },
};

// Lady Geist — Essence Bomb: she bleeds herself to bomb the enemy Active
// (Patrick, 2026-11-16: "she just bombed the active … but she should deal
// more damage"), Deadlock's one-target nuke paid for in her own health. 4
// spirit damage less the 2 HP (0.5 each) is 3.0, the top of a wait-3 skill's
// 2–3 (hero-design.md §4); the HP she pays also feeds Soul Exchange.
const skill_lady_geist: HeroAbilityDef = {
  id: 'skill_lady_geist', trigger: 'activate', target: 'enemyActive', hpCost: 1,
  name: 'Essence Bomb',
  text: 'Lady Geist pays 1 HP: deal {sp:4} spirit damage to the enemy Active.',
  base: 4,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    if (target) damageUnit(G, target, 4 + spi(source), 'spirit', 'Essence Bomb');
  },
};

// Shiv — Serrated Knives: the bleed that was his free on-hit passive, now a
// thrown knife he pays for.
const skill_shiv: HeroAbilityDef = {
  id: 'skill_shiv', trigger: 'activate', target: 'enemyActive', cooldown: 4, charges: 2,
  name: 'Serrated Knives',
  text: 'Deal {sp:1} spirit damage to the enemy Active and Bleed 1 for 1 turn.',
  base: 1,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    if (!target) return;
    damageUnit(G, target, 1 + spi(source), 'spirit');
    addStatus(G, target, 'bleed', 1, 1);
  },
};

// Warden — Willpower: a barrier and a burst of speed. Swift is this turn's: a
// Retreat after it is free, and what is left is swept when the turn ends.
// Shield 2 since 2026-11-16 (Patrick: "Warden is pretty strong"): since the
// second swing, Swift is a free Retreat, worth its soul and its swap (1.5), so
// Shield 3 (1.8) put Willpower at 3.3, over a wait-3 skill's 2–3; Shield 2
// (1.2) brings it to 2.7.
const skill_warden: HeroAbilityDef = {
  id: 'skill_warden', trigger: 'activate', target: 'self',
  name: 'Willpower',
  text: 'Shield {sp:2} on Warden, and Swift.',
  base: 2,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    const t = target ?? source;
    if (!t) return;
    addStatus(G, t, 'shield', 2 + spi(source), 999);
    addStatus(G, t, 'swift', 1, 1);
  },
};

// Wraith — Full Auto: she spins up her gun. +2 Bullet Power for 2 of her turns.
const skill_wraith: HeroAbilityDef = {
  id: 'skill_wraith', trigger: 'activate', target: 'self',
  name: 'Full Auto',
  text: 'Wraith gets +{sp:2} Bullet Power for 2 turns.',
  base: 2,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    const t = target ?? source;
    if (t) addStatus(G, t, 'weapon_power', 2 + spi(source), 2);
  },
};

// Seven — Static Charge (Patrick, 2026-11-15: stuns that resolve after a
// turn, so the other side can answer them). The hit lands now; the Stun is a
// Charge that goes off after the enemy's next turn (statuses/ `charged`, put on
// for 2 turns: tickStartOfTurn). In that turn the charged side may take it off
// (Dispel Magic, Debuff Reducer) or walk the hero out of the lane, where the
// Stun costs it little. A turn denied, so it waits 4.
const skill_seven: HeroAbilityDef = {
  id: 'skill_seven', trigger: 'activate', target: 'enemyActive', cooldown: 4,
  name: 'Static Charge',
  text: 'Deal {sp:2} spirit damage to the enemy Active. After its next turn, it is Stunned 1 turn.',
  base: 2,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    if (!target) return;
    damageUnit(G, target, 2 + spi(source), 'spirit', 'Static Charge');
    addStatus(G, target, 'charged', 1, 2);
  },
};

// ----- Graves, and the units her kit raises (docs/hero-design.md, "Units") -----
// Deadlock's necromancer. Her Ghouls are cards here (Patrick, 2026-11-16): a
// Ghoul is shuffled into her side's deck, drawn like any card and played for
// 1 soul onto a free spot.

/** Ghouls a cast of Grasping Hands raises, and the cards a Ghoul's death
 *  takes off the top of the rival's deck. */
const GRASPING_HANDS_GHOULS = 2;
const GHOUL_DEATH_DISCARD = 1;

// Grasping Hands (Deadlock: a line of hands that damages and immobilizes, and
// summons a Ghoul). The hit and the trap land now; the Ghouls go into the deck.
const skill_graves: HeroAbilityDef = {
  id: 'skill_graves', trigger: 'activate', target: 'enemyActive', cooldown: 4,
  name: 'Grasping Hands',
  text: 'Deal {sp:2} spirit damage to the enemy Active and Root it 1 turn. Shuffle 2 Ghouls into your deck.',
  base: 2,
  scalesSpirit: true,
  run: (G, ctx, { source, target }) => {
    if (target) {
      damageUnit(G, target, 2 + spi(source), 'spirit', 'Grasping Hands');
      addStatus(G, target, 'rooted', 1, 1);
    }
    raiseIntoDeck(G, ctx.movingPlayer, GHOUL, GRASPING_HANDS_GHOULS, 'Grasping Hands');
  },
};

// The Ghoul's one line: destroyed, it takes a card off the top of the rival's
// deck (`millDeck`: a hero there goes back in instead). It is both what the
// card prints (a passive) and what `destroyUnit` runs (the unit's `death`).
const passive_ghoul: HeroAbilityDef = {
  id: 'passive_ghoul', trigger: 'ongoing', target: 'self',
  name: 'Death Rattle',
  text: 'When this Ghoul is destroyed, the enemy discards the top card of its deck.',
  base: GHOUL_DEATH_DISCARD,
  run: (G, _ctx, { source }) => {
    if (source) millDeck(G, otherPlayer(seatOf(source)), GHOUL_DEATH_DISCARD, 'Ghoul');
  },
};

// The Gravestone: while it stands, a Ghoul a turn.
const passive_gravestone: HeroAbilityDef = {
  id: 'passive_gravestone', trigger: 'startOfTurn', target: 'self',
  name: 'Borrowed Decree',
  text: 'At the start of your turn, shuffle the Ghouls Borrowed Decree printed into your deck. Any damage destroys the Gravestone.',
  base: 1,
  run: (G, _ctx, { source }) => {
    if (source) raiseIntoDeck(G, seatOf(source), GHOUL, source.tally?.passive_gravestone ?? 1, 'Gravestone');
  },
};

// Lash (Patrick, 2026-11-17, third pass: "his skill should be Grapple: leap from
// bench to Active, refresh attack, low cooldown; his attack becomes 1 BP + 3 SP
// if he moved from the bench to the Active this turn. So he can attack, retreat,
// leap, attack, retreat."). Grapple is the leap: from the bench he swings into
// the Active (a free swap his player chose, so it steps in), and his attack is
// ready again this turn. Ground Strike, his passive, is the slam: the turn he
// steps in from the bench, by any road, his attacks add {sp:3} spirit damage.
// Control 3 is the swap itself (docs/hero-design.md §4). The leap is open while
// Lash is on the bench and could take the front: he can step in, nothing roots
// him, and there is a standing, unrooted Active to trade with.
function leapOpen(G: GameState, pid: PlayerID, hero: CardInstance): boolean {
  const ps = G.players[pid];
  const front = ps.active;
  return hero.zone === 'bench' && !!front && !isRespawning(front) && !isBlocked(front, 'move')
    && !isBlocked(hero, 'move') && stepInCandidates(ps).some((b) => b.iid === hero.iid);
}
const skill_lash: HeroAbilityDef = {
  id: 'skill_lash', trigger: 'activate', target: 'noTarget', cooldown: 2,
  name: 'Grapple',
  text: 'Leap in from the bench; attack again.',
  base: 2,
  fromBench: true,
  aim: (G, pid, hero) => (leapOpen(G, pid, hero) ? { target: 'noTarget' } : null),
  run: (G, ctx, { source }) => {
    if (!source) return;
    const ps = G.players[ctx.movingPlayer];
    const was = ps.active;
    if (leapOpen(G, ctx.movingPlayer, source) && was) {
      pushLog(G, `Grapple: ${cardName(source.cardId)} leaps in for ${cardName(was.cardId)}.`);
      swapIntoActive(G, ps, source, { quiet: true });
    } else if (was !== source) { pushLog(G, 'Grapple fizzled.'); return; }
    // The attack refreshed: an attack he made this turn no longer counts. Cast
    // again from the Active (Echo Shard), only this half happens: one more swing.
    if (G.attackers?.includes(source.iid)) {
      G.attackers = G.attackers.filter((iid) => iid !== source.iid);
      pushLog(G, `${cardName(source.cardId)} may attack again this turn.`);
    }
  },
};

// The slam: Deadlock's Ground Strike hits harder the farther he falls; here the
// fall is the move in from the bench. Read off `steppedInTurn` (every road from
// the bench marks it), so a Retreat or a promotion counts too. Each swing of
// that turn adds it, as Flight's spirit does (`status_flying`); a Ricochet
// bounce is the bullet alone.
const passive_lash_ground_strike: HeroAbilityDef = {
  id: 'passive_lash_ground_strike', trigger: 'onAttack', target: 'self',
  attackRule: true,
  name: 'Ground Strike',
  text: 'The turn Lash steps in from the bench, his attacks deal {sp:3} more spirit damage.',
  base: 3,
  scalesSpirit: true,
  attackSpirit: (G, self) => (self.steppedInTurn === G.turnNumber && self.zone === 'active' ? 3 + spi(self) : 0),
  run: (G, _ctx, { source, target, params }) => {
    if (!source || !target || params?.bounce || target.hp <= 0 || isRespawning(target)) return;
    const n = passive_lash_ground_strike.attackSpirit!(G, source);
    if (n > 0) damageUnit(G, target, n, 'spirit', 'Ground Strike', { source, cast: 'proc' });
  },
};

// Yamato — Flying Slash: she grapples onto the enemy Active (any enemy, bench
// too, until 2026-11-18; Patrick: "should be just active").
const skill_yamato: HeroAbilityDef = {
  id: 'skill_yamato', trigger: 'activate', target: 'enemyActive',
  name: 'Flying Slash',
  text: 'Deal {sp:2} spirit damage to the enemy Active.',
  base: 2,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    if (target) damageUnit(G, target, 2 + spi(source), 'spirit');
  },
};

// Dynamo — Rejuvenating Aurora (Patrick, 2026-11-16: "should heal a lot, cuz
// most of the time it is the Active that got hurt, but still an AoE heal"): his
// channelled heal on himself and every ally near him, here one heal on every
// hero of his side. Priced on the hero it mostly lands on: 5 + Spirit (6.5 at
// the budget's Spirit 1.5) is 3.3 points on a hurt Active alone, and the
// budget's area heal (Healing Nova's: each hero × 0.4 for the share that
// lands) reads (5 + 1.5) × 3 × 0.5 × 0.4 = 3.9 — the 3–4.5 of a skill that
// waits 4. No charges: Deadlock gives it none (cooldown 48 s, its longest).
// docs/hero-design.md, Dynamo.
const skill_dynamo: HeroAbilityDef = {
  id: 'skill_dynamo', trigger: 'activate', target: 'noTarget', cooldown: 4,
  name: 'Rejuvenating Aurora',
  text: 'Your heroes heal {sp:5} each and get +1 Bullet Power for 2 turns.',
  base: 5,
  scalesSpirit: true,
  run: (G, ctx, { source }) => {
    const heal = 5 + spi(source);
    for (const c of liveBoardCards(G.players[ctx.movingPlayer])) {
      healUnit(G, c, heal, 'Rejuvenating Aurora');
      addStatus(G, c, 'weapon_power', 1, 2);
    }
  },
};

// Kelvin — Frost Grenade (Patrick, 2026-11-17: "should damage X to active hero
// and heal self X"): one grenade at the enemy Active, and Kelvin heals the
// same X. Both grow with his Spirit (counted twice, as a skill's is).
const skill_kelvin: HeroAbilityDef = {
  id: 'skill_kelvin', trigger: 'activate', target: 'enemyActive', cooldown: 4, charges: 2,
  name: 'Frost Grenade',
  text: 'Deal {sp:2} spirit damage to the enemy Active and heal Kelvin {sp:2}.',
  base: 2,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    const x = 2 + spi(source);
    if (target) damageUnit(G, target, x, 'spirit', 'Frost Grenade');
    if (source) healUnit(G, source, x, 'Frost Grenade');
  },
};

// Paige — Plot Armor: shields your Active and boosts its gun (one of your
// heroes until 2026-11-18; Patrick: "just active").
const skill_paige: HeroAbilityDef = {
  id: 'skill_paige', trigger: 'activate', target: 'noTarget',
  name: 'Plot Armor',
  text: 'Give your Active Shield {sp:2} and +1 Bullet Power for 2 turns.',
  base: 2,
  scalesSpirit: true,
  run: (G, ctx, { source }) => {
    const target = G.players[ctx.movingPlayer].active;
    if (!target || target.hp <= 0 || isRespawning(target)) return;
    addStatus(G, target, 'shield', 2 + spi(source), 999);
    addStatus(G, target, 'weapon_power', 1, 2);
  },
};

// Rem — Tag Along (Patrick, 2026-11-09): she rides on another standing hero of
// her side, bench or Active, as equipment for 2 of her owner's turns, and it
// heals 4✦ and gets +2 Bullet Power, flat (2026-11-18: it was 1 + her Spirit,
// printed as half of twice it, and Patrick wants no halves); then she returns to her bench (the engine's ride, `rideOn` and
// `returnRemToBench` in death.ts: her bench slot kept for her, the first free
// one when she rode from the lane, the rescue when her bearer falls). Riding
// off from the lane leaves it to be filled as when an Active falls.
const TAG_ALONG_TURNS = 2;
const TAG_ALONG_BP = 2;
const skill_rem: HeroAbilityDef = {
  id: 'skill_rem', trigger: 'activate', target: 'allyHero', excludeSelf: true,
  name: 'Tag Along',
  text: 'Rem rides on one of your heroes for 2 turns, healing it {sp:4} and giving it +2 Bullet Power, then returns to your bench.',
  base: 4,
  scalesSpirit: true,
  run: (G, ctx, { source, target }) => {
    if (!source || !target || target === source) return;
    healUnit(G, target, 4 + spi(source), 'Tag Along');
    // The rider is flat; the heal is the number that scales (CLAUDE.md: a rider may stay flat).
    addStatus(G, target, 'weapon_power', TAG_ALONG_BP, TAG_ALONG_TURNS);
    rideOn(G, G.players[ctx.movingPlayer], source, target, TAG_ALONG_TURNS);
  },
};

// Sinclair — Rabbit Hex: the engine's rabbit (no attack, no abilities) for the
// rival's next turn. Its +1 damage rider went on 2026-11-16 (Patrick: one
// rule); a turn denied is the 3 points of a skill that waits 4 by itself.
const skill_sinclair: HeroAbilityDef = {
  id: 'skill_sinclair', trigger: 'activate', target: 'enemyActive', cooldown: 4,
  name: 'Rabbit Hex',
  text: 'Deal {sp:1} spirit damage to the enemy Active and turn it into a Rabbit for 1 turn.',
  base: 3,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    if (!target) return;
    damageUnit(G, target, 1 + spi(source), 'spirit', 'Rabbit Hex');
    if (target.hp > 0) addStatus(G, target, 'rabbit', 1, 1);
  },
};

// Silver — Boot Kick: a dash-kick that marks its target. Vulnerable is the
// doc's "takes +1 damage" (Bullet Resist −1 and Spirit Resist −1, as Eternal
// Night's), for 2 turns; the kick lands first, so the mark is for what follows.
const skill_silver: HeroAbilityDef = {
  id: 'skill_silver', trigger: 'activate', target: 'enemyActive', cooldown: 4,
  name: 'Boot Kick',
  text: 'Deal {bp:0} bullet damage to the enemy Active. It is Vulnerable 2 turns.',
  base: 0,
  run: (G, _ctx, { source, target }) => {
    if (!target) return;
    // A kick with her gun's weight: her Bullet Power (1 + half of it until 2026-11-18: no halves).
    damageUnit(G, target, source ? effectiveAtk(source) : 0, 'attack', 'Boot Kick');
    addStatus(G, target, 'bullet_resist_down', 1, 2);
    addStatus(G, target, 'spirit_resist_down', 1, 2);
  },
};

// ----- Hero passives (always on, no cast) -----

// Victor — Aura of Suffering: while he stands in the Active slot, his own turn
// opens with spirit damage to the enemy Active and 1 to Victor himself (every
// enemy at 1 + his Spirit until 2026-11-18: the half went, and with it the
// area; 1 + twice his Spirit on the one hero in his lane) — and what
// he takes charges his ultimate (it counts the damage he takes). In a proc
// frame of his: a kill is his, and nothing he wears reacts to it.
const passive_victor_aura: HeroAbilityDef = {
  id: 'passive_victor_aura', trigger: 'startOfTurn', target: 'self',
  name: 'Aura of Suffering',
  text: 'While Victor is Active, at the start of your turn deal {sp:1} spirit damage to the enemy Active and 1 to Victor.',
  run: (G, ctx, { source }) => {
    if (!source || isRespawning(source) || source.hp <= 0) return;
    const found = findCardOnBoard(G, source.iid);
    if (!found || found.card !== source || source.zone !== 'active') return;
    withCast(source, 'proc', () => {
      const foe = G.players[otherPlayer(ctx.movingPlayer)].active;
      if (foe && foe.hp > 0 && !isRespawning(foe)) damageUnit(G, foe, 1 + spi(source), 'spirit', 'Aura of Suffering', { source });
      damageUnit(G, source, 1, 'spirit', 'Aura of Suffering', { source });
    });
  },
};

// Mirage — Djinn's Mark: each swing marks its target (a Ricochet bounce marks
// the hero it reaches too), the timer starting over with each mark; the mark
// that makes DJINN_CAP detonates them all. One that runs out of time fades.
const passive_mirage_djinns_mark: HeroAbilityDef = {
  id: 'passive_mirage_djinns_mark', trigger: 'onAttack', target: 'self',
  name: "Djinn's Mark",
  text: "Each attack adds a Djinn's Mark to the target (max 3). The third mark detonates them all: deal {sp:6} spirit damage.",
  run: (G, _ctx, { source, target }) => {
    if (!source || !target) return;
    // A swing that drops its target, or Mirage himself (Return Fire), marks
    // nothing: the fallen hero's statuses go with the kill when the attack resolves.
    if (target.hp <= 0 || source.hp <= 0 || isRespawning(target)) return;
    addStatus(G, target, 'djinns_mark', 1, 3);
    const mark = target.statuses.find((s) => s.id === 'djinns_mark');
    if (mark && mark.value >= DJINN_CAP) {
      target.statuses = target.statuses.filter((s) => s !== mark);
      pushLog(G, `${cardName(target.cardId)} — Djinn's Mark detonates.`);
      damageUnit(G, target, 6 + spi(source), 'spirit', "Djinn's Mark", { tag: 'djinns_mark', stacks: mark.value, source, cast: 'proc' });
    }
  },
};

const passive_abrams_heal: HeroAbilityDef = {
  id: 'passive_abrams_heal', trigger: 'startOfTurn', target: 'self',
  name: 'Infernal Resilience',
  text: 'At the start of your turn, if Abrams is Active, he heals {sp:1}.',
  run: (G, _ctx, { source }) => {
    if (!source) return;
    const found = findCardOnBoard(G, source.iid);
    if (found && found.card === source && source.zone === 'active') {
      healUnit(G, source, 1 + spi(source), 'Infernal Resilience', { tag: 'regen' });
    }
  },
};

// Haze — Fixation (Patrick, 2026-11-16: "some passives are too complicated:
// Haze can just be +X when the target is damaged"). Her swings deal +1 bullet
// damage to an enemy below full HP: Headshot Booster's mirror ("+2 to an enemy
// at full HP"). The stacks it replaces (+1 a swing on one target, up to +2,
// gone when it left the lane) came to 6 over three swings at Attack 1; this
// comes to 5 or 6 (nothing on a first swing at a hero still whole), so the
// value holds. docs/hero-design.md, Haze.
const passive_haze_fixation: HeroAbilityDef = {
  id: 'passive_haze_fixation', trigger: 'ongoing', target: 'self',
  name: 'Fixation',
  text: "Haze's attacks deal +{bp:0} bullet damage to an enemy below full HP.",
  attackBonus: (self, target) => {
    if (!target || target.hp <= 0 || target.hp >= target.hpMax) return null;
    const amount = effectiveAtk(self); // {bp:0}: her Bullet Power (1 + half of it until 2026-11-18)
    return { amount, label: `Fixation +${amount}` };
  },
  run: () => {},
};

// Vindicta (Patrick, 2026-11-16): Assassinate is her skill and Flight her
// ultimate. Until then Flight was a passive and Assassinate the ultimate.

// Assassinate — the snipe. Charged, as in Deadlock (2 charges, her longest
// cooldown): two shots held, and each takes 5 turns to come back.
// Since 2026-11-18 it snipes the enemy Active (any enemy, bench too, until then;
// Patrick: "most skills should not have freedom of choosing hero, just active").
const skill_vindicta: HeroAbilityDef = {
  id: 'skill_vindicta', trigger: 'activate', target: 'enemyActive', cooldown: 5, charges: 2,
  name: 'Assassinate',
  text: 'Snipe the enemy Active: deal {sp:3} spirit damage.',
  base: 3,
  scalesSpirit: true,
  run: (G, _ctx, { source, target }) => {
    if (target) damageUnit(G, target, 3 + spi(source), 'spirit', 'Assassinate');
  },
};

// What the Flying status carries (statuses/ `flying`: `ability`): the flier's
// swing also lands 1 + Spirit spirit damage (Deadlock's Flight: "your weapon
// deals bonus spirit damage"; her old passive). Not on a Ricochet bounce: the
// bounce is the bullet alone.
const status_flying: AbilityDef = {
  id: 'status_flying', trigger: 'onAttack', target: 'self',
  base: 1,
  run: (G, _ctx, { source, target, params }) => {
    if (!source || !target || params?.bounce || target.hp <= 0 || isRespawning(target)) return;
    damageUnit(G, target, 1 + effectiveSpirit(source), 'spirit', 'Flight', { source, cast: 'proc' });
  },
};

// Drifter (Patrick, 2026-11-18: "passive, attack heal him up"; "attack: deal
// x damage, + x when enemy is below half HP"). Two rules about his swing:
// Bloodscent, the passive row, heals him his Bullet Power after each attack
// (not on a Ricochet bounce, as Bullet Lifesteal); Rend, printed with his
// Attack, adds his Bullet Power again on a hero below half HP. Until then
// Bloodscent was the one rule, +1 and half his Bullet Power below half HP.
// docs/hero-design.md, Drifter.
const passive_drifter_bloodscent: HeroAbilityDef = {
  id: 'passive_drifter_bloodscent', trigger: 'onAttack', target: 'self',
  name: 'Bloodscent',
  text: 'After Drifter attacks, he heals {bp:0}.',
  run: (G, _ctx, { source, target, params }) => {
    if (!source || params?.bounce || source.hp <= 0) return;
    healUnit(G, source, effectiveAtk(source), 'Bloodscent', { tag: 'lifesteal', from: target });
  },
};
const passive_drifter_rend: HeroAbilityDef = {
  id: 'passive_drifter_rend', trigger: 'ongoing', target: 'self',
  attackRule: true,
  name: 'Rend',
  text: 'His attacks deal +{bp:0} bullet damage to a hero below half HP.',
  attackBonus: (self, target) => {
    if (!target || !heroData(target) || !belowHalf(target)) return null;
    const amount = effectiveAtk(self); // {bp:0}: his Bullet Power again
    return { amount, label: `Rend +${amount}` };
  },
  run: () => {},
};

// ----- Ultimates -----
// Buttons printed on the hero card: `source` is the hero using it (its own, or
// Sinclair casting a copy as his own), and the cast frame's source too, so
// `ultSpi` scales it. `base` here is the AI heuristic's magnitude proxy, same as
// everywhere else. Each is one or two effects, as the hero doc writes it.

// The attack of the hero using an ultimate, as its card shows it (Haze's Bullet Dance).
function ultAtk(): number {
  const src = currentCast()?.source;
  return src ? effectiveAtk(src) : 0;
}

// The enemy heroes standing, read before an ultimate's damage (see enemyActiveOf).
function enemiesOf(G: GameState, pid: PlayerID): CardInstance[] {
  return liveBoardCards(G.players[otherPlayer(pid)]).filter((c) => !!heroData(c) && c.hp > 0);
}

const eff_ult_abrams: AbilityDef = {
  id: 'eff_ult_abrams', trigger: 'onPlay', target: 'enemyActive',
  base: 6,
  run: (G, _ctx, { target }) => {
    if (!target) return;
    damageUnit(G, target, 6 + ultSpi(), 'spirit', 'Seismic Impact');
    addStatus(G, target, 'stun', 1, 1);
  },
};
// Singularity: one turn that stuns every enemy, then the pull's damage.
const eff_ult_dynamo: AbilityDef = {
  id: 'eff_ult_dynamo', trigger: 'onPlay', target: 'noTarget',
  base: 2,
  run: (G, ctx) => {
    const foes = enemiesOf(G, ctx.movingPlayer);
    for (const c of foes) addStatus(G, c, 'stun', 1, 1);
    const dmg = 2 + ultSpi();
    for (const c of foes) damageUnit(G, c, dmg, 'spirit', 'Singularity');
    resolve(G);
  },
};
// Bullet Dance: Haze's Attack, as bullet damage, at every enemy — it grows as
// she does (+3 Attack a level). Bullets, but no swing: nothing rides on it.
const eff_ult_haze: AbilityDef = {
  id: 'eff_ult_haze', trigger: 'onPlay', target: 'noTarget',
  base: 3,
  run: (G, ctx) => {
    const dmg = ultAtk();
    eachBoard(G, otherPlayer(ctx.movingPlayer), (c) => { damageUnit(G, c, dmg, 'attack', 'Bullet Dance'); });
  },
};
const eff_ult_kelvin: AbilityDef = {
  id: 'eff_ult_kelvin', trigger: 'onPlay', target: 'noTarget',
  base: 4,
  run: (G, ctx) => {
    const heal = 4 + ultSpi();
    for (const c of liveBoardCards(G.players[ctx.movingPlayer])) healUnit(G, c, heal, 'Frozen Shelter');
    const front = enemyActiveOf(G, ctx.movingPlayer);
    if (front) addStatus(G, front, 'rooted', 1, 2);
  },
};
// Soul Exchange: Lady Geist and the enemy Active trade their HP (each takes no
// more than its own max HP holds, so the swap knocks nobody out), then she hits
// it. The lower she has dropped, the harder it flips the duel.
const eff_ult_lady_geist: AbilityDef = {
  id: 'eff_ult_lady_geist', trigger: 'onPlay', target: 'enemyActive',
  base: 3,
  run: (G, _ctx, { source, target }) => {
    if (!target || !source || isRespawning(source) || source.hp <= 0) return;
    const mine = source.hp;
    source.hp = Math.min(target.hp, source.hpMax);
    target.hp = Math.min(mine, target.hpMax);
    pushLog(G, `Soul Exchange: ${cardName(source.cardId)} and ${cardName(target.cardId)} swap HP.`);
    damageUnit(G, target, 3 + ultSpi(), 'spirit', 'Soul Exchange');
  },
};
// Death Slam (Patrick, 2026-11-17: "pick one hero, return to player hand; it
// can be AOE if he has the Expansion"): Lash lifts an enemy hero off the board:
// it goes back to its player's hand, and its items are shuffled into their deck
// (Patrick: "back to deck"), to be drawn and paid for again (`bounceToHand`). Expansion widens it as it widens a skill's hit:
// Mystic Expansion lifts the heroes next to it on the board too, Greater
// Expansion every enemy hero. The Cube holds its hero down; a Counterspell
// stops it for its hero (the one aimed at, in useSkill; the rest, here).
// Since 2026-11-18 it lifts the enemy Active (any enemy hero until then;
// Patrick: "just active"); Expansion still widens it.
const eff_ult_lash: AbilityDef = {
  id: 'eff_ult_lash', trigger: 'onPlay', target: 'enemyActive',
  base: 6,
  run: (G, ctx, { source, target }) => {
    if (!target) return;
    const enemyPid = otherPlayer(ctx.movingPlayer);
    const enemy = G.players[enemyPid];
    const worn = source ? wornItems(source).map((it) => it.cardId) : [];
    const liftable = (c: CardInstance | null | undefined): c is CardInstance =>
      !!c && !isRespawning(c) && c.hp > 0 && CARDS_BY_ID[c.cardId]?.type === 'hero';
    let lifted: CardInstance[] = [target];
    if (worn.includes('greater_expansion')) {
      lifted = [target, ...[enemy.active, ...enemy.bench].filter((c): c is CardInstance => liftable(c) && c !== target)];
    } else if (worn.includes('mystic_expansion')) {
      lifted = [target, ...boardNeighbours(G, enemyPid, target).filter(liftable)];
    }
    for (const hero of lifted) {
      if (!liftable(hero)) continue;
      if (hero !== target && counterspellStops(G, hero)) continue;
      if (hero.statuses.some((s) => s.id === 'cube')) { pushLog(G, `Death Slam cannot lift ${cardName(hero.cardId)} out of The Cube.`); continue; }
      pushLog(G, `Death Slam lifts ${cardName(hero.cardId)} off the board.`);
      bounceToHand(G, enemy, hero);
    }
    // The slam lands on the rest: {sp:1} to every enemy still on the board.
    const slam = 1 + ultSpi();
    eachBoard(G, enemyPid, (c) => { if (c.hp > 0 && !isRespawning(c) && !lifted.includes(c)) damageUnit(G, c, slam, 'spirit', 'Death Slam'); });
    resolve(G);
  },
};
const eff_ult_mo_krill: AbilityDef = {
  id: 'eff_ult_mo_krill', trigger: 'onPlay', target: 'enemyActive',
  base: 4,
  run: (G, ctx, { source, target }) => {
    if (!target) return;
    const dealt = damageUnit(G, target, 4 + ultSpi(), 'spirit', 'Combo', { tag: 'combo' });
    const mk = ultCaster(G, ctx.movingPlayer, source, 'hero_mo_krill');
    if (mk && dealt > 0) healUnit(G, mk, dealt, 'Combo', { tag: 'lifesteal', from: target });
    addStatus(G, target, 'stun', 1, 1);
  },
};
const eff_ult_paige: AbilityDef = {
  id: 'eff_ult_paige', trigger: 'onPlay', target: 'noTarget',
  base: 3,
  run: (G, ctx) => {
    const s = ultSpi();
    for (const c of liveBoardCards(G.players[ctx.movingPlayer])) healUnit(G, c, 3 + s, 'Rallying Charge');
    eachBoard(G, otherPlayer(ctx.movingPlayer), (c) => { damageUnit(G, c, 2 + s, 'spirit', 'Rallying Charge'); });
  },
};
// Naptime: a Sleep is a Stun for each of its turns (hero-design §3).
const eff_ult_rem: AbilityDef = {
  id: 'eff_ult_rem', trigger: 'onPlay', target: 'enemyActive',
  base: 4,
  run: (G, _ctx, { target }) => {
    if (!target) return;
    damageUnit(G, target, 2 + ultSpi(), 'spirit', 'Naptime');
    if (target.hp > 0 && !isRespawning(target)) addStatus(G, target, 'sleep', 1, 2); // after the hit, so the hit does not wake it
  },
};
// Storm Cloud is a channel (Patrick, 2026-11-15): Seven is locked in it for 2
// turns, and at the end of each of them it deals 2 + his Spirit to every enemy
// (`casting`, tickCastingPulses) — the first as the turn he starts it ends,
// the second after the enemy's turn, in which a Stun on him ends the channel
// (addStatus). Sinclair's copy channels on Sinclair.
const STORM_CLOUD = { pulse: 2, turns: 2 } as const;
const eff_ult_seven: AbilityDef = {
  id: 'eff_ult_seven', trigger: 'onPlay', target: 'noTarget',
  base: STORM_CLOUD.pulse,
  run: (G, ctx, { source }) => {
    const seven = ultCaster(G, ctx.movingPlayer, source, 'hero_seven');
    if (seven) addStatus(G, seven, 'casting', STORM_CLOUD.pulse, STORM_CLOUD.turns);
  },
};
// Killing Blow keeps its condition (hero-design §3): the hit, then a target it
// has left below half HP is knocked out.
const eff_ult_shiv: AbilityDef = {
  id: 'eff_ult_shiv', trigger: 'onPlay', target: 'enemyActive',
  base: 5,
  run: (G, _ctx, { target }) => {
    if (!target) return;
    damageUnit(G, target, 5 + ultSpi(), 'spirit', 'Killing Blow');
    if (target.hp > 0 && !isRespawning(target) && belowHalf(target)) {
      damageUnit(G, target, 999, 'pure', 'Killing Blow', { tag: 'execute' });
    }
  },
};
// Audience Participation: the enemy Active's ultimate, cast at once as
// Sinclair's own — his souls, his Spirit, aimed as that ultimate aims (`aim`).
// Nothing to copy (no enemy Active, one with no ultimate, another Sinclair's,
// or an ultimate that is an optional trigger: Victor's) and it cannot be used.
function copiedUlt(G: GameState, pid: PlayerID): AbilityDef | undefined {
  const front = standingActive(G, otherPlayer(pid));
  const id = front ? heroData(front)?.ult : undefined;
  const copied = id && id !== 'eff_ult_sinclair' ? getAbility(id) : undefined;
  // An optional trigger (Victor's revive) has no "at once": nothing to cast.
  return copied?.optional ? undefined : copied;
}
// Borrowed Decree (Deadlock: gravestones that raise Ghouls). A Gravestone is a
// unit: it takes a spot on the bench, so the ultimate needs a free one (`aim`
// answers null without: it cannot be used). It makes a Ghoul a turn while it
// stands, and anything that damages it destroys it (1 HP).
const eff_ult_graves: AbilityDef = {
  id: 'eff_ult_graves', trigger: 'onPlay', target: 'noTarget',
  base: 3,
  aim: (G, pid) => (freeBenchSlot(G.players[pid]) === undefined ? null : { target: 'noTarget' }),
  run: (G, ctx) => {
    const stone = raiseUnit(G, G.players[ctx.movingPlayer], GRAVESTONE);
    // {sp:0} Ghouls a turn: Graves' Spirit (1 + half of it until 2026-11-18: no halves), set as the stone is raised.
    if (stone) stone.tally = { ...stone.tally, passive_gravestone: ultSpi() };
  },
};
const eff_ult_sinclair: AbilityDef = {
  id: 'eff_ult_sinclair', trigger: 'onPlay', target: 'noTarget',
  base: 4,
  aim: (G, pid, hero) => {
    const copied = copiedUlt(G, pid);
    return copied ? abilityAim(G, pid, hero, copied) : null;
  },
  run: (G, ctx, { source, target }) => {
    const copied = copiedUlt(G, ctx.movingPlayer);
    if (!copied || !source) { pushLog(G, 'Audience Participation: no enemy ultimate to copy.'); return; }
    pushLog(G, `Audience Participation: ${cardName(source.cardId)} casts ${cardName(ultimateCard(copied.id)?.id ?? copied.id)}.`);
    copied.run(G, ctx, { source, target });
  },
};
// Flight (Patrick, 2026-11-16): she takes to the air for FLIGHT_TURNS turns —
// the Flying status: 1 hit in 3 on her misses, and her attacks add spirit
// damage. Sinclair's copy flies Sinclair.
const eff_ult_vindicta: AbilityDef = {
  id: 'eff_ult_vindicta', trigger: 'onPlay', target: 'noTarget',
  base: FLIGHT_TURNS,
  run: (G, ctx, { source }) => {
    const flier = ultCaster(G, ctx.movingPlayer, source, 'hero_vindicta');
    if (flier) addStatus(G, flier, 'flying', 1, FLIGHT_TURNS);
  },
};
const eff_ult_viscous: AbilityDef = {
  id: 'eff_ult_viscous', trigger: 'onPlay', target: 'noTarget',
  base: 2,
  run: (G, ctx) => {
    const front = enemyActiveOf(G, ctx.movingPlayer);
    const dmg = 2 + ultSpi();
    eachBoard(G, otherPlayer(ctx.movingPlayer), (c) => { damageUnit(G, c, dmg, 'spirit', 'Goo Ball'); });
    if (front) addStatus(G, front, 'stun', 1, 1);
  },
};
// Shadow Transformation: +3 Bullet Power and Unstoppable (no crowd control) for
// two of her turns — both buffs tick at the start of her turns.
const eff_ult_yamato: AbilityDef = {
  id: 'eff_ult_yamato', trigger: 'onPlay', target: 'self',
  base: 3,
  run: (G, _ctx, { source, target }) => {
    const t = target ?? source;
    if (!t) return;
    addStatus(G, t, 'weapon_power', 3 + ultSpi(), 2);
    addStatus(G, t, 'unstoppable', 1, 2);
  },
};
const eff_ult_wraith: AbilityDef = {
  id: 'eff_ult_wraith', trigger: 'onPlay', target: 'enemyActive',
  base: 5,
  run: (G, _ctx, { target }) => {
    if (!target) return;
    damageUnit(G, target, 5 + ultSpi(), 'spirit', 'Telekinesis');
    addStatus(G, target, 'stun', 1, 1);
  },
};
// Last Stand: one drain from the enemy Active, Warden healing what it dealt.
const eff_ult_warden: AbilityDef = {
  id: 'eff_ult_warden', trigger: 'onPlay', target: 'enemyActive',
  base: 6,
  run: (G, ctx, { source, target }) => {
    if (!target) return;
    const dealt = damageUnit(G, target, 6 + ultSpi(), 'spirit', 'Last Stand');
    const warden = ultCaster(G, ctx.movingPlayer, source, 'hero_warden');
    if (warden && dealt > 0) healUnit(G, warden, dealt, 'Last Stand', { tag: 'lifesteal', from: target });
  },
};
// Traveler: Mirage, in the Active slot, trades places with the bench ally the
// player picks (a free swap: it steps in), and both get Shield 2. Away from the
// lane there is nobody to swap with, so it cannot be used.
const eff_ult_mirage: AbilityDef = {
  id: 'eff_ult_mirage', trigger: 'onPlay', target: 'allyBench',
  base: 2,
  aim: (G, pid, hero) => (G.players[pid].active === hero ? { target: 'allyBench', excludeSelf: true } : null),
  run: (G, ctx, { source, target }) => {
    const ps = G.players[ctx.movingPlayer];
    if (!source || !target || ps.active !== source) { pushLog(G, 'Traveler fizzled.'); return; }
    if (!swapIntoActive(G, ps, target, { quiet: true })) { pushLog(G, 'Traveler fizzled.'); return; }
    const shield = 2 + ultSpi();
    addStatus(G, source, 'shield', shield, 999);
    addStatus(G, target, 'shield', shield, 999);
    pushLog(G, `Traveler: ${cardName(source.cardId)} swaps with ${cardName(target.cardId)} (Shield ${shield} each).`);
  },
};
// Eternal Night (Patrick, 2026-11-18: "disable skill for all enemy heroes,
// besides the active"): night falls on the enemy's back line. Every enemy hero
// but the Active is Silenced 2 turns (no skill, no ultimate) and takes {sp:2}
// spirit damage, the number that scales. Until then it was 5✦ on the enemy
// Active, which took +1 damage for 3 turns. docs/hero-design.md, Drifter.
const ETERNAL_NIGHT_TURNS = 2;
const eff_ult_drifter: AbilityDef = {
  id: 'eff_ult_drifter', trigger: 'onPlay', target: 'noTarget',
  base: 2,
  run: (G, ctx) => {
    const enemy = G.players[otherPlayer(ctx.movingPlayer)];
    const dark = enemy.bench.filter((c): c is CardInstance => !!c && c.hp > 0 && !isRespawning(c) && !!heroData(c) && !isUnit(c));
    for (const c of dark) {
      addStatus(G, c, 'silenced', 1, ETERNAL_NIGHT_TURNS);
      damageUnit(G, c, 2 + ultSpi(), 'spirit', 'Eternal Night');
    }
    resolve(G);
  },
};

// Shocking Reanimation (Victor): a charged ultimate, and an optional trigger —
// it has no button use. When Victor falls his player may use it (the trigger
// prompt, engine/prompts.ts, asks), and he gets back up where he stands with
// half his max HP, rounded up: the knockout never happens (no push, no kill on
// the record, no wait, no kill exp), and his statuses stay as they were.
const eff_ult_victor: AbilityDef = {
  id: 'eff_ult_victor', trigger: 'onFall', optional: true, target: 'self',
  base: 3,
  run: (G, _ctx, { source }) => {
    if (!source || isRespawning(source)) return;
    source.hp = Math.ceil(source.hpMax / 2);
    pushLog(G, `Shocking Reanimation: ${cardName(source.cardId)} revives with ${source.hp} HP.`);
    pushFx(G, { kind: 'revive', iid: source.iid, cancelled: true });
    // The shock as he stands back up: {sp:1} to every enemy (an ultimate counts Spirit once).
    const shock = 1 + effectiveSpirit(source);
    eachBoard(G, otherPlayer(seatOf(source)), (c) => { if (c.hp > 0 && !isRespawning(c)) damageUnit(G, c, shock, 'spirit', 'Shocking Reanimation', { source }); });
  },
};
// Lycan Curse (Silver): a charged ultimate. Wolf form for 2 of her turns (the
// form, and its +3 Attack as Bullet Power, both tick at the start of her
// turns), and a Shield of 6 — a Shield as the doc's words define it, there
// until it has blocked 6.
const eff_ult_silver: AbilityDef = {
  id: 'eff_ult_silver', trigger: 'onPlay', target: 'self',
  base: 3,
  run: (G, _ctx, { source, target }) => {
    const t = target ?? source;
    if (!t) return;
    addStatus(G, t, 'wolf_form', 1, 2);
    addStatus(G, t, 'weapon_power', effectiveAtk(t), 2); // {bp:0}: her Bullet Power again, read before the wolf's own bonus (1 + half of it until 2026-11-18)
    addStatus(G, t, 'shield', 6, 999);
  },
};

const ABILITIES_LIST: AbilityDef[] = [
  // ----- Active items (spells) -----
  eff_healing_rite, eff_rusted_barrel,
  eff_cold_front, eff_slowing_hex, eff_spirit_sap,
  eff_decay, eff_disarming_hex,
  eff_knockdown, eff_cast_metal_skin,
  eff_silence_glyph, eff_curse, eff_debuff_remover, eff_unstoppable_cast, eff_echo_shard,
  eff_guardian_ward, eff_warp_stone, eff_divine_barrier, eff_ethereal_shift,
  eff_phantom_strike, eff_vortex_web, eff_trophy_collector, eff_cultist_sacrifice, eff_mystic_expansion, eff_greater_expansion, eff_witchmail, eff_witchmail_proc, eff_magic_carpet, eff_extra_stamina, eff_stamina_mastery, eff_seraphim_wings, eff_electric_slippers, eff_shadow_strike, eff_refresher, eff_colossus_cast,
  eff_golden_goose_egg, eff_grit, eff_return_fire, eff_fleetfoot, eff_split_shot,
  eff_blood_tribute, eff_healing_nova, eff_rescue_beam, eff_fury_trance,
  eff_alchemical_fire, eff_heroic_aura, eff_shadow_weave, eff_infuser, eff_arctic_blast,
  eff_majestic_leap,
  // ----- Passive items: resists and healing boost while worn -----
  eff_bullet_resist, eff_spirit_resist, eff_healing_booster, eff_healing_tempo, eff_healing_tempo_proc,
  // ----- Passive items: the charge items -----
  eff_extra_charge, eff_rapid_recharge,
  // ----- Passive items: procs and hooks -----
  eff_bullet_resist_shredder_proc,
  eff_restorative_shot_proc, eff_extra_regen_proc, eff_mystic_regeneration_proc,
  eff_bullet_shield_proc, eff_spirit_shield_proc,
  eff_compress_cooldown, eff_superior_cooldown, eff_transcendent_cooldown,
  eff_mystic_burst_proc, eff_improved_burst_proc,
  eff_bullet_lifesteal, eff_spirit_lifesteal,
  eff_surge_of_power, eff_diviners_kevlar, eff_mystic_reverb,
  eff_ricochet, eff_burst_fire,
  eff_toxic_bullets, eff_tesla_bullets, eff_suppressor, eff_reactive_barrier,
  eff_escalating_exposure, eff_inhibitor, eff_crippling_headshot, eff_berserker,
  eff_healbane, eff_long_range, eff_fortitude,
  eff_frenzy, eff_siphon_bullets, eff_superior_duration,
  eff_headshot_booster, eff_spirit_strike, eff_mystic_vulnerability, eff_mystic_slow,
  eff_slowing_bullets, eff_debuff_reducer, eff_counterspell, eff_spirit_snatch, eff_spiritual_overflow,
  eff_sprint_boots, eff_enduring_speed, eff_kinetic_dash,
  // ----- Added 2026-11-05: the full shop -----
  eff_monster_rounds, eff_intensifying_magazine, eff_mystic_shot, eff_opening_rounds,
  eff_spirit_shredder, eff_spirit_shredder_drain, eff_stalker, eff_weakening_headshot,
  eff_ballistic_enchantment, eff_escalating_resilience, eff_express_shot, eff_headhunter,
  eff_hollow_point, eff_hunters_aura, eff_sharpshooter, eff_spirit_rend, eff_spirit_rend_drain,
  eff_armor_piercer, eff_silencer, eff_spellslinger, eff_spellslinger_ult, eff_capacitor,
  eff_battle_vest, eff_enchanters_emblem, eff_restorative_locket, eff_veil_walker,
  eff_cheat_death, eff_indomitable, eff_juggernaut_regen, eff_juggernaut, eff_plated_armor,
  eff_spellbreaker, eff_vampiric_burst,
  eff_arcane_surge, eff_duration_extender, eff_quicksilver_reload,
  eff_radiant_regeneration, eff_radiant_regeneration_ult, eff_torment_pulse,
  eff_focus_lens, eff_lightning_scroll, eff_mercurial_magnum, eff_mercurial_magnum_shot,
  eff_scourge, eff_spirit_burn,
  // ----- Added 2026-11-05: tier 5 -----
  eff_haunting_shot, eff_infinite_rounds, eff_infinite_rounds_pierce, eff_frostbite_charm,
  eff_mystical_piano, eff_nullification_burst, eff_prism_blast,
  // ----- Hero skills -----
  skill_mo_krill, skill_viscous, skill_lady_geist, skill_shiv, skill_warden, skill_wraith,
  skill_seven, skill_vindicta, status_flying, skill_graves, passive_ghoul, passive_gravestone, skill_lash, skill_yamato, skill_dynamo, skill_kelvin, skill_paige, skill_rem,
  skill_sinclair, skill_silver,
  // ----- Hero passives -----
  passive_abrams_heal, passive_haze_fixation, passive_drifter_bloodscent, passive_drifter_rend,
  passive_mirage_djinns_mark, passive_victor_aura, passive_lash_ground_strike,
  // ----- Ultimates -----
  eff_ult_abrams, eff_ult_dynamo, eff_ult_haze, eff_ult_kelvin, eff_ult_lady_geist,
  eff_ult_lash, eff_ult_mo_krill, eff_ult_paige, eff_ult_rem, eff_ult_seven, eff_ult_graves,
  eff_ult_shiv, eff_ult_sinclair, eff_ult_vindicta, eff_ult_viscous, eff_ult_yamato,
  eff_ult_wraith, eff_ult_warden, eff_ult_mirage, eff_ult_drifter, eff_ult_victor, eff_ult_silver,
];

export const ABILITIES_BY_ID: Record<string, AbilityDef> = Object.fromEntries(
  ABILITIES_LIST.map((a) => [a.id, a]),
);

// The engine looks card behaviour up in its registry (engine/registry.ts);
// loading this module is what fills it.
registerAbilities(ABILITIES_LIST);
