# Milestone 6 scope — True Embodiment and Environmental Interaction (received 2026-12-19)

Given by Hakim on 2026-12-19, after "milestone 6 please start". The text is reproduced as received. Its last line says it is a proposed plan, not a confirmed course assignment description.

---

Milestone 6 — True Embodiment and Environmental Interaction

I checked your Trello board and GitHub repository. We're still on Milestone 5 (v0.3.11), so I recommend targeting v0.3.12 for Milestone 6.

Milestone 5 put the Gahallians inside the Gahalla world. Milestone 6 should give them the ability to physically interact with that world and experience the consequences of their actions.

1. Physical embodiment

* Gahallians and humans exist within the same authoritative world.
* Gahallians can physically perceive humans and other beings.
* Movement respects terrain, water, obstacles, elevation and collision.
* Humans and Gahallians follow the same physical rules.

2. Environmental interaction

| Action | Milestone 5 | Milestone 6 target |
|---|---|---|
| Break blocks | Human only | Both |
| Place blocks | Human only | Both |
| Gather resources | Separate systems | Shared system |
| Carry materials | Separate inventories | Compatible inventories |
| Observe environmental changes | Partial | Real-time feedback |
| Transfer items | Unavailable | Basic transfers |

If I destroy a tree, a Gahallian should be able to notice that the tree is gone. If a Gahallian digs a hole, I should be able to see that hole.

3. Genuine communication

* Human-to-Gahallian text conversation.
* Gahallian-to-Gahallian conversation.
* Actual AI-generated responses, not scripted test responses.
* Individual memories of previous conversations.
* Communication restricted by proximity.
* Information received through conversation is treated as a belief, not automatically as factual knowledge.

4. Environmental learning — M02 foundation

Begin implementing the foundation for our first formal thesis experiment.

Observe an unfamiliar material

Form a hypothesis

Perform a physical action

Observe the outcome

Learn, remember and reproduce

The world should contain unfamiliar materials with hidden properties that the Gahallians must discover through experimentation.

5. Research laboratory improvements

* Inspect individual memories, beliefs and current goals.
* View why a Gahallian selected an action.
* Record successful and failed physical interactions.
* Save and restore world state.
* Export experimental data.
* Maintain deterministic testing and replay capabilities.

Milestone progression

| Milestone | Focus |
|---|---|
| 2 | Reproducible research baseline |
| 3 | Yggdrasil and Gahalla integration |
| 4 | Interactive voxel world |
| 5 | Shared-world representation |
| 6 | True embodiment and environmental interaction |
| 7 — Proposed | M02 discovery and learning experiment |
| 8 — Proposed | Procedural skill acquisition |
| 9 — Proposed | Social understanding and teaching |

My recommendation: Prioritize real physical interaction and genuine communication over adding more simulation features. We need to establish that the Gahallians can act, experience consequences, and learn before we start building their civilization.

The Milestone 6 scope above is my proposed plan, based on your existing development backlog and thesis objectives, not a confirmed course assignment description.

---

## Architect's note (2026-12-19)

- **Working rules unchanged** (his earlier words still stand): one lane, one Opus coder, no critic agents, small careful steps, two beings followed individually, no paid model calls without his say.
- **One item needed his decision before it could be built:** "actual AI-generated responses" needs a language model. The standing decisions were D1 (no paid inference until the evaluation harness passes review) and D1a (first paid run is estimation-only, hard cap 2,000 calls). Asked on 2026-12-19, he chose the hosted model for Milestone 6, with a hard cap of 2,000 calls enforced in code (`packages/lab/src/main/callGuard.ts`) and the key entered by him in the lab.
- **What this scope really asks for underneath:** today the run simulates on its own plane and the block world is a picture of it; a block edit changes the picture only, and the person is outside the run. "The same authoritative world" means the person becomes a body inside the run and world changes become run state. That is an engine change and the behaviour fingerprints of runs without a person must not move.
- **Order of work** follows the text's own recommendation: physical interaction and communication first, then the unknown-materials foundation, then the laboratory tools.
- Milestone numbers in the table are school milestones; "M02" is the research experiment and is a different numbering.
