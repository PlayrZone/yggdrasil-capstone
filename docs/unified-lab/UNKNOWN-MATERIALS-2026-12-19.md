# Unknown materials — M02 foundation (2026-12-19)

Directive: `DIRECTIVE-2026-12-19.md` §4 (U1–U4, L1–L3). This is the foundation for
the A1 "Unknown World" experiment. **No being has discovered anything in this
step.** What exists is a world that holds a secret, a body that enforces it, a
report that can grade what minds form against it, and a lab that can show it.

## What it is

A run option, `unknownMaterials: { seed }`, default off, classic world only (the
continent with it set throws). With it on, the forager world gains six object
kinds no being has met, each with a node kind that yields it. The six have
nonsense names and a hidden effect when eaten. Only the body (which enforces the
effect) and `Experiment.discoveryReport()` (which reports it) read the effects.

## What is random, what is fixed

All randomness comes from the option's own seed, never the run seed:

| Random (from the option seed) | Fixed |
|---|---|
| The six names: three consonant–vowel syllables (`bdfgklmnprstvz` × `aeiou`), rng `"<seed>:unknown-materials"` | Six materials |
| Which material gets which effect (Fisher–Yates on the same rng) | The effect multiset: hunger relief / sick ticks = 55/0, 25/0, 8/300, 0/600, 0/0, 0/0 |
| Where the nodes go (rng `"<seed>:unknown-placement"`, rejection sampling, never deep water) | 3 nodes per material in each of 7 regions = **21 per material, 126 in all**; stock 6; regrow 600 ticks, not seasonal |

`lake` is left out of the regions because every point of it is deep water.
(Side finding, not fixed: the classic scenario already scatters 34 berry bushes,
26 tuber plants and 22 fiber plants into `lake`.) A name is redrawn if it, or the
name + `source`, is any word the base adapter uses (kinds, actions, events,
drives and their prompt labels, context ids), if it repeats, or if it contains
one of a short list of suggestive pieces (`safe`, `bane`, `rot`, `nut`, `fed`,
`mana`, `sate`, …). The effect is the same for every body; nothing depends on traits.

The seed is in the adapter id (`forager-continent-ground+unknown:<seed>`), and the
table is a pure function of the seed, so **anyone who knows the seed can compute
the table.** The beings do not see the id: no prompt or mind code reads `world.id`.

## How option-off stays identical

Every new branch hangs off a value that is null or undefined when the option is
absent: the scenario keeps the base adapter and edges; the nodes are placed last
(after wildlife), from their own rng, so every entity before them keeps its id
and place; the body's `hidden` argument is null; the discovery listener is not
subscribed. Pinned by `test/unknown-materials-off.test.ts` (fingerprint and
prompt sha256 captured on the unmodified engine at `7444c16`) and by the four
baseline fingerprints.

## Where the secret lives

- `UnknownMaterials` (`worlds/forager/unknownMaterials.ts`) holds the table.
- `Runtime.unknownMaterials` hands it to `YggdrasilSystem` (6th constructor
  argument, as the narrow `HiddenMaterials` interface: `yieldOf`, `effectOf`).
- `Experiment.discoveryReport()` returns it in `materials[].effect`, and grades
  rules against it via `classifyRuleTruth(rule, hidden)` — the existing grader,
  extended for one rule form: `AteFood:X > BecameSick` for an unknown X is true
  iff X sickens.

The adapter gets the names only, tagged `object` / `source`, never `edible`,
`nourishing` or `sickening`.

### Where I checked that it does not leak

Test (b) in `test/unknown-materials.test.ts`, with a being standing at a node of
material 0 and carrying two of every material (positive controls: the names do
appear in its prompt and view):

- the adapter's kinds (tags exactly `['object']` and `['source']`);
- the ThinkInput as it crosses the wire (`encodeThinkInputPlaces`, JSON);
- the built prompt (system + user);
- the being's memories (JSON), including after it ate: the memory holds the
  consequence (`needDeltas: { hunger: -relief }`) and no table field.

Each is searched for `hungerRelief`, `sickTicks`, `effect`, the JSON of each
effect object, and the words `poison|edible|nourish|safe|sick|toxic|harm|heal|food|good|bad`
**within the same list item as a material name** (up to 40 characters either
side, cut at the nearest `,`, newline, `{` or `}`). That window is a definition
choice: a plain 60-character window hit the prompt's own `HEALTH` and `safety`
headings, which are not about the materials.

In the lab: the world message carries names and node kinds only; the worker's
`discovery` query strips `materials[].effect` and every rule's `truth` unless
`reveal` is true, so without the researcher control the table never reaches the
page (`test/simHost.test.ts`). The reveal checkbox is off by default and resets
on every new world.

Not checked: the eval/ab path (it reads `world.id`, which contains the seed — a
seed, not the table); analysis/society/culture reports (they read rules and
events, which can contain the names and the consequences, not the table).

