# ADR-0011 — Knowledge retrieval feasibility (SPIKE-07)

**Summary:** CodeGraph cannot answer for documentation or configuration; Markdown sections and JSON Pointer spans are feasible with the current dependencies, YAML and TOML only partially, FTS5 exists on Node 22.23.4 and 26.8.1, and the resolver stays English-shaped until E01b.

Status: accepted as a bounded probe result (SPIKE-07). It records only what was observed on the
pinned host; it enables no feature and adds no dependency. Date: 2026-12-08.

Covers §S3-§S8 and S11 of the specification amendment, plan items E-12..E-15, E01b and B-07, and the
open questions [ADR-0008](./0008-document-and-configuration-retrieval.md) recorded as
"verified versus hypothesis". No model call, no network, no paid run and no credential were used.

Pinned host: `codegraph` CLI **1.6.5** (global npm install of `@colbymchenry/codegraph` 1.6.5),
Node **26.8.1** and **22.23.4** (both installed locally), ripgrep **16.0.0** present on `PATH`
(unused by these probes), Linux x64. Evidence files are the six cases in
`tests/integration/spike-knowledge/`, plus two disposable scratch projects named in the closing
section.

## Context

[ADR-0008](./0008-document-and-configuration-retrieval.md) plans an internal knowledge provider that
extracts Markdown sections, JSON Pointer spans, YAML/TOML blocks and an index behind
`features.knowledgeRetrieval` / `features.knowledgeIndex`, and TECHNICAL_SPEC §3.2-§3.6 fixes the
extraction units, the four-step routing and the multilingual gap. Every one of those statements was
unmeasured. SPIKE-07 asks four questions whose answers can each invalidate a design choice, and it
costs no model call:

- (a) which non-code files does the installed CodeGraph index or report at all;
- (b) is source-accurate extraction of Markdown sections and JSON Pointer property spans feasible
  with the current dependencies, and how far can YAML/TOML get without a parser;
- (c) is SQLite FTS5 available in the built-in `node:sqlite` on the Node versions in play;
- (d) what does the current English-shaped intent resolver actually do with non-English queries.

## Observed

### (a) CodeGraph 1.6.5 does not cover the formats the amendment needs

Fixture `cg-spike07-noncode-*` (`tests/integration/spike-knowledge/support.ts`, case
`codegraph-non-code.test.ts`): one `README.md`, `config/settings.json`, `config/values.yaml`,
`openapi.yaml`, `config/pyproject.toml`, `notes.txt`, `page.mdx`, `config/setup.ini`, an
extensionless `Dockerfile`, one `src/index.ts` control and one `config/data.xml` control. Every
non-code file carries the same marker string.

Commands, all exit 0: `codegraph init -y <root>`, `codegraph status --json <root>`,
`codegraph files --json -p <root>`, `codegraph query --json -p <root> <term>`,
`codegraph status --strict <root>`.

