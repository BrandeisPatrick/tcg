# Board FX model

How the match screen animates what the engine resolves. Companion to the
poster-idiom notes in `src/ui/poster.ts`; the code lives in
`src/engine/fx.ts` (emitter) and `src/ui/effects/fx/` (player).

## The stream

Every visible consequence the engine resolves is pushed onto `G.fx` as one
event (`FxEvent` in `src/engine/types.ts`), with a monotonic `seq`:

| kind      | when                                             | carries                                   |
|-----------|--------------------------------------------------|-------------------------------------------|
| `cast`    | a skill / spell / ult / equipment goes off        | caster iid, card, target — pushed FIRST   |
| `swing`   | one swing begins: the turn's attack, or a volley's | attacker, target, `index`, `raw` power, `label`, target HP |
| `hit`     | damage landed (post-resist, post-shield)          | type, amount, KO, cast kind, source, tag  |
| `heal`    | HP restored                                      | amount, tag, `from` (lifesteal victim)     |
| `status`  | a status landed                                  | resulting value, class, tag               |
| `shield`  | a Shield ate some / all of a hit                 | absorbed, broken, cast kind               |
| `immune`  | Unstoppable shrugged off damage or CC            | what, cast kind (for damage)              |
| `revive`  | a corpse came back                               |                                           |
| `levelup` | a hero reached a new level                       | level                                     |

Rules the FX layer relies on (pinned by `tests/engine/fx-events.spec.ts`):

- **The engine reports everything it does, the basic swing included.** Each
  swing of the turn's attack pushes a `swing` BEFORE its damage (`index` 0 is
  the primary, 1.. the Extra Attacks; `raw` is the attack power it was made
  with, `label` is `Extra Attack` or a bonus's own — Frenzy's — and
  `targetHp` the target's HP as it begins). The hit, Shield absorb or
  Unstoppable shrug of that swing follow, filed `cast: 'attack'`. What the
  swing sets off keeps its own cast and tag — a Tesla / Ricochet hit or a
  Djinn's Mark detonation is a `proc` — and, being a reaction pushed from
  inside the damage, lands in the stream ahead of the swing's own hit.
- **The board does not play the swing twice.** The combat choreographer walks
  the basic attack from the forecast BEFORE the engine makes it, so the
  match screen drops `swing` events and the `hit` / `shield` carrying cast
  `attack` (`walkedByChoreographer` in `fxTimeline.ts`, the one place that
  decides; Board's fresh batch (`freshBatch`), the timeline, the FX layer and
  the final-blow check all go through it). An Unstoppable shrug is not dropped
  — the walk has no beat for it.
