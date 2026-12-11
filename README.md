# Score → Animation

score-to-animation · Project Manager UUID: 81B76474-03BB-49FB-81C5-F63E3D12C40C

Give it a score (MusicXML) and it animates a 3D violinist and cellist playing it, with
real fingering, bowing, shifting, vibrato and body movement — planned the way a string
player would plan it, then solved onto a MetaHuman-named skeleton.

```bash
npm install
npm run dev        # open the printed URL
npm test           # planner + baking tests
npm run build
```

Two demo scores ship in `public/scores` (a Canon in D duet arrangement and a G major scale
study). They are generated from a compact text notation by `npm run make-scores`. Any
partwise `.musicxml` with violin and/or cello parts can be opened or dropped onto the page.

## Pipeline

```
MusicXML ─▶ Score ─▶ Performance plan ─▶ Control curves ─▶ Pose solver ─▶ Rig
            notes     string/finger/      smooth, baked     IK for bow,     MetaHuman
            slurs     position, bow       per parameter     arms, fingers   bone names
            dynamics  strokes, vibrato
```

| Stage | Code | What it decides |
| --- | --- | --- |
| Score | `src/score` | Notes, slurs, ties, articulations, dynamics and hairpins, tempo map |
| Fingering | `src/perform/fingering.ts` | String, hand position and finger for every note (Viterbi search over a player's options) |
| Bowing | `src/perform/bowing.ts` | Down/up, slurs in one bow, how much bow, where on the bow, sounding point, retakes |
| Plan | `src/perform/plan.ts` | Combines the above, adds shifts and vibrato; exports as readable JSON |
| Baking | `src/motion/bake.ts` | Turns the plan into smooth control curves with anticipation |
| Solver | `src/rig/performer.ts` | Places instrument and bow, solves arms and all ten fingers per frame |
| Rig | `src/rig/skeleton.ts` | Humanoid skeleton and mannequin mesh |
| Avatar | `src/rig/avatar.ts` | Realistic body with fully rigged fingers, driven by the solved skeleton |

### The plan is written in a musician's terms

Nothing downstream of the planners works in joint angles. A note is stored as

```json
{ "pitch": "F♯4", "leftHand": { "string": "A", "position": "4th", "finger": 3,
  "handFrame": { "firstFingerSemitonesAboveOpen": 7, "shape": "closed" },
  "shift": { "from": "1st", "to": "4th", "semitones": 5 }, "vibrato": 0.8 },
  "bow": { "direction": "down", "style": "legato" } }
```

and a bow stroke as direction, style, the stretch of hair used (0 = frog, 1 = tip) and the
sounding point. The control curves keep the same vocabulary: bow position on the hair,
string level, bow lift, hand position on the neck, and per finger its place, string and
pressure. `Plan (JSON)` in the app exports the whole thing.

The rules are ordinary playing habits: stay in a position, shift on open strings or in
rests, keep a slur on one string, take a fifth with one finger, avoid long open strings;
down-bow on the beat, up-bow on a pickup, spend bow by length and loudness and save enough
for the next stroke; fingers land just before the bow moves, lower fingers stay down, idle
fingers wait over the note they play next; players breathe in the beat before an entry.

## Animation parameters

| Control | Effect |
| --- | --- |
| Quality (Draft / Standard / High) | Bake rate of the curves (30 / 60 / 120 Hz), render resolution, shadows |
| Smoothness | How rounded every change of direction is (in the plan curves) |
| Anticipation | How early fingers, bow and arm prepare the next note |
| Body movement | Breathing, sway, leaning into dynamics, nods and glances |
| Vibrato | Vibrato width (also heard in the audio) |
| Bow length | How much bow each stroke uses (re-plans the bowing) |
| Finger lift | How high idle fingers rise off the string |
| Inertia | Weight of body, arms and fingers: lag, follow-through and settle (0 = rigid) |

### Left palm and reaching the notes

The left palm turns with the hand's position, separately for the violin and the cello. For
each axis (wrap around the neck, tilt toward the scroll, roll about the knuckles) there are
two ranges, each an angle at either end, ±60°: **Neck** from 1st position to the top
position, and **Strings** from the lowest to the highest string. The palm's angle at any
moment is the neck range at the hand's position plus the strings range at its string, so it
follows the hand continuously through shifts and string changes; `now` shows the result.

`fit natural` searches the twelve range ends for the most natural hand: it samples low,
middle and high positions on every string with all four fingers down and minimises wrist
strain (a relaxed band of −5…30° flexion and 15° toward the little finger…8° toward the
thumb, with a steep penalty past human limits), fingertip misses, how far the hand has to
slide, and knuckles entering the neck. Save to keep the result. Older `settings.json` files
with one angle per axis load as the same angle at both ends of the neck.

With `Hand slides to reach the notes` on, the palm keeps that angle but the hand slides along,
across and toward the neck until the playing finger reaches its note, the way a player's hand
moves when the wrist angle changes. The fingers that fall short say which way to go; a move is
only kept if it reduces the total shortfall, the hand keeps last frame's placement unless a
finger misses, and the slide never moves faster than 0.6 m/s. Fingers merely held down behind
the playing finger pull only lightly and lift off the string if the hand can no longer keep
them down, as a player would.

Fingers are solid and their knuckles move like real ones. Each finger's knuckle swings
sideways at most ±20° when straight, closing to about ±4° as it bends (a bent knuckle locks
sideways). The hand placement also weighs how far neighbouring fingers press into each
other, using their tapered thickness (about 17 mm across at the base, 14 mm at the tip):
fingers may touch and squash by about 2 mm, as they do at a half step, but the hand slides
to keep them from passing through each other, and prefers fingers that come down side by
side rather than swung sideways.

The readout under each palm shows the fingertip miss and how far the hand moved, and flags
what a real hand could not do, which the solver does not prevent: knuckles inside the neck,
fingers passing into each other by more than about 4 mm, and a wrist bent past a typical human range (80° flexion, 70° extension, 20° toward the
thumb, 35° toward the little finger).

### Simple instrument view

`Show → Simple instrument` (on by default) swaps the violin, cello and bows for plain geometry (flat
fingerboard, strings, a dot at every semitone stop, body and bow as outlines) and marks
every point the hands have to touch, live: where each left fingertip should be (1st–4th
finger in red, orange, green, blue; bright when pressed), the actual fingertip (white) with a
red line to its target when pressed, the left thumb (purple), the bow's contact point on the
string (yellow) and the bow-hold finger positions on the stick (`src/scene/targetView.ts`).

### Saving settings

`Save to settings.json` writes the quality, the animation sliders and both left-palm
rotations into `settings.json` at the project root, through a small endpoint on the Vite
dev server (`vite.config.ts`). The app imports that file at startup, so saved values are
the defaults for everyone who runs the code and can be committed like any other change.
Saving only works under `npm run dev`; in a built site the button is disabled.

### Secondary motion

Between the control curves and the solver, every loose degree of freedom is a damped
spring chasing its planned value (`src/motion/secondary.ts`): trunk lean/sway/twist, head,
both elbows, the bow-hand wrist, the left-hand wrap, and each finger's pressure, place and
string. Heavy parts are slow and soft, fingers quick, and damping below critical gives the
small overshoot of a limb settling. A few physical couplings push one part from another:
bow changes swing the elbow and flick the wrist and turn the trunk, the head counters
the trunk, a shift swings the left elbow. Breathing never stops, so the springs always have
something gentle to carry. A pressed finger and the bow's contact point are held exactly; only
free parts swing. `Inertia` is the mass in ω = 2π·f/√mass (0 bypasses the layer).

## Realistic avatars

The performers are realistic humans built from free, open assets: the
[MakeHuman](http://www.makehumancommunity.org) base mesh, skins, hair, eyes, clothes and shoes
(all CC0), generated and fitted with [MPFB 2](https://extensions.blender.org/add-ons/mpfb/)
in Blender. Each has a 5-bone spine, metacarpals, three joints per finger, a jointed thumb
and twist bones in the forearm, and the body is subdivided once so the fingers and knuckles
stay smooth in the close-up hand views. The mannequin is shown by default; tick `Show → Realistic body` to see them.

The solver still works on the MetaHuman-named skeleton, but with the avatar's own arm and hand
measurements (read from the avatar at load), so the fingertips it puts on the strings are the
avatar's fingertips. Every frame the avatar copies the pose: limbs and fingers are aligned
bone by bone to the solver's T-pose and sit on its joints; torso, neck and head keep the
avatar's natural shape and take the solver's rotations; the forearm roll is shared between
the two forearm bones so the wrist doesn't twist like a candy wrapper.

The files in `public/avatars` are generated by `scripts/make-avatars.py` (outfits, body shape
and hand shape are set at the top of the script):

```bash
# Blender 4.2+ with the MPFB extension, and makehuman_system_assets_cc0.zip unpacked into
# MPFB's user data directory (…/extensions/.user/user_default/mpfb/data)
blender -b --python scripts/make-avatars.py -- public/avatars
```

## Rig and MetaHuman mapping

The skeleton uses the Unreal / MetaHuman body bone names and hierarchy: `root`, `pelvis`,
`spine_01`–`spine_05`, `neck_01`, `neck_02`, `head`, `clavicle_*`, `upperarm_*`,
`lowerarm_*`, `hand_*`, `{index,middle,ring,pinky}_{metacarpal,01,02,03}_*`,
`thumb_{01,02,03}_*`, `thigh_*`, `calf_*`, `foot_*`, `ball_*` (`_l` / `_r`).

Conventions, chosen so retargeting stays simple:

- metres, Y up, character faces +Z, its left is +X
- bind pose is a T-pose with palms down
- every bone's rest orientation is the identity, so a bone's rotation relative to the
  character root is exactly how far that body part is turned away from the T-pose

`Animation (GLB)` exports each performer as a skinned mesh with a baked 30 fps clip (one
rotation track per bone, pelvis translation, instrument and bow transforms).

To drive a MetaHuman: import the GLB, create an IK Rig for it and retarget to the MetaHuman
body with the IK Retargeter. Bone names already match, so the chain mapping is automatic;
set the retarget pose to a T-pose and let the retargeter absorb the axis and proportion
differences. Twist, corrective and face bones are not part of this rig — Unreal drives them
procedurally. Because the animation is generated from the plan, the better route later is
to run the solver against the MetaHuman's own proportions (bone lengths and hand
measurements live in `src/rig/skeleton.ts`) so fingertips stay exactly on the strings.

## Limits

- Parts are read as single lines: the top note of a chord is played, double stops are not.
- Bowing styles covered: legato, sustained, détaché, staccato, spiccato, portato. No
  pizzicato, harmonics or thumb position.
- The avatar's hands have real human proportions (shorter pinky than the mannequin's), while
  the left-hand placement constants were tuned on the mannequin, so a stretched 4th finger
  can stop a few millimetres short of the string; the fingertip-miss readout shows it.
- The mannequin is built from rigid segments; there is no collision handling between hands,
  body and instrument.
- The audio is a simple synthesiser for timing and reference, not a string sound library.
