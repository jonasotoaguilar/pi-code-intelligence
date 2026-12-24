/**
 * Semantic Intelligence internal analysis (T3, S3-S5): deterministic, low-cost,
 * purely syntactic semantic summaries over supplied plain CIE facts.
 *
 * This module never parses with a compiler, never starts a process, and never
 * fabricates types: every type label is `parsed-annotation` (written in the
 * supplied signature), `inferred` (only from an injected hint or a literal
 * initializer/shape the caller supplied), or `verified-type` ONLY when the
 * caller injects a verified provider fact for that exact symbol/role. Symbol
 * answers are resolution *hints* over supplied imports/exports/re-exports and
 * declarations — ambiguous and unresolved cases are labelled, never guessed.
 * Control/data flow is a bounded textual scan of caller-supplied source text
 * and is abstained when no source is supplied; it is never a complete CFG.
 * Inputs are never mutated; ordering is deterministic; all outputs are capped.
 *
 * Parent wiring note: gate this behind `features.semanticIntelligence`
 * (default off). This module registers no tool, config, LSP, or process.
 */

import type { SyntaxFileFacts } from "./syntax.ts";
import type { MultilangSyntaxFileFacts } from "./syntax-multilang.ts";

export const SEMANTIC_MAX_CONTRACTS = 10_000;
export const SEMANTIC_MAX_ANNOTATIONS = 10_000;
export const SEMANTIC_MAX_HINTS = 10_000;
export const SEMANTIC_MAX_CONSUMERS = 1000;
export const SEMANTIC_MAX_PATHS = 200;
export const SEMANTIC_MAX_FLOW_EDGES = 500;

export type SemanticConfidence = "parsed-annotation" | "inferred" | "verified-type" | "unresolved" | "unknown";
export type SemanticStatus = "complete" | "partial" | "unknown";
/** Evidence tier for a consumer/impact edge: static syntax, injected verified, or mere textual candidate. */
export type SemanticEvidenceTier = "static" | "verified" | "textual-candidate" | "inferred";

export interface SemanticRangeLike {
  readonly startLine?: number;
  readonly endLine?: number;
  readonly startUtf16?: number;
  readonly endUtf16?: number;
}

export interface SemanticBindingInput {
  readonly kind?: string;
  readonly sourceName?: string | null;
  readonly localName?: string | null;
  readonly exportedName?: string | null;
  readonly isTypeOnly?: boolean;
  readonly text?: string;
}

export interface SemanticStatementInput {
  readonly kind: "import" | "export";
  readonly text: string;
  readonly specifier?: string | null;
  readonly declaredNames?: readonly string[];
  readonly bindings?: readonly SemanticBindingInput[];
  readonly isTypeOnly?: boolean;
  readonly isReExport?: boolean;
  readonly isNamespace?: boolean;
  readonly isSideEffect?: boolean;
}

export interface SemanticMemberInput {
  readonly name: string;
  readonly kind?: string;
  readonly typeText?: string;
  readonly signature?: string;
  readonly optional?: boolean;
}

export interface SemanticDeclarationInput {
  readonly name: string | null;
  readonly kind: string;
  readonly exported?: boolean;
  readonly isDefault?: boolean;
  readonly signature?: string;
  readonly text?: string;
  readonly range?: SemanticRangeLike;
  readonly declaratorKind?: string;
  readonly initializerKind?: string | null;
  readonly enclosingName?: string | null;
  readonly members?: readonly SemanticMemberInput[];
}

export interface SemanticCallInput {
  readonly kind?: string;
  readonly calleeText: string;
  readonly calleeBaseName?: string | null;
  readonly calleePropertyName?: string | null;
  readonly enclosingName?: string | null;
  readonly text?: string;
  readonly range?: SemanticRangeLike;
}

export interface SemanticFileInput {
  readonly path: string;
  readonly language?: string;
  readonly declarations?: readonly SemanticDeclarationInput[];
  readonly statements?: readonly SemanticStatementInput[];
  readonly calls?: readonly SemanticCallInput[];
  /** Caller-supplied source text; only used by the bounded textual flow scan. */
  readonly sourceText?: string;
  /** Parse/truncation honesty signals from CIE facts, when supplied. */
  readonly parseStatus?: string;
  readonly truncated?: boolean;
  readonly limitReasons?: readonly string[];
}

export interface SemanticSuppliedType {
  readonly file: string;
  readonly symbol: string;
  readonly role?: string;
  readonly typeText: string;
  /** Only `"verified"` may produce `verified-type`; every other tier stays inferred/parsed. */
  readonly tier: "verified" | "inferred" | "parsed";
}

export interface SemanticAnalysisInput {
  readonly files: readonly SemanticFileInput[];
  readonly verifiedTypes?: readonly SemanticSuppliedType[];
  readonly limitReasons?: readonly string[];
}

export interface SemanticAnalysisOptions {
  readonly maxContracts?: number;
  readonly maxTypeAnnotations?: number;
  readonly maxSymbolHints?: number;
  readonly maxSignatureChars?: number;
}

export interface TypeAnnotationEvidence {
  readonly file: string;
  readonly symbol: string;
  readonly role: "parameter" | "return" | "variable" | "field" | "member" | "type-alias" | "generic-constraint" | string;
  readonly parameterName?: string;
  readonly typeText: string;
  readonly confidence: Exclude<SemanticConfidence, "unresolved">;
}

export interface GenericParameter {
  readonly name: string;
  readonly constraint?: string;
}

export interface ParameterContract {
  readonly name: string;
  readonly typeText?: string;
  readonly optional: boolean;
  readonly rest: boolean;
  readonly destructured: boolean;
  readonly confidence: SemanticConfidence;
}

export interface MemberContract {
  readonly name: string;
  readonly kind: "field" | "method" | "property" | string;
  readonly typeText?: string;
  readonly signature?: string;
  readonly optional: boolean;
  readonly confidence: SemanticConfidence;
}