## What the learners form (U2)

Measured with a test double that drives one being's hands (Gather + Eat of one
material, six cycles 500 ticks apart; `test/unknown-materials.test.ts` (d)):

- **Sickening material** (8/300): the succession learner forms
  `AteFood:X > BecameSick` — hypothesis after 2 meals, **held after 4**, origin
  experience, graded true. It also forms `GatherSucceeded:X > BecameSick`, held
  and graded **false** by the extended grader (gathering does not sicken; it only
  always comes before eating in the double's rhythm), and several unverified
  order-of-acts rules (`GatherSucceeded > AteFood`, `BecameSick > AteFood`, …)
  that are artefacts of the double's fixed rhythm.
- **Inert material** (0/0): no sickness rule; act-order rules, and two
  hypotheses pairing with `SufferedExposure` (the double's timing hits night).
- **Nourishing material** (55/0): **no per-material nourishment rule.** Context
  rules (`ctx AteFood:X:night:negative`) and act-order rules only.

**Gap:** nourishment is not representable per material. The outcome learner keys
cells as `type:feature:need` and ignores `objectKind`, so every food pools into
one `AteFood → hunger relieves` rule; and nothing follows a good meal that the
succession learner could pair it with. **Smallest change (not made):** add
`objectKind` to the outcome learner's cell key for events that carry one
(`AteFood:<kind>:<feature>:<need>`), as a separate rule kind or an optional field,
and teach the grader that form. This touches rule keys, templates and the store,
so it is a decision for the architect, not part of this step. No learner was added.

## The built-in policy (U4, unchanged)

The reflex policy eats only from a fixed list (`berry`, `tuber`, `mushroomRed`,
`nightshade`) and gathers only from fixed food nodes. When the only food near a
hungry being is unfamiliar, it does not gather or eat it: it walks to a
remembered food spot, or wanders. So its "refusal" of an unknown material is
vacuous — it never considers one, with or without a rule — and a run on the
built-in policy alone cannot produce discovery. No curiosity drive was added.

## The measurement (reported, not judged)

100 beings, built-in policy, lab settings (shared ground 0.75 m, movement,
conversation), run seed `um-measure`, option seed `um-a`. The population died out
on day 61 (39 s of wall time, so not the 3 minutes planned): 206 births;
deaths 259 violence, 35 starvation, 10 exposure, 2 sickness. Over 1,522
being-days with an unknown node in view (sampled once a day), **0 gathers, 0
meals, 0 rules and 0 spoken mentions** of any unknown material. The same run
with the option off also died out (day 56; 256 births; deaths 286 violence,
53 starvation, 11 exposure, 6 sickness), so the extinction is not the option's;
one seed each way says nothing more than that.

## The lab (L1–L3)

- World creation: "Unknown materials in the next world" checkbox (off) and its
  own seed (validated against the engine's pattern; New world is disabled on an
  illegal one). The worker gets `unknownSeed`, builds the run with
  `unknownMaterials`, and builds the model proxy from `unknownMaterialsEdges`.
- Voxel tab: the six names, their node kinds, nodes inside the view's window,
  the discovery report's rows and rules, and the reveal checkbox labelled
  "Reveal the hidden properties (researcher only — the beings never see this)".
- Main's `llmBridge.ts` `resolveWorld` rebuilds `forager-continent-ground+unknown:<seed>`
  from the seed; any other base, or a seed the pattern refuses, is still
  "unknown world". `callGuard.ts` is untouched.
- Drive (built lab, isolated, reflex, Population 2, 30×, seed `drive-17`): the
  person walked 308 m to a `lupade` node (drawn as a plain coloured block),
  gathered it by clicking it ("gathered lupade"), and ate it with the existing
  Eat button: "ate lupade", "fell sick"; hunger 58.8 → 51.2, safety 0 → 14.7,
  the "sick" flag shown; the report row read "gathered 1, ate 1, fell sick after
  1, hunger change −8". No effect text was on the page until the reveal box was ticked.

## What this step does NOT show

- That any being discovered anything. None did; the built-in policy cannot.
- That a language-model mind would try an unknown material. Not run (no model calls).
- That the leak search is complete. It covers the four channels above, by
  string search with the window defined above; a paraphrase is not caught.
- That per-material nourishment can be learned. It cannot, yet (gap above).

## What the experiment will need

1. A mind that can choose to try something unfamiliar: a model mind, or an
   explicit, declared exploration rule — chosen and reported as a condition,
   never hidden in the policy.
2. The outcome-learner change above, or the nourishing material will only ever
   be "learned" as food in general.
3. Pre-registered measures: first contact (tick, who, which material), rules
   formed per material and their grade, spread by testimony vs experience, and
   whether avoidance follows a held sickness rule.
4. Several option seeds (the table changes with each) and several run seeds,
   with an option-off control per run seed.