- **…unless it is a volley.** The turn's attack is a move of its own, so the
  batch it comes in has no `cast`. A card that swings at the whole board
  (`attackAll`, an ultimate's volley) emits the same `swing` → `hit` shape, but
  inside its cast: a `swing` that FOLLOWS a `cast` in its batch is a volley's,
  which nothing walked, so it is played (`walkedByChoreographer(ev, batch)` is
  how an event is told which it belongs to; `tests/ui/fx-timeline.spec.ts`
  pins both batch shapes on real engine runs).
- **The forecast is the same stream.** `forecastAttack` (`engine/forecast.ts`)
  runs the real attack on a copy of the game (`simulate`) and reads these
  events back: a step per `swing`, its `finalDamage` and `shieldAbsorbed` from
  the `attack`-cast hit and absorb, its HP after from the next swing's
  `targetHp` (the last from the state the run leaves). So what the choreographer
  walks cannot differ from what the engine then reports
  (`tests/engine/forecast.spec.ts`).
- A `cast` precedes its effects, so a batch reads "this caster did these".
- Within one damage call the engine pushes a Shield's absorb, then the
  reactions to the hit (procs, statuses), then the hit itself — so a Shield
  and the hit it let past are not adjacent; the FX layer pairs them by card
  and damage type (`shieldSpilled`), not by `seq`.
- `G.fx` is flushed at the START of a turn's end effects (`endTurnEffects`), not
  at the next turn's start: `turn.onEnd` and the next `turn.onBegin` run in one
  reducer call, so the batch the board sees after `endTurn` is the end of the
  turn that finished — a channel pulse, Naptime's wake, an end-of-turn level-up —
  followed by the next turn's start ticks (bleed, regen, a revive), in `seq`
  order, with nothing older. `seq` keeps climbing (it comes from `G.counters`),
  so the UI's high-water mark never replays old hits after a remount.
- Unique effects carry an `FxTag`: `djinns_mark`, `bleed`, `reverb`,
  `naptime`, `discharge`, `execute`, `life_drain`, `lifesteal`,
  `mixed_bullets`, `ricochet`, `tesla`, `burst`, `channel`, `regen`, `combo`,
  `siphon`. Call sites pass them through `damageUnit` / `healUnit` /
  `addStatus`'s trailing options argument.

## The player

`Board.tsx` derives the **fresh batch** (events past its high-water mark,
minus what the choreographer walked) during render, runs it through `buildFxTimeline` (pure, `fxTimeline.ts`) and
hands both to:

- `FxTimingContext` — `HeroSlot` reads the per-card impact delay and holds
  HP / BP / Shield / status chips / the corpse look (`useDelayedValue`) until
  the bolt lands, so the number drops with the impact, not before it.
- `FxLayer` — measures every card on the table (at its rest box, so a card
  mid-kick cannot skew the anchor), plays the batch, and unmounts it when the
  timeline ends. Batches overlap freely. A batch plays three ways at once:
  **prints on the cards** (fixed-position DOM overlays: washes, holes,
  stickers, numerals), **things in the air** (the FX stage, below) and **the
  cards themselves moving** (impulses, below).
- `FxStageProvider` (`stage/FxStage.tsx`) — the FX stage: one canvas over the
  viewport and a small world in three dimensions (Patrick, 2026-11-28: the
  damage effects are "to look good in 3D"). `stage/sim.ts` is the world (pure):
  x / y are viewport pixels on the table, z is height above it. The camera
  hangs over the player's seat (`seatCamera`: `CAMERA_SEAT` px down the screen
  from the middle of the table, `CAMERA_HEIGHT` above it) with its film held
  parallel to the table — a shifted lens. So the table is drawn exactly where
  the DOM put it (a card stays a rectangle, a ring on the paper a circle) while
  anything with height climbs the screen and grows as it nears the lens: a
  spark arcs up and falls back, skips off the table and drags its shadow across
  the paper; a bolt is lobbed over the lane; a column of light leans away from
  the seat. `stage/solid.ts` (pure) is what the debris is made of: a chad of
  card is a slab with a thickness, a splinter a wedge or a crystal, a spent
  shell a barrel, a healing cross and a glint extruded. Each is a small mesh
  turned by the particle's own spin and tumble, projected through the camera
  and shaded face by face against the stage's lamp (`LIGHT_DIR`, the same light
  the shadows fall from), so a piece that tumbles shows its edge, then its
  back, and its faces brighten and darken as they turn. `stage/draw.ts` paints
  it — stains and the hoops that hug the table, then shadows, then bodies from
  the furthest to the nearest the lens — and gives everything else a volume
  too: a shockwave is a hoop with a lit crest and a dark inner wall, a burst a
  spray of blades thrown up off the table round a hot ball, smoke three lit
  lobes, a projectile a lit ball in its own glow. `stage/emitters.ts` holds
  the seeded bursts (sparks, paper chads, glass, embers, ink drops that leave
  splats, brass casings, smoke, shockwaves, arcing bolts, tracers) and the
  volumes — an **orb** (a sphere with hoops turning round it, cut where they
  pass behind it), a **dome** (a hemisphere of force: the envelope of its level
  circles, shaded like a ball), a **pillar** (a column of light), a **wall** (a
  curtain of light standing on a line) and **lightning** (a jagged path through
  the air that forks) — and the recipes built from them. FX components stay
  declarative: they book cues with `useStage` ("sparks at the impact, the
  shatter 300 ms later") and unmounting cancels what has not fired. The loop
  runs only while something is alive and clears only what it drew. It keeps
  the clock's time (`advance` in `sim.ts`): a slow frame moves the world as
  far as the fast ones it stands for, in short steps, so a slow machine sees
  fewer frames of a burst rather than a longer burst — were the world to slow
  with the frames, what is in the air would stay there, the next burst would
  land on it and the frames would slow further. (A gap of a quarter second or
  more is a tab that slept: the world picks up where it left off.) And it
  sheds its own load: the engine keeps a running mean of its frame times
  (`strained`) and thins every new burst by `relief` of it while frames come
  slowly — on top of the fixed thinning a small screen asks for.
- `FxImpulseContext` (`FxImpulse.ts`) — how the cards move. The tiles are
  cards lying on a table, so at each beat the layer (and the combat
  choreographer, for basic swings) emits an impulse per card and the
  `HeroSlot` listening on that iid moves like one: a **hit** shoves it along
  the shot and rocks the far edge up off the paper (`rotateX` / `rotateY`
  under a perspective, with the drop shadow falling away as it lifts), a
  **kill** rocks further and twists, a **shooter** comes up and kicks back
  with every round, a **caster** lifts while it gathers power and slaps back
  down, a **shockwave** bobs every card it passes under (nearer = sooner and
  harder), a **sticker** slammed on lands with a thud. `kickFor` is pure;
  `tests/ui/fx-impulse.spec.ts` pins the shapes. The overlays printed on a
  card ride the same kick (`FxCardContext` → `Fixed`), so a wash or a bullet
  hole stays on the card as it tips.
- `FxCalmContext` (`FxMotionContext.ts`) — calm motion, on when the system
  menu's reduced-motion setting or the OS preference is set. The stage books
  nothing (so no orb, dome, column or lightning), rings render nothing, the
  tiles do not move, stickers land without the slam and the amount is flat;
  washes, stickers, plates and the numerals still tell the whole story on the
  same beats.

The beat (`fxCatalog.ts` holds every number):

```
caster lifts, motes wind in (240 ms) ─▶ bolt arcs over the table ─▶ impact on the target (560 ms)
                                              ├─ status stickers queue behind the hit (200 ms, then 240 ms each)
                                              └─ lifesteal orbs stream home (320 ms) ─▶ heal
a kill: impact ─▶ cracks ─▶ the card breaks (300 ms) ─▶ K.O. sticker slammed on (470 ms) ─▶ corpse look under the backing (650 ms)
gunfire without a cast waits 300 ms for its volley to fly
ultimates wait 600 ms for their name plate first; AoE impacts ripple by 90 ms per target
a volley (a swing at every enemy hero): the swings fire in order, 220 ms apart, each with its own 300 ms of flight
```

Animation families (`hits.tsx`, `support.tsx`, `shatter.tsx`, `primitives.tsx`):

- **the amount** — every hit shows `−N` in stencil digits (a shade brighter
  than its type's wash); heals show `+N`. The digits are a block with a real
  depth (slices of the type set back one behind another in one 3D space): the
  face in the effect's ink under a paper keyline, the sides the same ink in
  shade. The block falls onto the card from the viewer's side, tumbling,
  bounces once and rests tilted over the print with its shadow on the card,
  then lifts away. Several hits on one card in a batch fan out and land a beat
  apart so `−2` then `−3` never reads as `−23`. Under calm motion it is flat
  and only pops.
- **stickers** — every sticker (status, tag, `Damaged`, `K.O.`) is a plate with
  a bevel, slammed down from above the table: large and tipped toward the
  viewer with its shadow far below, landing with a squash.
- **bullet** — gunfire: per round a muzzle flash fanned forward along the
  shot, smoke, a brass casing thrown clear that bounces on the table, and a
  tracer with its shadow under it; craters punched into the print one by one —
  the card pressed in round each, torn petals of it standing up and throwing
  their shadows, the far wall of the hole showing the card's thickness — sparks
  carrying on past them, chads of the card flung up.
- **spirit** — a ball of the type ink swells out of the print with hoops
  turning round it, a dome of force rolls off the card and a column of light
  stands in it; a shockwave runs along the table, embers wind toward the
  viewer, crystal is thrown clear. (Under calm motion the rune stands in.)
- **pure** — the print is torn across: its two halves (clones of the live
  tile, with the card's thickness) part and curl up over a dark gap, a curtain
  of teal light stands in the rip, glass thrown off either side;
  **Bleed** instead runs red down the print under a `BLEED` sticker and
  drips onto the paper, leaving splats.
- **KO** — cracks race out from the impact, then the card itself breaks:
  `planShatter` (`shatterPlan.ts`, pure, pinned by `fx-shatter.spec.ts`) cuts
  it into shards that tile the rect exactly, each a clone of the live tile
  clipped to its piece and thrown off the table in 3D. A shard is a solid
  piece of card (`CardPiece` in `shatter.tsx`: the print, the stock of its
  edge, a paper back), so one that turns shows its edge and then its back,
  darkens as it tips from the lamp, and leaves its shadow on the table as it
  climbs. Each layer of a piece is the size of the piece, not of the card, and
  the print is cut inside its own plane (a clip on a plane that moves would be
  masked afresh every frame) — so a card in sixteen pieces costs the
  compositor about what the whole card did. A dark backing stands in for the
  emptied frame while the tile turns
  corpse underneath; a dome of the blast and a column of light go up where it
  stood, the `K.O.` sticker is slammed onto it and every other card on the
  table jumps. (A small screen gets leaner pieces: the back and the print.)
- **tags** — Djinn's Mark stacks ring the card, spin inward and detonate
  under an amber dome; Reverb's dashed hoops drop out of the air onto the
  card, closing as they come down; Naptime's letters float off before the
  burst; Killing Blow slashes twice, a curtain of light standing in each cut
  and sparks thrown along it; Ricochet arcs in gold; Tesla's lightning leaps
  up off the table between the two cards and scorches where it grounds; a
  channel rolls a shockwave out with a low bolt to each target (Seven's storm
  brings lightning down out of the air onto each instead).
- **support** — a cast draws motes down into the caster, flares, swings the
  ability plate up and lets go with a shockwave; healing lifts green crosses
  off the card toward the viewer; status stickers under the mark their chip
  wears — every status has one (`card/statusMarks.tsx`): Deadlock's own HUD
  icon for the status, or for the item that grants it, painted in the status
  ink through a mask over an ink underlay, one picture for chip and sticker —
  with the
  turns it lasts printed small beside it in the sticker's stencil capitals
  ("2T"; none for a status with no end, 99 and up). A second or third sticker on
  one card wears its mark smaller at its left end, clear of the one above. Some
  add a flourish: stars orbiting for Stun, letters for Sleep, a flame pip per
  Djinn stack, a channel ring, a reticle closing on a Fixation, a Dome's outline
  drawing itself over the card, roots climbing a Rooted hero, a puff of smoke
  for a Rabbit and columns of light rising for a Last Stand. An id nothing has
  been drawn for wears a plain diamond tag;
  the shield swinging up with its tally under a green dome and sparks skidding
  off; Unstoppable in gold; a revive or level-up standing a column of gold on
  the card with glints winding up it; equip glint.
- **the basic attack** (`CombatChoreographer.tsx`) — the same gunfire family
  walked beat by beat from the forecast before the engine resolves; a card that breaks stays
  under a grey veil until the engine turns it for real.
- **a volley** (`VolleyShot` in `hits.tsx`, scheduled by `buildFxTimeline`) — an
  ultimate that swings at every enemy hero, and quickly: per swing the gun goes
  off on the attacker (the muzzle's flash lights its card, a casing and tracer
  per round fly at the target, the shooter kicks back) and the hit lands as it
  would for the turn's attack — holes, the amount, the shatter and K.O. sticker
  on a kill, a Shield's deflect where one soaks it. The cast sends no wave of its
  own (the gunfire is how it arrives); a swing that only meets a Shield or a
  shrug still fires. The swings land `volleyStep` apart in the order the engine
  swung, and the number on each hero waits for its own impact.
- **the ultimate** (`UltMomentFlash.tsx`) — the name plate is dropped onto
  the table from above; where it lands every card bobs, a shockwave rolls
  out and speed lines burst from behind it.

When the move that decides the match comes with a cast or a kill, `Board`
keeps the table up until that batch has played (capped at 2.8 s, input
sealed) before handing over to the result sheet — the final blow is seen
landing.

The Gallery (`?preview=1&tab=combat`) has a showroom that fires every one of
these through the real `FxLayer`, FX stage, `HeroSlot`, timing context and
impulse bus — and walks basic attacks through the real choreographer — with
a `Calm motion` toggle to preview what reduced-motion players see. Its volley,
Dome, Fixation, Rooted, Rabbit and Last Stand demos are shaped like the engine's
own batches (`tests/ui/status-marks.spec.ts` pins them), and the Statuses tab
lists every status in the registry with the chip it prints.