export interface SymbolContract {
  readonly file: string;
  readonly name: string;
  readonly kind: string;
  readonly exported: boolean;
  readonly isDefault: boolean;
  readonly signature: string;
  readonly parameters: readonly ParameterContract[];
  readonly returnType?: { readonly text: string; readonly confidence: SemanticConfidence };
  readonly typeText?: string;
  readonly generics: readonly GenericParameter[];
  readonly members: readonly MemberContract[];
  readonly extends: readonly string[];
  readonly implements: readonly string[];
  readonly confidence: SemanticConfidence;
  readonly provenance: "semantic-intelligence:syntactic";
}

export interface DeclaredType {
  readonly file: string;
  readonly name: string;
  readonly kind: string;
  readonly signature: string;
  readonly generics: readonly GenericParameter[];
  readonly confidence: SemanticConfidence;
}

export interface SymbolCandidate {
  readonly file: string;
  readonly name: string | null;
  readonly kind?: string;
  readonly via: string;
}

export interface SymbolHint {
  readonly file: string;
  readonly localName: string;
  readonly status: "resolved" | "ambiguous" | "unresolved" | "local";
  readonly via: "local-declaration" | "import" | "re-export" | "star-re-export" | "declaration";
  readonly specifier?: string;
  readonly candidates: readonly SymbolCandidate[];
  readonly reason?: string;
  readonly confidence: SemanticConfidence;
}

export interface SemanticAnalysis {
  readonly status: SemanticStatus;
  readonly tier: "syntactic-inferred";
  readonly contracts: readonly SymbolContract[];
  readonly declaredTypes: readonly DeclaredType[];
  readonly typeAnnotations: readonly TypeAnnotationEvidence[];
  readonly symbolHints: readonly SymbolHint[];
  readonly limits: readonly string[];
  readonly truncated: boolean;
  readonly totals: { readonly contracts: number; readonly typeAnnotations: number; readonly symbolHints: number; readonly files: number };
  readonly abstain: boolean;
  readonly abstainReasons: readonly string[];
}

// ---------------------------------------------------------------------------
// Small deterministic helpers (no input mutation)
// ---------------------------------------------------------------------------