| Observation | Evidence |
|---|---|
| Only four of eleven fixture files are in the index: `config/data.xml` (xml, 1 node), `config/values.yaml` and `openapi.yaml` (yaml, 0 nodes), `src/index.ts` (typescript, 3 nodes) | `files --json` lists exactly `["config/data.xml","xml",1]`, `["config/values.yaml","yaml",0]`, `["openapi.yaml","yaml",0]`, `["src/index.ts","typescript",3]`; `status.fileCount` is 4 |
| Markdown, JSON, TOML, plain text, MDX, INI and extensionless files are not discovered at all | no entry in `files --json`, not counted by `status.fileCount`, no `file` node, and `query --json` for the shared marker returns `[]` |
| A YAML document is *reported* as a file but has no node, no range and no query surface | `files --json` says `language: "yaml", nodeCount: 0` for both YAML files; `query` for `values`, `openapi`, `operationId` and `widget-service` all return `[]` |
| XML is discovered although the vendor's supported-language table does not list it, and yields only a `file` node (no element or attribute nodes) | `config/data.xml` has `nodeCount: 1` and `query data` returns one `file` node; the README's `## Supported Languages` table has no XML or YAML row |
| `status.languages` is `["typescript","xml","yaml"]`, `filesByLanguage` is `{typescript:1,xml:1,yaml:2}`, `parsedFilesByLanguage` is `{typescript:1}` | `status --json` |
| Unparsed non-code files do **not** surface as a problem: `unparsedLanguages` is `[]`, `index.filesWithParseErrors` is 0 and `status --strict` exits 0 | `status --json` and `status --strict` exit codes |
| Node ranges that exist are accurate for code: function `listWidgets` is `src/index.ts:3-5` and its slice is the real `export function listWidgets(): string[] {` block | `query --json listWidgets`; slice compared with the file bytes |
| A `file` node ends one line past the last content line **only when the file ends with a newline**: the newline-less TypeScript file reports `1-5` for 5 lines, the XML file reports `1-2` for 1 line | `query --json index` and `query --json data` against `countLines` and the trailing byte |
| No non-code range exists to verify: the YAML/XML coverage is a file record, not a structure | all of the above |

A second scratch matrix (`/tmp/spike07-probe-formats.*`) added `main.py`, `main.go`, `main.rs`,
`app.js`, `.sh`, `.sql`, `.jsonc`, `.cfg`, `.conf`, `.csv`, `.env`, `.lock`, `Makefile`, `LICENSE`
and `Gemfile`. Only Python, Go, Rust, JavaScript, XML and YAML were discovered; the shell and SQL
files were not, so the discovery filter is a language whitelist, not "any text file".

### (b) Bounded extraction with the current dependencies

Probe code lives in `tests/integration/spike-knowledge/{markdown-probe,json-probe,config-probe}.ts`
and is throwaway: it exists to measure span accuracy, not to ship. Every expectation slices the
fixture at the returned range and compares it with the text the file really holds.

**(b-i) Markdown sections: feasible.** `markdown-sections.test.ts` (10 cases).

| Observation | Evidence |
|---|---|
| ATX (`#`-`######`), Setext (`=`/`-` underline), a leading frontmatter block, fenced code and indented code are separated correctly | fixture `HANDBOOK`: 9 sections plus the `1-5` frontmatter unit; every heading line is the file's own line (`# Project handbook`, `Setext title`) |
| A section runs from its heading line to the line before the next heading of the same or higher level, so nested subsections stay inside the parent; the range is line-based and includes trailing blank lines | first `## Configuration` is `10-22` and its slice ends with the blank line before line 23 |
| Fenced code is opaque: a `#` line inside a fence is not a heading, and the section that owns the fence keeps it | no unit for `# not a heading`; `## Configuration` `10-22` contains the fenced block |
| A closer must use the same character and be at least as long as the opener | a 4-backtick fence is not closed by three backticks or by a tilde fence, so `# still code` stays code |
| An unclosed fence runs to end of file and is reported | `unterminated-fence:3`, one section `1-6` |
| A four-space indented `#` line is code, not a heading | no unit for line 32 of `HANDBOOK` |
| CRLF and LF copies produce identical units and notes | same fixture with `\r\n`; `assert.deepEqual` on units and notes |
| A heading-free document is one unstructured unit for the whole file | `1-3` for a 3-line file, note `heading-free` |
| Duplicate headings are distinguished by ancestry where ancestry differs, and need the range where it does not | two `Retries` under `Setup` / `Deployment` differ; the two `Configuration` headings share `Project handbook > Configuration` and are reported as `duplicate-heading-path`, with distinct `10-22` and `23-26` |

Not covered by the probe: headings inside blockquotes or list items, HTML blocks, reference
definitions, tab-stop indentation, and inline spans inside a title.

**(b-ii) JSON property spans and RFC 6901 pointers: feasible.** `json-pointer.test.ts` (6 cases).

