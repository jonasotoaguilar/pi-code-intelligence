# Explore resolver — Unicode-safe term extraction

Worktree: pi-code-intelligence-worktrees/resolver-unicode, branch fix/resolver-unicode-terms, based on the content of origin/main after PR #1. No paid inference.

## Specs

- S1: ADR-0011 question (d), observed: "resolver is ASCII-tokenized and English-shaped: non-Latin prose contributes nothing, accented Latin prose is fragmented, and the two-term budget drops real keys". The defect: `lib/intelligence/intent/resolve.ts` splits on `[^A-Za-z0-9_$.:-]`, so accented words fragment (`¿Dónde` becomes `nde`, `límite` becomes `mite`); with `DEFAULT_EXPLORE_BUDGETS.maxTerms = 2` the fragments displace a real configuration key (`¿Dónde se define retries?` never looks up `retries`); question shape depends on `?` plus an English word list (Arabic `؟` and Japanese `？` give `natural-language`).
- S2: ADR-0011 E01b change list: tokenize on Unicode boundaries, gate the English tables to whole Latin words, detect questions from `?`, `？`, `؟`, and keep language detection as a hint only; no model call, no embeddings, no new dependency.
- S3: PRD E-13, quoted: "mixed-language queries (including non-Latin scripts) retrieve the same evidence as the equivalent English query when the identifiers, paths or keys are unchanged". It does not assume deterministic semantic understanding of natural language, does not depend on English keywords, adds no model call.
- S4: Preserve every existing behavior for ASCII queries: all unit tests in tests/unit/intelligence stay green and the Stage A gold must not change.

## Tasks

- T1 (S1,S2,S3,S4) Fix term extraction and question detection in lib/intelligence/intent with RED unit tests per script (ES with accents, ZH, JA, Cyrillic, Arabic, German, mixed). Commit: pending

## Log

- L1: owner: "luego de eso reanudas"; resumed after PR #1 merged (merge commit 8da94a9). The defect comes from SPIKE-07 (ADR-0011).
