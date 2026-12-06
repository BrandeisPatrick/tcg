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
  it in two passes (Patrick, 2026-11-28, of the first 3D pass: "it still feels
  really fake" — the goal is the look of a real TCG on a phone). First what is
  solid: stains, the shadow of everything in the air, smoke and the debris.
  Then the **light**, added onto itself (`globalCompositeOperation: lighter`),
  so that where it piles up it burns white: a spark is a streak with a hot
  head, an impact a bloom with rays and a flare across the lens, a shockwave a
  soft ring of light, a projectile a comet. Light has no outline — the
  poster's ink keylines are for the prints on the cards — and each big light
  first darkens the sheet under it (`underLight`), or on cream paper it would
  burn out to white and lose its colour. `stage/emitters.ts` holds the seeded
  bursts (sparks, paper chads, glass, embers, ink drops that leave splats,
  brass casings, smoke, shockwaves, arcing bolts, tracers, a slash) and the
  volumes — an **orb** (a ball of plasma with comets racing round it on tilted
  hoops, dimmer where a hoop passes the far side), a **dome** (a bubble of
  force: the envelope of its level circles, bright at the limb), a **pillar**
  (a column of light), a **wall** (a curtain of light standing on a line,
  tallest in its middle), **lightning** (a jagged path through the air that
  forks), a **sigil** (a ring of runes on the table or level over it, a star
  inside turning the other way), a **web** (Vortex Web's spiral: curved arms
  winding out of a middle, threads strung between them, that shoots out and
  winds itself tight) and a **hole** (Dynamo's singularity: see signature
  moves, below) — and the recipes built from them. FX components stay declarative:
  they book cues with `useStage` ("sparks at the impact, the shatter 300 ms
  later") and unmounting cancels what has not fired. The loop runs only while
  something is alive and clears only what it drew, and there is only ever one
  of it: a cue that fires inside a frame and adds to the world does not book a
  frame of its own (it did until 2026-11-28 — every cue that fired mid-loop
  started another loop, each repainting the whole stage, until a black hole's
  rumble had fourteen running and a throttled phone fell to two frames a
  second).

  The stage is also the scene's **lighting and camera** (`stage/camera.ts`,
  pure, pinned by `fx-camera.spec.ts`):
  - `spot` dims the board for the length of a batch, or of an attack's beat,
    but for a soft pool of light on each card it concerns (`lightOver`: an
    ellipse through the card's corners). An ultimate takes most of the room,
    a skill, a spell or an attack about half, a stray hit a third; a batch
    with no cast and no hit (a status settling, a heal) none. A card played
    from the hand keeps the light until its reveal mid-screen is over. It is
    what lets the stage's light read as light.
  - `shake` rattles the table and punches in on it — a tremor for each round
    that leaves a gun, a shake for a hit by its damage, a hard one as a card
    breaks; shakes add up, to a limit (`MAX_THROW`, `MAX_ZOOM`).
  - `hold` stops the world for a few frames at the instant of a heavy blow:
    what is in the air hangs there while the camera and the cards go on.

  Everything the FX layer prints is mounted on one layer (`OnFxLayer`) that
  the camera moves together with the table (`[data-sheet]`; the showroom marks
  its band `data-fx-table`), so a print stays on its card through a shake, and
  boxes measured mid-shake are put back to rest first (`steady`).

  It keeps the clock's time (`advance` in `sim.ts`): a slow frame moves the
  world as far as the fast ones it stands for, in short steps, so a slow
  machine sees fewer frames of a burst rather than a longer burst — were the
  world to slow with the frames, what is in the air would stay there, the next
  burst would land on it and the frames would slow further. (A gap of a quarter
  second or more is a tab that slept: the world picks up where it left off.)
  And it sheds its own load, in two steps, from a running mean of its frame
  times (`strained`): it thins every new burst by `relief` of it while frames
  come slowly, and if they stay slow (`overworked`) it gives up the canvas's
  extra pixels for good and draws at one backing pixel to the CSS pixel — the
  stage is mostly glow, which is soft anyway, and the pixels are what a
  machine without a fast canvas pays for (a small screen starts at 1.5).
- `FxImpulseContext` (`FxImpulse.ts`) — how the cards move. The tiles are
  cards lying on a table, so at each beat the layer (and the combat
  choreographer, for basic swings) emits an impulse per card and the
  `HeroSlot` listening on that iid moves like one: a **hit** shoves it along
  the shot and rocks the far edge up off the paper (`rotateX` / `rotateY`
  under a perspective, with the drop shadow falling away as it lifts), a
  **kill** rocks further and twists, a **shooter** comes up and kicks back
  with every round, a **caster** lifts while it gathers power and slaps back
  down, a **shockwave** bobs every card it passes under (nearer = sooner and
  harder), a **sticker** slammed on lands with a thud, a card **pulled**
  toward a black hole is lifted off the table toward it (growing, climbing
  the screen, turning slowly) and thrown back down as it lets go, and one
  caught in a web is pressed into the table and wrung round as the web
  winds tight. `kickFor` is pure;
  `tests/ui/fx-impulse.spec.ts` pins the shapes. The overlays printed on a
  card ride the same kick (`FxCardContext` → `Fixed`), so a wash or a bullet
  hole stays on the card as it tips.
- `FxCalmContext` (`FxMotionContext.ts`) — calm motion, on when the system
  menu's reduced-motion setting or the OS preference is set. The stage books
  nothing (so no orb, dome, column or lightning, no shake and no held frame),
  rings render nothing, the tiles do not move, a struck card does not flash,
  stickers land without the slam and the amount is flat; the scene still dims,
  less, and washes, stickers, plates and the numerals still tell the whole
  story on the same beats.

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

- **the amount** — every hit shows `−N`, heals `+N`, the way a game calls a
  hit: big stencil digits with a white-hot top cooling to the type's ink, a
  heavy dark edge, a little depth under them and the colour glowing round
  them. They punch out of the card past their size, snap back, shiver, then
  lift away. Several hits on one card in a batch fan out and land a beat apart
  so `−2` then `−3` never reads as `−23`. Under calm motion it is flat and
  only pops.
- **the flash** — the instant a blow lands, the card it lands on goes white for
  a blink (`ImpactFlash`), whatever struck it.
- **stickers** — every sticker (status, tag, `Damaged`, `K.O.`) is a plate with
  a bevel, slammed down from above the table: large and tipped toward the
  viewer with its shadow far below, landing with a squash.
- **bullet** — gunfire: per round a tongue of flame down the line of the
  shot, a brass casing thrown clear that bounces on the table, and a tracer of
  light; each round lands in a burst of orange-white with rays and a shower of
  sparks, and leaves a crater in the print — pressed in round the hole, its
  rim glowing hot and cooling, torn petals standing up — with chads of the
  card flung up.
- **spirit** — a ball of plasma in the type's ink swells out of the print with
  comets racing round it, a bubble of force rolls off the card and a column of
  light stands in it; a wave of light runs along the table, embers wind toward
  the viewer, crystal is thrown clear. (Under calm motion the rune stands in.)
- **pure** — a slash of light crosses the card and where it passed the card is
  open: its two halves (clones of the live tile, with the card's thickness)
  part and curl up over the light coming through the cut, a curtain of teal
  light stands in it, glass thrown off either side;
  **Bleed** is a wound still open, not a fresh blow (`BleedGash`): two or
  three cuts across the art — pointed slits, dark inside, the lips swollen,
  wet and a little ragged (the knife was serrated), bruised round — that
  swell with a heartbeat, twice, as the card pulses red. On each beat blood
  is thrown up out of each cut in strings (a heavy drop leading, smaller ones
  on its arc a beat behind; a drop is a dark tear with the lamp on its head),
  and it wells at the lower lips and runs down the print *from the wounds*,
  each run wandering and thinning behind the bead that leads it. The runs
  that reach the card's edge drip off it, one heavy drop after another, and
  every drop that lands pools on the paper — drawn out the way it was going,
  its spatter ahead of it, wet and then dry. A Bleed being put on (Decay,
  Serrated Knives, Spirit Burn) opens one cut, fresh: the lips part, past
  their gape, and settle. It is always the same cut, high on the art and
  clear of the sticker, so Shiv's knife lands in it.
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
- **tags** — Djinn's Mark is Mirage's mark, the game's own icon (an eye
  under a heavy brow, a four-point star for its pupil, a pointed tear below),
  painted on the stage in the mark's amber (the `Sigil` entity, form `eye`;
  `eyePath` in `draw.ts` follows `public/status/djinns_mark.png`). One eye
  per stack hangs in a row over the card's top — over the hero's head, as in
  the game. A mark being added drops its eye out of the air into its place
  in the row (`djinnMarkAdd`). At the cap (`DJINN_CAP`, 3) the engine sends the
  third mark and the detonation together, so the dropped eye hands the row
  over to the gathering (`djinnGather`, `MARKS_HANG`): the eyes fly in
  together over the card's middle and where they meet one great eye forms
  shut, opens inside a ring of art-deco rays, and its star kindles; as the
  blow lands the star blazes and the eye is carried up and away, and the
  djinn is let out of the card — a whirl of sand and fire twisting up out of
  it: a body of blown sand painted in sand's own colours (dark dust at its
  foot, paler sand as it flares), its edge torn into lumps the whirl carries
  round, lit bands wound round its near side, fire licking in its foot and
  core (`flames`) and wound through it where it passes in front, grains and
  wisps flung off its edge, sand and sparks carried up, taller for more
  stacks but never higher than the table lets it climb (`djinnRelease`, form
  `column`, `maxH`). No fireball: a djinn is sand and wind out of a lamp. The
  card flares amber and falls into Mirage's violet dusk. Under calm motion
  the game's mark is printed instead, one per stack over the card's top edge
  (clear of the sticker's own), drawn together, and the
  great eye on the card at the blow (`DjinnSigil`, `DjinnBlast`,
  `DjinnMarkFlare` in `signature.tsx`; `DjinnConverge` in `hits.tsx`; the
  tag's lead is 640 ms). Spirit Burn (its own tag, `spirit_burn`,
  280 ms behind the hit that set it off) is the item's icon come alight: an
  eye opens in hot-pink flame over the card's head, stares an instant and
  burns away, as a burst of pink fire with a gold heart goes up and the card
  goes on burning a moment. Reverb's dashed hoops drop out of the air onto the
  card, closing as they come down; Naptime's letters float off before the
  burst; Killing Blow is two slashes of light, each leaving its cut burning
  with a curtain of light in it and sparks thrown along it; Ricochet arcs in
  gold; Tesla's lightning leaps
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
  add a flourish: stars orbiting for Stun, letters for Sleep, the mark per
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
- **signature moves** (`signatures.ts` says which, by the card a cast names;
  `signature.tsx` draws them) — the moves that bring their own look instead of
  the bolt and the damage type's burst. A **bomb** is lobbed high over the
  table at each target (`lob`: an even pace, so it hangs at the top, swinging
  out to one side, since height climbs the screen and a lob straight up it
  would read as a line) and goes off where it lands. What flies is the thing
  itself, after the ability's own icon: Lady Geist's Essence Bomb is a glob
  of her blood — she draws it up out of her card, beads rising and winding in,
  and it swells over it (her HP cost printed `−1` there) before she throws; it
  flies as a glossy bead with a smear of dark behind it, shedding drops that
  splash where they fall, and, as in Deadlock, it has an arm time: it squats
  on the card and beats twice, a ripple and a pulse of red with each beat
  (`ESSENCE_ARM`, the bolt's `rest`), before it bursts. The burst is the
  heaviest single blow in the set and has mass: blood erupts out of the card
  as a body (`gush`, painted like the fire — a column with a gob at its head
  and a crown thrown up round its foot, its rim torn into points carrying
  beads; it fills the card for its first half second, then the column drains
  from its foot), then comes apart into heavy gobs, ropes of it (C's strings)
  and a fine spray that come down round the card and on the cards beside it;
  dark smoke rolls off it, heavy and low. The card itself is drenched — a wet
  splash printed across it that then runs down it in drips and dries
  (`EssenceDrench`, a print, so calm motion keeps it) — and takes no white
  blink of its own, which would wash the blood out. Kelvin's
  Frost Grenade is a pineapple grenade (`solid.ts`: a lathed shell cut into a
  grid of segments, its fuse dark) that bursts into the snowflake stamped on
  it: a star of cold racing down six arms, spikes of ice that erupt out of the
  card, stand an instant and shatter, a freezing cloud that rolls out low and
  hangs, rime over the card, and frost growing over the paper as a
  six-armed snowflake (his heal lands after it, not while it flies); Vortex Web's vacuum grenade lands, sucks the air in for 200 ms (a
  shockwave running backwards, motes and the table's dust drawn in) and pops
  into a web drawn as the item's art draws it — curved arms winding out of
  its middle, threads strung between them sagging toward it, broad bands of
  the vortex wheeling round outside, periwinkle on the deep indigo it
  darkens the table to — thrown wide, well past the card. The web then winds
  itself tight round its catch for 340 ms (it turns, its arms curl in, it
  draws smaller, matter is dragged in along it, and the card is wrung into
  the table: the `pull` impulse with no direction) and snaps tight: the blow.
  The card is printed indigo while it is wound (and, under calm motion, with
  the web itself);
  Alchemical Fire throws a flask of pink glass at every enemy (a lathed
  bottle with a cork, the dragon a dark flat on its belly, the fire inside it
  glowing through), which shatters into glass and fire in the item art's
  violet-to-pink, and leaves each card burning — a low pool of that fire
  licking up over it (`firePool`) while its Bullet-Resist-down sticker lands.
  **Fire** (`flames`, `fireball`) is painted, not added: light added to cream
  paper only burns out to white. A flame is drawn the way the item art draws
  fire: a tongue of flat colour with ragged licks off its sides and a fleck
  torn from its tip, a lighter tongue inside it and a hot heart low in that.
  It licks up the screen and back along its own motion (a tongue thrown out
  of a blast streams behind its flight), flickers between four looks as it
  burns, cools darker from its tips, and thickens into the smoke above it as
  it goes out; only a small glow of light sits at its heart. A fireball is
  one great tongue and a heart of them, tongues thrown out low, a stem
  climbing, a shockwave, sparks and embers, debris and a scorch — and no
  bubble of light over it to wash the fire out. A flame is two fills (its
  body, its heart) and its smoke, and bombs that go off together (a flask at
  every enemy) share about one blast's worth of fire between them.
  **Singularity** is what is in Dynamo's dome, as his ability's icon draws
  it: a globe of dark glass hung low over the enemy line with his night
  inside it — an amber nebula turning, stars on three shells turning at their
  own speeds and twinkling, two round lenses deep in it like his goggles —
  the lamp caught on its glass, and broken arcs of matter wheeling round it,
  each in its own tilted plane (the part of an arc behind the globe is drawn
  before it, the part in front after). Light streams straight into it, motes
  spiral down to it, grit and dust are lifted off the paper beneath and wound
  up into it, the table under it is drawn in ring after ring and goes dark,
  and the cards' prints drain toward it. The enemy cards are lifted off the
  table toward it (the `pull` impulse), turning as they rise, while the
  table rumbles harder; it falls in on itself to a white-hot point, the
  world hangs still a moment at the pinch, and it lets go just as the first
  blow lands: a flash, its arcs flung out, the shockwave along the table and
  a ring of light lifting off, its stars spilled over the table and its grit
  flung back down. Each card is thrown back down onto the table — dust blown
  out from under it, its print flaring amber (`SingularityBlow`, in place of
  the spirit burst). **Serrated Knives** is Shiv's knife itself, as his
  skill icon draws it (a clip-point blade, its spine serrated, a dark grip):
  thrown flat and fast at each target, spinning, two ghosts of it a few
  frames behind (`KnifeThrow`); it lands point first in the card and stands
  there a moment, quivering, leaning out of the print toward the lens with
  its shadow on the card (`KnifeHit`, in place of the spirit burst) — a glint,
  sparks off the steel kicked back the way it came, the first blood thrown on
  (`knifeStrike`) — and is gone, leaving the cut its Bleed runs from. The
  timeline gives each the time it needs (`signatureLead`: a lob 300 ms more
  than a bolt, Essence Bomb 300 + its arm time, a vacuum grenade 840, a black
  hole 1200, a knife nothing — it is as quick as a bolt).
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