function clampInt(v: number | undefined, fallback: number, min: number, max: number): number {
  return v === undefined || !Number.isFinite(v) ? fallback : Math.min(max, Math.max(min, Math.floor(v)));
}
function dedupeSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter(Boolean))].sort();
}
/** Evidence confidences never claim `unresolved`; that label is only for symbol hints. */
function evidenceConfidence(c: SemanticConfidence): Exclude<SemanticConfidence, "unresolved"> {
  return c === "unresolved" ? "unknown" : c;
}
function cmpStr(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

/** Split on a separator at bracket depth 0 (respecting <>( ){ }[] and quotes). */
function splitTopLevel(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0; let start = 0; let quote = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (quote) { if (ch === quote && text[i - 1] !== "\\") quote = ""; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if ("<([{".includes(ch)) depth += 1;
    else if (">)]}".includes(ch)) depth = Math.max(0, depth - 1);
    else if (ch === sep && depth === 0) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out;
}

function matchingClose(text: string, openAt: number, open: string, close: string): number {
  let depth = 0; let quote = "";
  for (let i = openAt; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (quote) { if (ch === quote && text[i - 1] !== "\\") quote = ""; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === open) depth += 1;
    else if (ch === close) { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function parseGenerics(sig: string): GenericParameter[] {
  const m = /<([^<>]*)>/.exec(sig);
  if (!m) return [];
  // Only treat the first <...> after the name/keywords region when it looks like
  // a type-parameter list (names optionally followed by `extends`). The caller
  // passes signatures where headers precede bodies, so the first list wins.
  const inner = m[1] as string;
  if (/[=;{}()]/.test(inner)) return [];
  const out: GenericParameter[] = [];
  for (const part of splitTopLevel(inner, ",")) {
    const t = part.trim().replace(/^[^A-Za-z_$]*/, "");
    const mm = /^([A-Za-z_$][\w$]*)\s*(?:extends\s+([\s\S]+))?$/.exec(t);
    if (mm) out.push({ name: mm[1] as string, ...((mm[2] ?? "").trim() ? { constraint: (mm[2] as string).trim() } : {}) });
  }
  return out;
}

function parseParams(sig: string): ParameterContract[] {
  const open = sig.indexOf("(");
  if (open === -1) return [];
  const close = matchingClose(sig, open, "(", ")");
  if (close === -1) return [];
  const inner = sig.slice(open + 1, close).trim();
  if (!inner) return [];
  const out: ParameterContract[] = [];
  for (const raw of splitTopLevel(inner, ",")) {
    let p = raw.trim();
    if (!p) continue;
    const rest = p.startsWith("...");
    if (rest) p = p.slice(3).trim();
    const destructured = p.startsWith("{") || p.startsWith("[");
    // Drop a top-level default (`= ...`) outside brackets.
    let head = p;
    let depth = 0;
    for (let i = 0; i < p.length; i += 1) {
      const ch = p[i] as string;
      if ("<([{".includes(ch)) depth += 1;
      else if (">)]}".includes(ch)) depth -= 1;
      else if (ch === "=" && depth === 0 && p[i + 1] !== ">") { head = p.slice(0, i).trim(); break; }
    }
    const colon = (() => { let d = 0; for (let i = 0; i < head.length; i += 1) { const c = head[i] as string; if ("<([{".includes(c)) d += 1; else if (">)]}".includes(c)) d -= 1; else if (c === ":" && d === 0) return i; } return -1; })();
    const namePart = (colon === -1 ? head : head.slice(0, colon)).trim();
    const typeText = colon === -1 ? undefined : head.slice(colon + 1).trim() || undefined;
    out.push({
      name: namePart.replace(/\?$/, ""),
      ...(typeText ? { typeText } : {}),
      optional: namePart.endsWith("?") || /\bundefined\b/.test(typeText ?? ""),
      rest, destructured,
      confidence: typeText ? "parsed-annotation" : "unknown",
    });
  }
  return out;
}

function parseReturnType(sig: string, kind: string): string | undefined {
  if (kind === "variable" || kind === "field") {
    const m = /:\s*([^=;{]+?)\s*(?:=|;|$)/.exec(sig);
    return m ? (m[1] as string).trim() : undefined;
  }
  const open = sig.indexOf("(");
  if (open === -1) return undefined;
  const close = matchingClose(sig, open, "(", ")");
  if (close === -1) return undefined;
  const rest = sig.slice(close + 1);
  const arrow = /^\s*=>\s*([^\s;{]+(?:<[^>]*>)?)/.exec(rest);
  if (arrow) return (arrow[1] as string).trim();
  const colon = /^\s*:\s*([^;{=]+?)(?:\s*\{|\s*;|\s*$)/.exec(rest);
  return colon ? (colon[1] as string).trim() : undefined;
}

function parseHeritage(sig: string): { extends: readonly string[]; implements: readonly string[] } {
  const ext: string[] = []; const impl: string[] = [];
  const head = sig.split("{")[0] ?? sig;
  // Ignore `extends` inside the leading type-parameter list (`<T extends X>`):
  // only heritage keywords after that balanced `<...>` span count.
  let from = 0;
  const gOpen = head.indexOf("<");
  if (gOpen !== -1) { const gClose = matchingClose(head, gOpen, "<", ">"); if (gClose !== -1) from = gClose + 1; }
  const tail = head.slice(from);
  const em = /\bextends\s+([A-Za-z_$][\w$]*(?:<[^>]*>)?)/.exec(tail);
  if (em) ext.push((em[1] as string).trim());
  const im = /\bimplements\s+([^{;]+)/.exec(tail);
  if (im) for (const t of splitTopLevel(im[1] as string, ",")) { const v = t.trim(); if (v) impl.push(v); }
  return { extends: dedupeSorted(ext), implements: dedupeSorted(impl) };
}

function parseInlineMembers(sig: string): MemberContract[] {
  const open = sig.indexOf("{");
  if (open === -1) return [];
  const close = matchingClose(sig, open, "{", "}");
  if (close === -1) return [];
  const body = sig.slice(open + 1, close);
  const out: MemberContract[] = [];
  for (const raw of splitTopLevel(body, ";")) {
    const part = raw.trim();
    if (!part || part.startsWith("//")) continue;
    const mm = /^([A-Za-z_$][\w$]*)\s*(\?)?\s*(\([\s\S]*)$/.exec(part);
    if (mm && part.includes("(")) {
      const params = parseParams(`${mm[1]}${mm[3]}`);
      const ret = parseReturnType(`${mm[1]}${mm[3]}`, "method");
      out.push({ name: mm[1] as string, kind: "method", ...(ret ? { typeText: ret } : {}), signature: part.slice(0, 240), optional: mm[2] === "?", confidence: ret ? "parsed-annotation" : "unknown" });
      void params;
      continue;
    }
    const fm = /^([A-Za-z_$][\w$]*)\s*(\?)?\s*:\s*([^;]+)$/.exec(part);
    if (fm) out.push({ name: fm[1] as string, kind: "field", typeText: (fm[3] as string).trim(), optional: fm[2] === "?", confidence: "parsed-annotation" });
  }
  return out;
}

const KIND_ALIAS: Readonly<Record<string, string>> = {
  const: "variable", let: "variable", var: "variable",
};

function suppliedTypeFor(supplied: readonly SemanticSuppliedType[], file: string, symbol: string, role: string): { typeText: string; confidence: SemanticConfidence } | undefined {
  const hit = supplied.find((s) => s.file === file && s.symbol === symbol && (s.role === undefined || s.role === role));
  if (!hit) return undefined;
  return { typeText: hit.typeText, confidence: hit.tier === "verified" ? "verified-type" : hit.tier === "inferred" ? "inferred" : "parsed-annotation" };
}

// ---------------------------------------------------------------------------
// CIE adapters (structural; no parser import at runtime beyond types)
// ---------------------------------------------------------------------------

/** Adapt JS/TS CIE `SyntaxFileFacts` to plain semantic input. */
export function semanticFileInputFromSyntaxFacts(facts: SyntaxFileFacts): SemanticFileInput {
  return {
    path: facts.path,
    language: facts.grammar ?? undefined,
    parseStatus: facts.parseStatus,
    truncated: facts.truncated,
    limitReasons: facts.limitReasons,
    declarations: facts.declarations.map((d) => ({
      name: d.name, kind: d.kind, exported: d.exported, isDefault: d.isDefault,
      signature: d.signature, text: d.text, range: d.range,
      ...(d.declaratorKind ? { declaratorKind: d.declaratorKind } : {}),
      ...(d.initializerKind !== undefined ? { initializerKind: d.initializerKind } : {}),
    })),
    statements: facts.statements.map((s) => ({
      kind: s.kind, text: s.text, specifier: s.specifier, declaredNames: s.declaredNames,
      bindings: s.bindings, isTypeOnly: s.isTypeOnly, isReExport: s.isReExport,
      isNamespace: s.isNamespace, isSideEffect: s.isSideEffect,
    })),
    calls: facts.calls.map((c) => ({ kind: c.kind, calleeText: c.calleeText, calleeBaseName: c.calleeBaseName, calleePropertyName: c.calleePropertyName, enclosingName: c.enclosingName, text: c.text, range: c.range })),
  };
}

/** Adapt multilang CIE facts to plain semantic input (enclosing types become members). */
export function semanticFileInputFromMultilangFacts(facts: MultilangSyntaxFileFacts): SemanticFileInput {
  const declarations: SemanticDeclarationInput[] = facts.declarations.map((d) => ({
    name: d.name, kind: d.kind, exported: d.exported, signature: d.signature, text: d.text, range: d.range,
    ...(d.enclosingName ? { enclosingName: d.enclosingName } : {}),
  }));
  // Attach member-like declarations (field/property/method with an enclosing
  // type) to that type's supplied members instead of inventing a structure.
  const byName = new Map<string, SemanticDeclarationInput[]>();
  for (const d of declarations) {
    if (d.enclosingName && d.name && ["field", "property", "method", "constructor"].includes(d.kind)) {
      const list = byName.get(d.enclosingName) ?? [];
      list.push(d); byName.set(d.enclosingName, list);
    }
  }
  const enriched = declarations.map((d) => {
    const members = d.name ? byName.get(d.name) : undefined;
    if (!members || members.length === 0) return d;
    return { ...d, members: members.map((m) => ({ name: m.name as string, kind: m.kind === "method" || m.kind === "constructor" ? "method" : "field", signature: m.signature })) };
  });
  return {
    path: facts.path,
    ...(facts.language ?? facts.grammar ? { language: (facts.language ?? facts.grammar) as string } : {}),
    parseStatus: facts.parseStatus, truncated: facts.truncated, limitReasons: facts.limitReasons,
    declarations: enriched,
    statements: facts.statements.map((s) => ({
      kind: s.kind === "export" ? "export" as const : "import" as const, text: s.text, specifier: s.specifier,
      declaredNames: s.declaredNames, bindings: s.bindings, isReExport: false, isNamespace: s.isNamespace, isSideEffect: s.isSideEffect,
    })),
    calls: facts.calls.map((c) => ({ kind: c.kind, calleeText: c.calleeText, calleeBaseName: c.calleeBaseName, calleePropertyName: c.calleePropertyName, enclosingName: c.enclosingName, text: c.text, range: c.range })),
  };
}

// ---------------------------------------------------------------------------
// Specifier probing over supplied files ONLY (labelled hint, never external)
// ---------------------------------------------------------------------------

const PROBE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

function probeSpecifier(fromFile: string, specifier: string, known: ReadonlySet<string>): string | undefined {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) return undefined; // external/bare: never resolved here
  const dir = fromFile.includes("/") ? fromFile.slice(0, fromFile.lastIndexOf("/")) : "";
  const joined = dir ? `${dir}/${specifier}` : specifier;
  const parts: string[] = [];
  for (const seg of joined.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop(); else parts.push(seg);
  }
  const base = parts.join("/");
  if (known.has(base)) return base;
  for (const ext of PROBE_EXTS) if (known.has(base + ext)) return base + ext;
  for (const ext of PROBE_EXTS) if (known.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
  return undefined;
}

function isTestLikePath(path: string): boolean {
  const seg = path.split("/");
  if (seg.includes("__tests__")) return true;
  const base = seg[seg.length - 1] ?? "";
  return /\.(test|spec)\.[^/]+$/.test(base) || /(^|\/)tests?\//.test(path);
}

// ---------------------------------------------------------------------------
// Core analysis
// ---------------------------------------------------------------------------

export function analyzeSemantics(input: SemanticAnalysisInput, options: SemanticAnalysisOptions = {}): SemanticAnalysis {
  const maxContracts = clampInt(options.maxContracts, SEMANTIC_MAX_CONTRACTS, 0, 1_000_000);
  const maxAnnotations = clampInt(options.maxTypeAnnotations, SEMANTIC_MAX_ANNOTATIONS, 0, 1_000_000);
  const maxHints = clampInt(options.maxSymbolHints, SEMANTIC_MAX_HINTS, 0, 1_000_000);
  const maxSig = clampInt(options.maxSignatureChars, 2000, 0, 100_000);
  const limits: string[] = [...(input.limitReasons ?? [])];
  const files = [...(input.files ?? [])].sort((a, b) => cmpStr(a.path, b.path));
  const known = new Set(files.map((f) => f.path));
  const supplied = input.verifiedTypes ?? [];

  if (files.length === 0) {
    return {
      status: "unknown", tier: "syntactic-inferred", contracts: [], declaredTypes: [], typeAnnotations: [], symbolHints: [],
      limits: [...limits, "abstain: no semantic files supplied; no contracts can be derived"], truncated: false,
      totals: { contracts: 0, typeAnnotations: 0, symbolHints: 0, files: 0 }, abstain: true,
      abstainReasons: ["no-files-supplied"],
    };
  }

  const contractsAll: SymbolContract[] = [];
  const declaredTypesAll: DeclaredType[] = [];
  const annotationsAll: TypeAnnotationEvidence[] = [];

  for (const file of files) {
    if (file.parseStatus && file.parseStatus !== "ok") limits.push(`${file.path}: parse status ${file.parseStatus}; semantic facts may be partial`);
    if (file.truncated) limits.push(`${file.path}: syntax facts truncated; semantic facts may be partial`);
    for (const lr of file.limitReasons ?? []) limits.push(`${file.path}: ${lr}`);
    for (const decl of file.declarations ?? []) {
      if (!decl.name) continue;
      const kind = decl.kind;
      const sig = (decl.signature ?? decl.text ?? "").slice(0, maxSig);
      const generics = parseGenerics(sig);
      const heritage = parseHeritage(sig);
      const params = ["function", "method", "constructor"].includes(kind) ? parseParams(sig) : [];
      const retText = parseReturnType(sig, kind);
      const varType = kind === "variable" ? retText : undefined;
      const aliasType = kind === "type-alias" ? (() => { const m = /=\s*([^;]+)/.exec(sig); return m ? (m[1] as string).trim() : undefined; })() : undefined;
      const suppliedVar = suppliedTypeFor(supplied, file.path, decl.name, "variable");
      const suppliedRet = suppliedTypeFor(supplied, file.path, decl.name, "return");
      const confidence: SemanticConfidence =
        suppliedRet?.confidence === "verified-type" || suppliedVar?.confidence === "verified-type" ? "verified-type"
        : suppliedRet?.confidence === "inferred" || suppliedVar?.confidence === "inferred" ? "inferred"
        : params.some((p) => p.confidence === "parsed-annotation") || retText || varType || aliasType ? "parsed-annotation"
        : [...(decl.members ?? [])].length > 0 || heritage.extends.length > 0 || heritage.implements.length > 0 ? "parsed-annotation"
        : "unknown";
      const members: MemberContract[] = [
        ...(decl.members ?? []).map((m): MemberContract => {
          const mRet = m.typeText ?? (m.signature ? parseReturnType(m.signature, m.kind ?? "method") : undefined);
          const mParams = m.signature ? parseParams(m.signature) : [];
          void mParams;
          const sup = suppliedTypeFor(supplied, file.path, `${decl.name}.${m.name}`, "member") ?? suppliedTypeFor(supplied, file.path, m.name, "member");
          return {
            name: m.name, kind: m.kind === "method" ? "method" : m.kind === "property" ? "property" : "field",
            ...(mRet ? { typeText: mRet } : {}), ...(m.signature ? { signature: m.signature.slice(0, maxSig) } : {}),
            optional: m.optional ?? false, confidence: sup?.confidence ?? (mRet ? "parsed-annotation" : "unknown"),
          };
        }),
        ...parseInlineMembers(sig),
      ];
      // Dedupe members by name+kind (supplied wins: it comes first).
      const seenM = new Set<string>(); const uniqMembers: MemberContract[] = [];
      for (const m of members) { const k = `${m.kind}:${m.name}`; if (!seenM.has(k)) { seenM.add(k); uniqMembers.push(m); } }
      uniqMembers.sort((a, b) => cmpStr(a.name, b.name) || cmpStr(a.kind, b.kind));

      const contract: SymbolContract = {
        file: file.path, name: decl.name, kind: KIND_ALIAS[kind] ?? kind,
        exported: decl.exported ?? false, isDefault: decl.isDefault ?? false,
        signature: sig, parameters: params,
        ...(((suppliedRet?.typeText ?? retText)) ? { returnType: { text: suppliedRet?.typeText ?? (retText as string), confidence: suppliedRet?.confidence ?? (retText ? "parsed-annotation" : "unknown") } } : {}),
        ...(((suppliedVar?.typeText ?? varType ?? aliasType)) ? { typeText: suppliedVar?.typeText ?? varType ?? aliasType } : {}),
        generics, members: uniqMembers, extends: heritage.extends, implements: heritage.implements,
        confidence, provenance: "semantic-intelligence:syntactic",
      };
      contractsAll.push(contract);

      if (["interface", "class", "type-alias", "enum"].includes(kind)) {
        declaredTypesAll.push({ file: file.path, name: decl.name, kind: contract.kind, signature: sig, generics, confidence: aliasType || generics.length ? "parsed-annotation" : confidence === "unknown" ? "parsed-annotation" : confidence });
      }
      for (const p of params) {
        const sup = suppliedTypeFor(supplied, file.path, decl.name, "parameter");
        const text = sup?.typeText ?? p.typeText;
        if (text) annotationsAll.push({ file: file.path, symbol: decl.name, role: "parameter", parameterName: p.name, typeText: text, confidence: evidenceConfidence(sup?.confidence ?? p.confidence) });
      }
      if (contract.returnType) annotationsAll.push({ file: file.path, symbol: decl.name, role: "return", typeText: contract.returnType.text, confidence: evidenceConfidence(contract.returnType.confidence) });
      if (contract.typeText) annotationsAll.push({ file: file.path, symbol: decl.name, role: kind === "type-alias" ? "type-alias" : "variable", typeText: contract.typeText, confidence: evidenceConfidence(suppliedVar?.confidence ?? "parsed-annotation") });
      for (const m of uniqMembers) if (m.typeText) annotationsAll.push({ file: file.path, symbol: decl.name, role: m.kind === "method" ? "return" : "member", typeText: m.typeText, confidence: evidenceConfidence(m.confidence) });
      for (const g of generics) if (g.constraint) annotationsAll.push({ file: file.path, symbol: decl.name, role: "generic-constraint", parameterName: g.name, typeText: g.constraint, confidence: "parsed-annotation" });
    }
  }

  contractsAll.sort((a, b) => cmpStr(a.file, b.file) || cmpStr(a.name, b.name) || cmpStr(a.signature, b.signature));
  declaredTypesAll.sort((a, b) => cmpStr(a.file, b.file) || cmpStr(a.name, b.name));
  annotationsAll.sort((a, b) => cmpStr(a.file, b.file) || cmpStr(a.symbol, b.symbol) || cmpStr(a.role, b.role) || cmpStr(a.parameterName ?? "", b.parameterName ?? "") || cmpStr(a.typeText, b.typeText));

  // --- Symbol resolution hints -------------------------------------------
  const declByFileName = new Map<string, SemanticDeclarationInput[]>();
  for (const f of files) for (const d of f.declarations ?? []) {
    if (!d.name) continue;
    const k = `${f.path}\u0000${d.name}`;
    const list = declByFileName.get(k) ?? []; list.push(d); declByFileName.set(k, list);
  }
  const exportedNamesOf = (path: string): string[] => {
    const names = new Set<string>();
    const f = files.find((x) => x.path === path);
    if (!f) return [];
    for (const d of f.declarations ?? []) if (d.name && (d.exported || d.isDefault)) names.add(d.name);
    for (const s of f.statements ?? []) {
      if (s.kind !== "export") continue;
      if (s.specifier && !s.isNamespace) for (const b of s.bindings ?? []) { const n = b.exportedName ?? b.sourceName; if (n && n !== "*") names.add(n); }
      if (!s.specifier) for (const n of s.declaredNames ?? []) names.add(n);
      for (const n of s.declaredNames ?? []) names.add(n);
    }
    return [...names].sort();
  };

  const hintsAll: SymbolHint[] = [];
  const pushHint = (h: SymbolHint) => hintsAll.push(h);

  for (const file of files) {
    // Local declarations: duplicates are ambiguous, never guessed.
    const counts = new Map<string, number>();
    for (const d of file.declarations ?? []) if (d.name) counts.set(d.name, (counts.get(d.name) ?? 0) + 1);
    for (const [name, count] of [...counts.entries()].sort((a, b) => cmpStr(a[0], b[0]))) {
      const decls = declByFileName.get(`${file.path}\u0000${name}`) ?? [];
      if (count > 1) {
        pushHint({ file: file.path, localName: name, status: "ambiguous", via: "declaration", candidates: decls.map((d) => ({ file: file.path, name, kind: d.kind, via: "declaration" })), reason: `${count} declarations named "${name}" in this file`, confidence: "unresolved" });
      } else {
        pushHint({ file: file.path, localName: name, status: "local", via: "local-declaration", candidates: decls.map((d) => ({ file: file.path, name, kind: d.kind, via: "local-declaration" })), confidence: "inferred" });
      }
    }
    for (const stmt of file.statements ?? []) {
      const isImport = stmt.kind === "import";
      const target = stmt.specifier ? probeSpecifier(file.path, stmt.specifier, known) : undefined;
      for (const b of stmt.bindings ?? []) {
        const localName = b.localName ?? b.exportedName ?? b.sourceName;
        if (!localName) continue;
        const via = isImport ? "import" as const : stmt.isReExport ? "re-export" as const : "import" as const;
        if (b.kind === "namespace" || b.sourceName === "*") {
          if (stmt.specifier && !target) pushHint({ file: file.path, localName, status: "unresolved", via: isImport ? "import" : "re-export", specifier: stmt.specifier, candidates: [], reason: `target for "${stmt.specifier}" is not among supplied files`, confidence: "unresolved" });
          else if (target) pushHint({ file: file.path, localName, status: "resolved", via: isImport ? "import" : "star-re-export", specifier: stmt.specifier ?? undefined, candidates: [{ file: target, name: "*", via }], confidence: "inferred" });
          continue;
        }
        const wanted = isImport ? (b.sourceName ?? localName) : (b.exportedName ?? b.sourceName ?? localName);
        const originName = isImport ? wanted : (b.sourceName ?? wanted);
        if (!stmt.specifier) {
          // Local export of a local binding: resolves iff declared locally.
          const localDecls = declByFileName.get(`${file.path}\u0000${originName}`) ?? [];
          pushHint(localDecls.length === 1
            ? { file: file.path, localName, status: "resolved", via: "local-declaration", candidates: [{ file: file.path, name: originName, kind: localDecls[0]?.kind, via: "local-declaration" }], confidence: "inferred" }
            : { file: file.path, localName, status: localDecls.length > 1 ? "ambiguous" : "unresolved", via: "local-declaration", candidates: localDecls.map((d) => ({ file: file.path, name: originName, kind: d.kind, via: "local-declaration" })), reason: localDecls.length > 1 ? "ambiguous local binding" : "no local declaration for exported binding", confidence: localDecls.length > 0 ? "inferred" : "unresolved" });
          continue;
        }
        if (!target) {
          pushHint({ file: file.path, localName, status: "unresolved", via, specifier: stmt.specifier, candidates: [], reason: `specifier "${stmt.specifier}" does not resolve within supplied files`, confidence: "unresolved" });
          continue;
        }
        const cands = (declByFileName.get(`${target}\u0000${originName}`) ?? []).map((d) => ({ file: target, name: originName, kind: d.kind, via }));
        if (cands.length === 1) pushHint({ file: file.path, localName, status: "resolved", via, specifier: stmt.specifier, candidates: cands, confidence: "inferred" });
        else if (cands.length > 1) pushHint({ file: file.path, localName, status: "ambiguous", via, specifier: stmt.specifier, candidates: cands, reason: `multiple declarations named "${originName}" in target`, confidence: "unresolved" });
        else pushHint({ file: file.path, localName, status: "unresolved", via, specifier: stmt.specifier, candidates: [], reason: `target file has no declaration named "${originName}"`, confidence: "unresolved" });
      }
      // Star re-export: one hint per name the target exports (supplied files only).
      if (stmt.kind === "export" && stmt.isNamespace && stmt.specifier && target) {
        for (const name of exportedNamesOf(target)) {
          pushHint({ file: file.path, localName: name, status: "resolved", via: "star-re-export", specifier: stmt.specifier, candidates: [{ file: target, name, via: "star-re-export" }], confidence: "inferred" });
        }
      }
    }
  }
  hintsAll.sort((a, b) => cmpStr(a.file, b.file) || cmpStr(a.localName, b.localName) || cmpStr(a.via, b.via) || cmpStr(a.status, b.status));

  const contracts = contractsAll.slice(0, maxContracts);
  const typeAnnotations = annotationsAll.slice(0, maxAnnotations);
  const symbolHints = hintsAll.slice(0, maxHints);
  const truncated = contracts.length < contractsAll.length || typeAnnotations.length < annotationsAll.length || symbolHints.length < hintsAll.length;
  if (contracts.length < contractsAll.length) limits.push(`contract cap reached (max ${maxContracts}); ${contractsAll.length - contracts.length} omitted`);
  if (typeAnnotations.length < annotationsAll.length) limits.push(`type-annotation cap reached (max ${maxAnnotations}); ${annotationsAll.length - typeAnnotations.length} omitted`);
  if (symbolHints.length < hintsAll.length) limits.push(`symbol-hint cap reached (max ${maxHints}); ${hintsAll.length - symbolHints.length} omitted`);
  limits.push("semantic labels are parsed/inferred syntactic hints; verified-type only from injected verified provider facts");
  limits.push("symbol resolution is over supplied files only; external/bare specifiers and dynamic import() are unresolved here");

  const hasUnresolved = symbolHints.some((h) => h.status === "unresolved" || h.status === "ambiguous");
  const hasParseIssue = files.some((f) => (f.parseStatus && f.parseStatus !== "ok") || f.truncated);
  const status: SemanticStatus = truncated || hasUnresolved || hasParseIssue ? "partial" : "complete";
  return {
    status,
    tier: "syntactic-inferred",
    contracts, declaredTypes: declaredTypesAll, typeAnnotations, symbolHints,
    limits: dedupeSorted(limits), truncated,
    totals: { contracts: contractsAll.length, typeAnnotations: annotationsAll.length, symbolHints: hintsAll.length, files: files.length },
    abstain: false, abstainReasons: [],
  };
}

// ---------------------------------------------------------------------------
// Semantic impact
// ---------------------------------------------------------------------------

export type SemanticChangeKind = "signature" | "rename" | "remove" | "type-change" | "member-change" | "implementation" | "unknown";
export const BREAKING_CHANGE_KINDS: ReadonlySet<SemanticChangeKind> = new Set(["signature", "rename", "remove", "type-change", "member-change"]);

export interface SemanticConsumerInput {
  readonly file: string;
  readonly symbol?: string;
  readonly kind?: "caller" | "importer" | "dependent" | "test" | string;
  readonly confidence?: string;
  readonly tier?: SemanticEvidenceTier;
  readonly path?: readonly string[];
}

export interface SemanticImpactConsumer {
  readonly file: string;
  readonly symbol: string;
  readonly relation: "caller" | "importer" | "dependent" | "test";
  readonly tier: SemanticEvidenceTier;
  readonly isTest: boolean;
  readonly contractBreaking: boolean;
}

export interface SemanticImpact {
  readonly status: SemanticStatus;
  readonly abstain: boolean;
  readonly abstainReasons: readonly string[];
  readonly target?: { readonly file: string; name: string };
  readonly direct: readonly SemanticImpactConsumer[];
  readonly contractBreaking: readonly SemanticImpactConsumer[];
  readonly possibleConsumers: readonly SemanticImpactConsumer[];
  readonly candidateTests: readonly SemanticImpactConsumer[];
  readonly paths: readonly (readonly string[])[];
  readonly limits: readonly string[];
  readonly truncated: boolean;
  readonly totals: { readonly consumers: number; readonly candidateTests: number; readonly paths: number };
}

export interface SemanticImpactOptions {
  readonly changeKind?: SemanticChangeKind;
  readonly maxConsumers?: number;
  readonly maxPaths?: number;
  readonly maxDepth?: number;
}

function consumerTier(c: SemanticConsumerInput): SemanticEvidenceTier {
  if (c.tier) return c.tier;
  if (c.confidence === "verified-type" || c.confidence === "verified-syntax" || c.confidence === "resolved-config") return "verified";
  if (c.confidence === "textual-candidate") return "textual-candidate";
  if (c.confidence === "inferred") return "inferred";
  return "static";
}

export function analyzeSemanticImpact(
  input: SemanticAnalysisInput & { readonly consumers?: readonly SemanticConsumerInput[] },
  target: { readonly file: string; readonly name: string },
  options: SemanticImpactOptions = {},
): SemanticImpact {
  const maxConsumers = clampInt(options.maxConsumers, SEMANTIC_MAX_CONSUMERS, 0, 1_000_000);
  const maxPaths = clampInt(options.maxPaths, SEMANTIC_MAX_PATHS, 0, 1_000_000);
  const maxDepth = clampInt(options.maxDepth, 4, 0, 32);
  const change = options.changeKind ?? "unknown";
  const breaking = BREAKING_CHANGE_KINDS.has(change);
  const analysis = analyzeSemantics(input);
  const found = analysis.contracts.find((c) => c.file === target.file && c.name === target.name);
  if (!found && !analysis.symbolHints.some((h) => h.file === target.file && h.localName === target.name)) {
    return {
      status: "unknown", abstain: true,
      abstainReasons: [`target "${target.name}" in ${target.file} not found among supplied declarations/hints; impact cannot be derived`],
      target: { file: target.file, name: target.name },
      direct: [], contractBreaking: [], possibleConsumers: [], candidateTests: [], paths: [],
      limits: ["abstain: unknown target; no impact claimed"], truncated: false,
      totals: { consumers: 0, candidateTests: 0, paths: 0 },
    };
  }

  const byKey = new Map<string, SemanticImpactConsumer>();
  const add = (c: SemanticImpactConsumer) => {
    const k = `${c.file}\u0000${c.symbol}\u0000${c.relation}\u0000${c.tier}`;
    if (!byKey.has(k)) byKey.set(k, c);
  };
  // Supplied consumers first (explicit evidence wins ordering after sort anyway).
  for (const c of input.consumers ?? []) {
    const relation = (c.kind === "test" ? "test" : c.kind === "caller" ? "caller" : c.kind === "importer" ? "importer" : "dependent") as SemanticImpactConsumer["relation"];
    const tier = consumerTier(c);
    add({ file: c.file, symbol: c.symbol ?? target.name, relation, tier, isTest: relation === "test" || isTestLikePath(c.file), contractBreaking: breaking && tier !== "textual-candidate" });
  }
  // Derived consumers from supplied calls/imports (static syntactic facts only).
  const known = new Set((input.files ?? []).map((f) => f.path));
  for (const f of [...(input.files ?? [])].sort((a, b) => cmpStr(a.path, b.path))) {
    for (const call of f.calls ?? []) {
      const callee = call.calleePropertyName ?? call.calleeBaseName;
      if (callee === target.name) add({ file: f.path, symbol: target.name, relation: "caller", tier: "static", isTest: isTestLikePath(f.path), contractBreaking: breaking });
    }
    for (const stmt of f.statements ?? []) {
      if (stmt.kind !== "import" || !stmt.specifier) continue;
      const resolved = probeSpecifier(f.path, stmt.specifier, known);
      const hit = resolved === target.file && (stmt.bindings ?? []).some((b) => (b.sourceName ?? b.localName) === target.name);
      if (hit) add({ file: f.path, symbol: target.name, relation: "importer", tier: "static", isTest: isTestLikePath(f.path), contractBreaking: breaking });
    }
    if (f.sourceText && /\bimport\s*\(/.test(f.sourceText)) {
      // Dynamic import cannot be attributed to this target: recorded via limits below.
    }
  }
  void found;

  const all = [...byKey.values()].sort((a, b) => cmpStr(a.file, b.file) || cmpStr(a.relation, b.relation) || cmpStr(a.tier, b.tier));
  const directAll = all.filter((c) => c.tier !== "textual-candidate");
  const possibleAll = all.filter((c) => c.tier === "textual-candidate");
  const breakingAll = all.filter((c) => c.contractBreaking);
  const testsAll = all.filter((c) => c.isTest && c.tier !== "textual-candidate");
  const truncated = all.length > maxConsumers;
  const capped = all.slice(0, maxConsumers);
  const inCapped = (list: readonly SemanticImpactConsumer[]) => list.filter((c) => capped.includes(c));

  // Dependency paths: supplied consumer paths first, then 1-hop importer
  // chains derivable from supplied statements, bounded by depth/caps.
  const pathKeys = new Set<string>(); const paths: string[][] = [];
  const addPath = (p: readonly string[]) => {
    const key = p.join("\u0001");
    if (!pathKeys.has(key) && paths.length < maxPaths) { pathKeys.add(key); paths.push([...p]); }
  };
  for (const c of input.consumers ?? []) if (c.path && c.path.length > 0 && (c.symbol === undefined || c.symbol === target.name)) addPath([c.file, ...c.path]);
  if (maxDepth >= 1) {
    const importersOf = new Map<string, string[]>();
    for (const f of input.files ?? []) for (const stmt of f.statements ?? []) {
      if (stmt.kind !== "import" || !stmt.specifier) continue;
      const t = probeSpecifier(f.path, stmt.specifier, known);
      if (t) { const l = importersOf.get(t) ?? []; if (!l.includes(f.path)) l.push(f.path); importersOf.set(t, l); }
    }
    const walk = (cur: string, trail: readonly string[], depth: number) => {
      if (depth > maxDepth || paths.length >= maxPaths) return;
      for (const imp of [...(importersOf.get(cur) ?? [])].sort()) {
        if (trail.includes(imp)) continue;
        addPath([...trail, imp]);
        walk(imp, [...trail, imp], depth + 1);
      }
    };
    walk(target.file, [target.file], 1);
  }
  paths.sort((a, b) => cmpStr(a.join("/"), b.join("/")));

  const limits = [
    ...analysis.limits,
    breaking ? `change kind "${change}" is contract-breaking for direct (non-textual) consumers` : "change kind is not known to be contract-breaking; breaking impact is not claimed",
    "consumers are derived only from supplied facts/calls/imports; dynamic import(), reflection and re-export chains beyond supplied statements may be missed",
    `paths capped at ${maxPaths}, consumers capped at ${maxConsumers}, depth capped at ${maxDepth}`,
  ];
  const partial = truncated || analysis.status !== "complete" || possibleAll.length > 0 || paths.length >= maxPaths;
  return {
    status: partial ? "partial" : "complete",
    abstain: false, abstainReasons: [],
    target: { file: target.file, name: target.name },
    direct: inCapped(directAll), contractBreaking: inCapped(breakingAll), possibleConsumers: inCapped(possibleAll),
    candidateTests: inCapped(testsAll), paths,
    limits: dedupeSorted(limits), truncated,
    totals: { consumers: all.length, candidateTests: testsAll.length, paths: paths.length },
  };
}

// ---------------------------------------------------------------------------
// Limited textual control/data flow (never a complete CFG)
// ---------------------------------------------------------------------------

export interface FlowDataEdge {
  readonly from: string;
  readonly to: string;
  readonly via: "assignment" | "return" | "use";
}

export interface FlowSummary {
  readonly file: string;
  readonly symbol: string;
  readonly status: SemanticStatus;
  readonly abstain: boolean;
  readonly branches: number;
  readonly returns: number;
  readonly throws: number;
  readonly earlyExits: number;
  readonly dataFlow: readonly FlowDataEdge[];
  readonly parameterUses: Readonly<Record<string, number>>;
  readonly limits: readonly string[];
  readonly truncated: boolean;
}

export interface FlowInput {
  readonly file: string;
  readonly symbol: string;
  readonly sourceText?: string;
  readonly parameters?: readonly string[];
  readonly maxEdges?: number;
}

const FLOW_LIMITS = [
  "textual syntactic scan only: no complete CFG, aliasing, closure, exception-path or interprocedural analysis",
  "branch/return/throw counts are keyword occurrences in supplied text; dynamic/computed control flow may be missed or overcounted in strings/comments",
] as const;

export function summarizeFlow(input: FlowInput): FlowSummary {
  const maxEdges = clampInt(input.maxEdges, SEMANTIC_MAX_FLOW_EDGES, 0, 1_000_000);
  if (!input.sourceText) {
    return {
      file: input.file, symbol: input.symbol, status: "unknown", abstain: true,
      branches: 0, returns: 0, throws: 0, earlyExits: 0, dataFlow: [], parameterUses: {},
      limits: [...FLOW_LIMITS, "abstain: no source text supplied; no flow claimed"], truncated: false,
    };
  }
  const text = input.sourceText;
  const count = (re: RegExp) => (text.match(re) ?? []).length;
  const branches = count(/\b(if|for|while|switch|catch)\b/g);
  const returns = count(/\breturn\b/g);
  const throws = count(/\bthrow\b/g);
  const earlyExits = count(/\b(break|continue)\b/g) + returns + throws;

  const params = [...(input.parameters ?? [])];
  const parameterUses: Record<string, number> = {};
  for (const p of params) {
    const uses = (text.match(new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g")) ?? []).length;
    // Subtract the declaration occurrence(s) of the parameter name itself.
    parameterUses[p] = Math.max(0, uses - 1);
  }

  const edgesAll: FlowDataEdge[] = [];
  const edgeKeys = new Set<string>();
  const pushEdge = (from: string, to: string, via: FlowDataEdge["via"]) => {
    const k = `${from}\u0000${to}\u0000${via}`;
    if (!edgeKeys.has(k)) { edgeKeys.add(k); edgesAll.push({ from, to, via }); }
  };
  // Assignment edges: `x = <rhs referencing y>` for plain identifiers.
  for (const m of text.matchAll(/\b([A-Za-z_$][\w$]*)\s*=(?![=>])\s*([^;\n]+)/g)) {
    const lhs = m[1] as string; const rhs = m[2] ?? "";
    for (const p of params) if (new RegExp(`\\b${p}\\b`).test(rhs) && p !== lhs) pushEdge(p, lhs, "assignment");
    const locals = rhs.match(/[A-Za-z_$][\w$]*/g) ?? [];
    for (const id of locals) if (id !== lhs && !["return", "throw", "new", "function"].includes(id)) pushEdge(id, lhs, "assignment");
  }
  for (const m of text.matchAll(/\breturn\s+([^;\n]+)/g)) {
    const rhs = m[1] ?? "";
    for (const p of params) if (new RegExp(`\\b${p}\\b`).test(rhs)) pushEdge(p, "return", "return");
    for (const id of rhs.match(/[A-Za-z_$][\w$]*/g) ?? []) if (!["return", "new"].includes(id)) pushEdge(id, "return", "return");
  }
  for (const p of params) if ((parameterUses[p] ?? 0) > 0) pushEdge(p, p, "use");
  edgesAll.sort((a, b) => cmpStr(a.from, b.from) || cmpStr(a.to, b.to) || cmpStr(a.via, b.via));
  const truncated = edgesAll.length > maxEdges;
  const limits: string[] = [...FLOW_LIMITS];
  if (truncated) limits.push(`data-flow edge cap reached (max ${maxEdges}); ${edgesAll.length - maxEdges} omitted`);
  return {
    file: input.file, symbol: input.symbol, status: "partial", abstain: false,
    branches, returns, throws, earlyExits,
    dataFlow: edgesAll.slice(0, maxEdges), parameterUses,
    limits, truncated,
  };
}
