# Documentation audit — wording, cognitive load and coherence

Worktree: pi-code-intelligence-worktrees/no-changelog, branch chore/remove-changelog (PR #3 is open from it; audit commits are added here at the owner's request). No code, no benchmarks, no paid runs.

## Specs

- S1: Owner, quoted: "En el mismo worktree del changelog auditas todas las docs, que esten bien redactadas, que sea cognitivas y segun skill de docs architecture dice". Criteria come from the skill `gentle-ai-cognitive-doc-design`.
- S2: Skill patterns (quoted rules): "Lead with the answer: Put the decision, action, or outcome first. Context comes after." "Progressive disclosure: Start with the happy path, then add details, edge cases, and references." "Chunking: Group related information into small sections. Keep flat lists short." "Signposting: Use headings, labels, callouts, and summaries so readers know where they are." "Recognition over recall: Prefer tables, checklists, examples, and templates over prose that must be remembered." "Review empathy: Design docs so reviewers can verify intent without reconstructing the whole story." Default shape unless the repo has a stronger template: outcome-oriented title, one paragraph (what, who, why), quick path, details table, checklist, next step.
- S3: The audit changes presentation, not substance. It must not alter any requirement ID or its text meaning, acceptance criterion, priority, status, evidence, commit reference, measured number, ADR decision, or the wording of the early evidence gate G0 (plan section 12). Where text is wrong or contradicts another document, fix the factual error only when the right answer is established by another tracked document or an ADR, and list it.
- S4: Project rules: all documentation in English; tracked documents must stand alone and must never name the private research folder or its documents, or any repository used as inspiration (official dependency docs, standards and scientific papers may be cited); external benchmark numbers stay labeled author-reported; no unverified claim presented as a result.
- S5: Protected passages (open PR #2 edits them on another branch; touching them would create merge conflicts): docs/IMPLEMENTATION_PLAN.md section 11 entirely, docs/IMPLEMENTATION_PLAN.md line for item E01, docs/TECHNICAL_SPEC.md section 3.3 first paragraph beginning "Multilingual requirement and its current gap" and its following list, and the PRD risk line mentioning the resolver's vocabulary. Leave them byte-identical.
- S6: Owner pointed to the second skill, quoted: "/home/jona/.pi/agent/git/github.com/ismaelosuna7824/gentle-architecture-docs hablo de esa". Its rules apply together with S2: ground every statement, never invent numbers (TBD with owner), mark inference, one fact one place, Mermaid limited to flowchart/sequenceDiagram/stateDiagram-v2/erDiagram/classDiagram under 25 nodes without emoji, never delete a human-written section, front matter (title, owner, sources, verified, status) on documents, and `docs-check` as the check. Our folder conventions stay (docs/adrs plural, flat docs/*.md). Baseline `docs-check`: 17 documents, 17 front-matter findings and 1 broken link (ADR-0009). The criteria reached the workers as a follow-up message after they had started.

## Tasks

- T1 (S1-S5) Product and process docs: PRD.md, README.md, docs/METHODOLOGY.md, docs/BENCHMARKS.md. Commit: pending
- T2 (S1-S5) Architecture docs: docs/ARCHITECTURE.md, docs/TECHNICAL_SPEC.md, docs/SHELL_EXECUTION.md. Commit: pending
- T3 (S1-S5) Plan and contracts: docs/IMPLEMENTATION_PLAN.md (outside section 11 and the E01 row), contracts/TOOL_CONTRACTS.md, contracts/DATA_CONTRACTS.md. Commit: pending
- T4 (S1-S5) ADRs 0001-0011 (light edits only; ADRs are decision records) and a short navigation index docs/README.md. Commit: pending

## Log

- L1: owner asked for the audit after the CHANGELOG removal (PR #3).