| Observation | Evidence |
|---|---|
| 21 units over one document, with `~0`/`~1` escaping, an empty key, arrays and nested objects | pointer set includes `/service/a~1b`, `/service/m~0n`, `/service/a~01b` (key `a~1b`), `/service/` (key `""`), `/paths/1`, `/service/flags/2` |
| Every value span is the source's own bytes: parsing the slice equals the value the pointer names, for all 21 units including the root | `JSON.parse(slice)` compared with `valueAtPointer(JSON.parse(document), pointer)` |
| Escapes survive verbatim: `"caf\u00e9"` is returned with its six-character escape and parses to `café` | slice compared with the raw document text |
| Lines are derived from offsets, not from a re-rendered copy | for every unit `startLine`/`endLine` equal the newline count at that offset; `/service` is `2-14`, `/paths` is `15-18` |
| A duplicate member is reported and stays ambiguous: both units are marked, the pointer resolves to two spans, and `JSON.parse` silently keeps the last | `duplicate-key` record `{"pointer":"/retries","lines":[2,3]}`; `resolvePointer` returns 2 |
| Invalid input returns a typed failure with a reason and a line instead of a guessed structure | trailing comma → `expected-member-name` line 3; unterminated string → `unterminated-string` line 1; trailing content → `trailing-content` |

Limits: depth 32, 5,000 units and 1 MB are bounded; JSON5, comments and trailing commas are
rejected, which is the honest outcome for a configuration file that is not JSON.

**(b-iii) YAML and TOML: partially feasible, with named gaps.** `yaml-toml-blocks.test.ts` (10
cases). Line-aware block scanning with string awareness yields verified line spans for:

| Construct | Observed |
|---|---|
| YAML nested mappings and sequence items | `service` `1-8`, `service.tags` `4-6`, `service.tags[0]` `5-5`, `service.limits.retries` `8-8` |
| YAML block scalars and multi-line flow collections | `script` `1-3` (`block-scalar`), `paths` `6-9` (`flow-collection`) |
| YAML anchors/aliases/merge keys | reported as `anchor`, `alias-not-expanded`, `merge-key-not-expanded`; `service.retries` does **not** appear, because expansion needs the anchor graph |
| YAML unsafe tags | `!!python/object:evil {}` is reported as `unsafe-tag-not-evaluated` and only its line is returned |
| YAML duplicate keys | `duplicate-key:retries:1,2` while both spans stay listable |
| A real OpenAPI document | key paths `paths./widgets.get.operationId` `8-8` and `paths./widgets.get.responses.200.description` with exact slices |
| TOML tables, dotted keys, multi-line arrays and multi-line strings | `[service]` `1-5`, `service.limits.retries` `5-5`, `retries` array `1-4`, `description` `5-8`, `paths` array `9-11` |
| TOML string awareness | `paths = ["]",` then `"a]b",` then `]` spans `9-11`; a string-unaware `]` counter would close on line 9 |
| TOML duplicate keys and arrays of tables | `duplicate-key:retries:1,2`; `plugins[0]`/`plugins[1]` are separate tables and their `name` keys are not duplicates |

