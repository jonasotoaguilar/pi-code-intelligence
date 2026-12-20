/**
 * The shared extension -> grammar registry of the syntax-aware `rewrite` form (T4, S2-S6):
 * which repo-relative extensions have an ast-grep grammar, whether that grammar is builtin to
 * `@ast-grep/napi` or comes from an optional `@ast-grep/lang-*` package, and the grammar's
 * expando (meta-variable) character. This module is pure data plus the one path lookup; lazy
 * loading and registration live with the backend in `rewrite-ast.ts`, and file policy, scope
 * and scan bounds are unchanged by admitting more grammars here.
 *
 * Explicit non-goals, decided by probe evidence rather than convenience:
 * - Vue SFC (`.vue`) is deliberately NOT mapped. No `@ast-grep/lang-vue` grammar is installed,
 *   and the builtin Tsx grammar cannot parse a Vue single-file component (template/script/style
 *   blocks) faithfully, so pretending otherwise would match the wrong nodes. A `.vue` file in an
 *   AST scope surfaces as `unsupported-language` ineligible — visible, never silently skipped,
 *   and never claimed as supported.
 * - PHP (`.php`) is deliberately NOT mapped even though `@ast-grep/lang-php` is installed: the
 *   grammar loads and parses PHP, but `@ast-grep/napi` `pattern()` cannot compile a PHP code
 *   pattern — an unwrapped pattern such as `echo $A;` parses as inline HTML text and silently
 *   matches nothing, while the wrapped `<?php echo $A;` form is refused by `pattern()` as
 *   multiple AST nodes (php_tag + statement). Shipping `.php` as supported would therefore be a
 *   silent no-match trap; it surfaces as `unsupported-language` until a backend can compile PHP
 *   patterns honestly.
 *
 * Expando characters are the ones each installed `lang-*` package registers (probed from the
 * packages themselves): grammars whose `$` is not a valid identifier token use `µ` (python,
 * rust, go, csharp, ruby) or `_` (c, cpp), so a `$NAME` capture in a user pattern/template is
 * rewritten 1:1 to that character before parsing/compiling (offsets are preserved because both
 * characters are single UTF-16 code units). Grammars where `$NAME` already lexes as one token
 * keep `$` (java, lua, bash, yaml, json and the builtin JS/TS grammars).
 */

/** Every grammar an AST file may be matched under: builtin JS/TS plus the installed dynamic grammars. */
export type AstGrammarId =
  | "TypeScript"
  | "Tsx"
  | "JavaScript"
  | "python"
  | "rust"
  | "go"
  | "java"
  | "c"
  | "cpp"
  | "csharp"
  | "ruby"
  | "lua"
  | "bash"
  | "json"
  | "yaml";

/** One grammar of the registry: its extensions, origin and meta-variable (expando) character. */
export interface AstLanguageSpec {
  readonly grammar: AstGrammarId;
  readonly extensions: readonly string[];
  readonly builtin: boolean;
  /** Optional `@ast-grep/lang-*` package an on-demand registration imports; absent for builtin grammars. */
  readonly packageName?: string;
  /** Meta-variable character as registered by the grammar package (`$` when `$NAME` lexes directly). */
  readonly expandoChar: string;
}

const spec = (
  grammar: AstGrammarId,
  extensions: readonly string[],
  expandoChar: string,
  packageName?: string,
): AstLanguageSpec =>
  Object.freeze({ grammar, extensions: Object.freeze([...extensions]), builtin: packageName === undefined, packageName, expandoChar });

/** The full registry in validation order: builtin JS/TS first, then every installed dynamic grammar. */
export const AST_LANGUAGE_SPECS: readonly AstLanguageSpec[] = Object.freeze([
  spec("TypeScript", [".ts", ".mts", ".cts"], "$"),
  spec("Tsx", [".tsx"], "$"),
  spec("JavaScript", [".js", ".mjs", ".cjs", ".jsx"], "$"),
  spec("python", [".py", ".pyi"], "µ", "@ast-grep/lang-python"),
  spec("rust", [".rs"], "µ", "@ast-grep/lang-rust"),
  spec("go", [".go"], "µ", "@ast-grep/lang-go"),
  spec("java", [".java"], "$", "@ast-grep/lang-java"),
  spec("c", [".c", ".h"], "_", "@ast-grep/lang-c"),
  spec("cpp", [".cc", ".cpp", ".cxx", ".hpp", ".hh", ".hxx"], "_", "@ast-grep/lang-cpp"),
  spec("csharp", [".cs"], "µ", "@ast-grep/lang-csharp"),
  spec("ruby", [".rb"], "µ", "@ast-grep/lang-ruby"),
  spec("lua", [".lua"], "$", "@ast-grep/lang-lua"),
  spec("bash", [".sh", ".bash"], "$", "@ast-grep/lang-bash"),
  spec("json", [".json"], "$", "@ast-grep/lang-json"),
  spec("yaml", [".yaml", ".yml"], "$", "@ast-grep/lang-yaml"),
]);

const SPEC_BY_GRAMMAR: Readonly<Record<AstGrammarId, AstLanguageSpec>> = Object.freeze(
  Object.fromEntries(AST_LANGUAGE_SPECS.map((entry) => [entry.grammar, entry])) as Record<AstGrammarId, AstLanguageSpec>,
);

/** Extension (lowercase, with dot) to grammar. Every other extension is unsupported-language. */
export const AST_GRAMMAR_BY_EXTENSION: Readonly<Record<string, AstGrammarId>> = Object.freeze(
  Object.fromEntries(AST_LANGUAGE_SPECS.flatMap((entry) => entry.extensions.map((ext) => [ext, entry.grammar]))),
);

/** Every supported grammar, in validation order for mixed scopes. */
export const ALL_AST_GRAMMARS: readonly AstGrammarId[] = Object.freeze(AST_LANGUAGE_SPECS.map((entry) => entry.grammar));

/** The grammars supplied by optional `@ast-grep/lang-*` packages (all non-builtin specs). */
export const DYNAMIC_AST_GRAMMARS: readonly AstGrammarId[] = Object.freeze(
  AST_LANGUAGE_SPECS.filter((entry) => !entry.builtin).map((entry) => entry.grammar),
);

/** The registry spec of one grammar. */
export function astLanguageSpecForGrammar(grammar: AstGrammarId): AstLanguageSpec {
  return SPEC_BY_GRAMMAR[grammar];
}

/** The meta-variable (expando) character a grammar's captures are spelled with after rewriting. */
export function expandoCharForGrammar(grammar: AstGrammarId): string {
  return SPEC_BY_GRAMMAR[grammar].expandoChar;
}

/** True when the grammar ships inside `@ast-grep/napi` itself and needs no dynamic registration. */
export function isBuiltinAstGrammar(grammar: AstGrammarId): boolean {
  return SPEC_BY_GRAMMAR[grammar].builtin;
}

/** The grammar for one repo-relative path, or `undefined` when the extension is not registered. */
export function astGrammarForPath(path: string): AstGrammarId | undefined {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  if (dot <= 0) return undefined;
  return AST_GRAMMAR_BY_EXTENSION[basename.slice(dot).toLowerCase()];
}
