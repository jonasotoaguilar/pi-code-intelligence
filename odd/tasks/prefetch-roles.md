# Prefetch by role — additional track (Gentle Shell first)

Status: **additional**, not on the core path of `odd/tasks/tool-surface.md`. Nothing here blocks a replacement task, and it ships only behind its own flag plus the Gentle Shell detection that already exists in this package. Branch: `feat/tool-surface`.

## Specs

**P1 — Role-scoped, never global.** Prefetch is the second lever that needs no selection: we choose the content, not the model. Three packages, keyed by role:
- **orchestrator, at session start**: repository map — top-level modules, entry points, test and manifest layout;
- **verifier, at handoff**: the transitive dependers of every symbol the diff touches, with locations;
- **worker, at handoff**: for each allowed edit surface, the definition, its immediate callers and the tests that own it.

**P2 — The verifier package is the one worth betting on.** It changes *what the verifier knows* about a diff, so it can move detection quality, not only speed. The orchestrator map is the weakest of the three: on a narrow task a repository map is mostly noise, so it gets the smallest budget.

**P3 — Delivery is handoff text by default.** Any harness with subagents can carry the map in the delegation, so nothing depends on the child loading this extension. In-process injection into a child waits until child inheritance is verified (`docs/TECHNICAL_SPEC.md:67`).

**P4 — Gated, and degrades to nothing.** Enabled by `features.prefetch` **and** the existing Gentle Shell detection (`lib/pi/compat/replacement-gate.ts`, ADR-0009 markers, `GENTLE_PI_QUIET_TOOLS`). On a harness with no roles it resolves to `config.roles.default`; on a harness with no detection it does nothing rather than guessing.

**P5 — Bounded and honest.** Each package declares a hard token budget and its freshness, and is **dropped, not truncated**, when it does not fit. Prefetch primes; it never replaces a call. Measured on turns per verified success and on detection rate, per S13 of the core document.

## Tasks

| ID | Task | Specs | Route | Commit |
|---|---|---|---|---|
| P1 | Verify what the package can see at a subagent handoff: role resolution, Gentle Shell detection, and whether a child loads this extension at all | P3,P4 | inline | — |
| P2 | Verifier blast radius: transitive dependers of the diff, with locations, hard budget, declared freshness | P1,P2,P5 | worker | — |
| P3 | Orchestrator map and worker neighbourhood, smallest budgets, handoff-text delivery | P1,P5 | worker | — |

## Log

**L1** (verbatim): "Igual el pretech útil por tipo dd agente, como al iniciar el orchestrstoe de gentle shell se le pase alriro el mapa de código quizás? O al verifiy de gentle shell el que recibe el diff creo también el mapa transitivo de los cambios? Son ideas. Igual recuerda que uso gentle shell de ejemplo porque tendrá su compatibilidad (aunque no es obligatorio, son cosas que si detecta gentle-pi incluye, pero son ideas transversales, varios harness usan subsgentez)"

**L2** (verbatim): "Por el momento sería este extra solo par sgentle shell, que puede revisarlo igual si requieres. Pero es adicional" → moved out of `odd/tasks/tool-surface.md` into this document: additional track, own gate, reviewable on its own.

**L3** — Why the split: the core document already carries 13 tasks, and the owner protects review workload. An additional integration with no dependency on the replacement surface must not be able to block it, and must not appear in its diff.

**L4** — Parked, owner ruling: the current harness runs bare Pi with no roles and no subagent handoff, so this track **cannot be measured today**. The specification stays in the plan; the work waits. It is not a candidate for deletion either — the ledger rule (S5) accepts "on behind a named gate" precisely because the gate cannot be run yet, provided the owner and the closing measurement are named, which they are: turns per verified success and detection rate on the diff.