What genuinely needs a library, and was therefore not attempted: alias/merge-key expansion,
multi-document YAML semantics, scalar value boundaries (a `|` block's value versus its line span),
YAML complex keys (`? key`) and tab-stop indentation, TOML sub-tables below an array of tables (the
probe flattens them and says so), and TOML value validation (dates, escapes). If a later item needs
those, the smallest candidates are the `yaml` package (it exposes node ranges) and `smol-toml`; this
probe adds none, because no requirement names them and line spans plus a typed fallback answer the
`read key`/`read section` obligation.

One addressing defect is visible in the probe: a dotted path cannot distinguish a key that contains
a dot. `'"a.b": 1'` and `a:\n  b: 2` both scan to `a.b`. YAML/TOML therefore need an escaped
segment syntax (the JSON side already has RFC 6901) or must report the collision.

### (c) FTS5 is available in `node:sqlite` and needs no flag

Run on both installed versions with `--input-type=module -e` importing `node:sqlite`, then again as
`node --test tests/integration/spike-knowledge/node-sqlite-fts5.test.ts`; exit 0 on each.

| Observation | Node 22.23.4 | Node 26.8.1 |
|---|---|---|
| `node:sqlite` imports without a flag | yes, prints `ExperimentalWarning: SQLite is an experimental feature and might change at any time` on stderr | yes, no warning |
| `CREATE VIRTUAL TABLE docs USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2')` | created | created |
| `INSERT` + `SELECT rowid, bm25(docs) AS score … WHERE docs MATCH ? ORDER BY score` | works; scores `-0.7686825949904529` then `-0.7034170916422069` (negative, best first) | identical values |
| `PRAGMA compile_options` FTS entries | `ENABLE_FTS3,ENABLE_FTS3_PARENTHESIS,ENABLE_FTS5` | identical |
| `fts5vocab` | requires `CREATE VIRTUAL TABLE vocab USING fts5vocab(docs, 'row')`; a direct `SELECT … FROM fts5vocab` fails with `no such table: fts5vocab` | identical |
| Tokenizer behaviour | `remove_diacritics 2` folds `actualización`→`actualizacion`, `sesión`→`sesion`, `guía`→`guia` | identical |
| CJK tokenization | a space-free CJK run is **one** token: vocab holds `如何刷新会话`, `MATCH '会话'` matches only the row whose title is that exact token, `MATCH '刷新'` returns nothing | identical |
| Arabic | space-separated words are ordinary tokens (`تحديث`, `الجلسة`) and match | identical |

Not observed: Node 22.19.0 (not installed) and any "FTS5 unavailable" error text, because it was
available on every runtime tested. The declared floor therefore remains unverified for FTS5.

### (d) The resolver is English-shaped, but identifier/path/key extraction is not

`multilingual-intent.test.ts` (9 cases) calls the shipped `resolveIntent` with fixed identifiers,
paths and keys and non-English prose. Exact term sets:

| Query | shape / mode | terms | structural terms |
|---|---|---|---|
| `Where is refreshSession implemented?` | question / hybrid | `refreshSession, refresh, Session` | `refreshSession` |
| `¿Dónde se actualiza refreshSession?` | question / hybrid | `refreshSession, nde, se, actualiza, refresh` | `refreshSession` |
| `¿Cómo funciona src/session.ts?` | question / hybrid | `session.ts, mo, funciona, src, session` | `session.ts` |
| `donde se actualiza refreshSession` | natural-language / hybrid | `refreshSession, donde, se, actualiza, refresh` | `refreshSession` |
| `¿Dónde se define retries?` | question / hybrid | `nde, se, define, retries` | `nde, se, define, retries` |
| `¿Dónde se define el límite de reintentos?` | question / hybrid | `nde, se, define, el, mite` | same |
| `如何找到 refreshSession 的定义?` | question / hybrid | `refreshSession, refresh, Session` | `refreshSession` |
| `如何找到会话刷新函数` | **literal / textual** | the whole sentence as one term | the whole sentence |
| `refreshSession はどこで更新されますか？` | **natural-language** / hybrid | `refreshSession, refresh, Session` | `refreshSession` |
| `Где обновляется refreshSession?` | question / hybrid | `refreshSession, refresh, Session` | `refreshSession` |
| `أين يتم تحديث refreshSession؟` | **natural-language** / hybrid | `refreshSession, refresh, Session` | `refreshSession` |
| `Wie funktioniert die Sitzung?` | question / hybrid | `Wie, funktioniert, die, Sitzung` | same |
| `Wo wird refreshSession aufgerufen?` | question / hybrid | `refreshSession, Wo, wird, aufgerufen, refresh` | `refreshSession` |

What those term sets mean, as observed rather than interpreted:

1. **Tokenization is ASCII-only.** `identifierTokens` and `keywords` split on `[^A-Za-z0-9_$.:-]`
   and `[^A-Za-z0-9_$]`, so Chinese, Japanese and Arabic prose contributes no term at all while
   the ASCII identifier beside it survives. That part needs no change.
2. **Accented Latin prose is fragmented into new terms.** `¿Dónde`→`nde`, `¿Cómo`→`mo`,
   `límite`→`mite`, and `reintentos` is pushed out of the five-term list entirely. The fragments
   are not strong (identifier-like) terms, but they are ordinary lookup terms: they take the
   budget slots that follow a strong term, and when the query contains no strong term they are
   what the structural lookup uses.
3. **Non-English function words are not stopwords.** German `Wo`, `wird`, `aufgerufen` and Spanish
   `se`, `define`, `donde` are ordinary terms, and they consume the retrieval budget.
4. **The budget turns that into lost evidence.** `resolveIntent("¿Dónde se define retries?")`
   returns `nde, se, define, retries`; the pipeline looks up `DEFAULT_EXPLORE_BUDGETS.maxTerms` =
   2 terms structurally and the same number as text patterns, so `retries` is looked up neither
   structurally nor textually.
5. **Question detection is English-only.** `?` and an English first word decide `question`; the
   Arabic `؟` and the Japanese `？` do not, so those queries become `natural-language`, and a
   Chinese sentence with no ASCII token and no ASCII `?` becomes a `literal` whose term is the
   whole sentence (also handed to the structural provider, since `wantsStructural` only checks
   that terms exist).
6. **Path/extension extraction is script-agnostic already.** `src/session.ts` still resolves to
   `["session.ts", …]` and `config/settings.json` to a `settings.json` term even inside Spanish
   prose, because a path with a known extension is an ASCII shape.

## Not observed

- Node 22.19.0: not installed, so FTS5 on the declared floor is unproven, and no "FTS5 missing"
  error text exists to quote.
- Any CodeGraph version other than 1.6.5, and Windows/macOS behaviour.
- Why 1.6.5 discovers YAML and XML without producing nodes: the CLI is a bundled binary and the
  vendor README's supported-language table lists neither language, so only the effect is recorded.
- CodeGraph behaviour on git-ignored, oversized or generated non-code files beyond the defaults
  exercised here.
- YAML/TOML beyond the constructs listed above: alias expansion correctness, multi-document
  streams, scalar value boundaries, TOML dates.
- Anything about retrieval quality: no document/config pipeline, no fusion, no `read section`/`key`
  surface, no index, no B-07 pilot, no model.
- ripgrep 16.0.0: present, not exercised here; discovery semantics are unchanged by this probe.

## Decision

| Question | Verdict |
|---|---|
| (a) Can the amendment rely on CodeGraph for documentation and configuration? | **No.** Markdown, JSON, TOML, plain text, MDX, INI and extensionless files are invisible to `files`, `status` and `query`. YAML is listed as a file with `nodeCount: 0` and no range; XML gets a file node only. The knowledge provider must extract these formats itself, must never claim graph coverage for them, and may use `status`/`files` only as a hint about code files. |
| (b) Is source-accurate extraction feasible with the current dependencies? | **Markdown: feasible. JSON Pointer spans: feasible. YAML/TOML: partially feasible.** Line-aware scanning with string awareness returns verified spans for the common constructs and reports anchors, aliases, merge keys, unsafe tags and duplicate keys instead of guessing. No dependency is added; constructs that need one stay typed `unsupported` and degrade to exact text. |
| (c) Is FTS5 available? | **Available and unflagged on Node 22.23.4 and 26.8.1** (`CREATE VIRTUAL TABLE … fts5`, `bm25()`, `ENABLE_FTS5`). **Unverified on 22.19.0.** The conditional index (E-11) therefore has a runtime, but still no measured need; CJK would need a different tokenizer because `unicode61` keeps a space-free run as one token. |
| (d) What must E01b change? | Treat the current resolver as an English-only heuristic and change four things: tokenize on Unicode letter/number boundaries; let only whole Latin-script words reach the English stopword/question tables (fragments must never become terms); detect a question from `?`/`？`/`؟` and structural signals instead of an English word list; keep language detection as a reporting hint only. Until then, non-English behaviour is a documented limitation. |

Consequences for the planned items, and nothing beyond them:

- **W03 (knowledge provider).** Extraction is the provider's own job for `.md`, `.json`, `.yaml`,
  `.yml`, `.toml`; `.mdx`, `.txt`, `.ini` and extensionless files stay exact-text fallbacks. Every
  parse outcome needs the observed typed states (`partial`, `unsupported`, `stale`) and a
  duplicate/ambiguity report rather than a silent choice.
- **A02 (`read section`/`key`).** Markdown sections can be addressed by ancestry plus range; JSON
  by RFC 6901 pointer. YAML/TOML need an escaped segment syntax before they can be addressed
  unambiguously, because a dotted path collides on keys that contain a dot.
- **A01/A03 (`content`, `grep` annotations).** Annotations may only use a verified span; the probe
  shows which spans exist and which formats have none.
- **E01/E01b and B07 fixtures.** The multilingual fixtures must assert the term sets in the table
  above, not prose about them, so the change is measurable; the English stopword tables may stay
  only as a refinement of Latin-script prose.
- **E11 (index).** FTS5 exists on 22.23.4 and 26.8.1, so the option is real; it stays conditional
  on measurement (B03a) and on a tokenizer decision for CJK. No document may now claim FTS5 for
  22.19.0.

## Consequences of the probe itself

- The probe adds no production code, no contract and no dependency. Its six cases run in
  `npm run test:integration` (`node --test 'tests/integration/spike-knowledge/**/*.test.ts'`); the
  CodeGraph case skips with the transport suite's diagnostic when the CLI is absent, which was
  verified by running it with `PATH` filtered of the CodeGraph install (4 skipped, 1 pass).
- The extractors are deliberate throwaways: they measure feasibility and are not the provider.
  A later W03 implementation should not import them; it should meet the same span assertions.
- The assertions pin one CLI and one resolution behaviour on purpose: an upgrade that changes
  discovery or ranges fails these cases instead of silently changing what the amendment claims.
- `docs/IMPLEMENTATION_PLAN.md` §11 still lists SPIKE-07 as pending; updating that status line was
  outside this task's edit surface and is left to the parent.
- Scratch projects created outside the worktree for the manual runs: `/tmp/spike07-probe-a.*`,
  `/tmp/spike07-probe-formats.*`, `/tmp/spike07-fts5-probe.mjs`,
  `/tmp/spike07-scratch-path.txt`, `/tmp/strict.out` and `/tmp/strict.err`. The test suite itself
  removes every `mkdtemp` root it creates.

## Alternatives

- **Use CodeGraph for documentation.** Rejected by observation: it holds no Markdown, JSON, TOML or
  text node at all, and its YAML entry is a file record with `nodeCount: 0`.
- **Add a YAML/TOML parser now.** Rejected: no requirement names one, line spans answer the
  selectors for the common constructs, and the remaining gaps are reported as `unsupported`
  instead of being guessed. The named candidates (`yaml`, `smol-toml`) are recorded for the item
  that actually needs them.
- **Trust documentation for FTS5.** Rejected: it was created, queried and inspected on both
  runtimes, and the floor version is explicitly unverified.
- **Repair the multilingual resolver inside the probe.** Rejected: the resolver is production code
  outside this task's surface. The observed term sets are the input to E01b, not a fix.
- **An embeddings or model-based classifier for routing.** Out of scope and unchanged: §S7 forbids
  it as a baseline and this probe produced nothing that would justify it.
