/**
 * SPIKE-03 driver: run one fixture through the real Pi host and through plain
 * `/bin/bash -c`, and return both sides in a comparable shape.
 *
 * The host run starts the installed `pi` binary with an isolated agent
 * directory, no session, no MCP, no network and the probe extension from this
 * directory, whose faux provider issues the tool call. It never reads auth,
 * never loads a real model and never touches the caller's Pi configuration.
 *
 * All scratch state lives in a fresh `mkdtemp` root under the OS temp directory;
 * the caller removes it with {@link disposeCaseRun}.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import type { FixtureCase } from "./fixtures.ts";
import { baselineScript, scriptFor } from "./fixtures.ts";
import type { ProbeCall, TextSummary } from "./probe-extension.ts";
import { PROBE_MODEL, PROBE_PROVIDER } from "./probe-extension.ts";

/** The probe extension the host loads. */
export const PROBE_EXTENSION = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));

/** How long a single host run may take before the driver kills it. */
const HOST_TIMEOUT_MS = 120_000;

export interface ContentBlock {
	type: string;
	text?: TextSummary;
	keys?: string[];
}

export interface ContentDescription {
	present: boolean;
	blockCount?: number;
	blocks?: ContentBlock[];
}

export interface DetailsDescription {
	present: boolean;
	type?: string;
	keys?: string[];
	fullOutputPath?: string;
	fullOutputError?: string;
	truncation?: Record<string, unknown>;
}

export interface StructuredDescription {
	present: boolean;
	type?: string;
	keys?: string[];
	exit_code?: unknown;
	truncated?: unknown;
	wall_time_seconds?: unknown;
	full_output_path?: string;
	full_output_error?: string;
	output?: TextSummary | { present?: boolean; type?: string };
}

export interface ToolInventoryEntry {
	name: string;
	sourceInfo: { path?: string; source?: string };
}

/** One JSONL line the probe extension wrote. */
export interface ProbeRecord {
	event: "session_start" | "tool_execution_start" | "tool_execution_update" | "tool_execution_end" | "tool_result" | "abort_requested" | "session_shutdown";
	at: number;
	caseId?: string;
	toolCallId?: string;
	toolName?: string;
	parentToolCallId?: string;
	args?: Record<string, unknown>;
	input?: Record<string, unknown>;
	isError?: boolean;
	resultIsError?: boolean;
	resultKeys?: string[];
	durationMs?: number;
	content?: ContentDescription;
	details?: DetailsDescription;
	structuredContent?: StructuredDescription;
	partialResult?: { content?: ContentDescription };
	cwd?: string;
	model?: string;
	provider?: string;
	tools?: ToolInventoryEntry[];
}

/** The records of one tool call, in event order. */
export interface CallObservation {
	caseId: string;
	toolCallId: string;
	toolName: string;
	start?: ProbeRecord;
	updates: ProbeRecord[];
	result?: ProbeRecord;
	end?: ProbeRecord;
}

export interface ProcessOutcome {
	exitCode: number | null;
	signal: string | null;
	timedOut: boolean;
	stdout: Buffer;
	stderr: Buffer;
}

export interface TreeFile {
	path: string;
	bytes: number;
	sha256: string;
	/** Content of small text files, so a test can compare side effects directly. */
	text?: string;
}

export interface CaseRun {
	fixture: FixtureCase;
	root: string;
	piWorkDir: string;
	nativeWorkDir: string;
	host: ProcessOutcome;
	native: ProcessOutcome;
	records: ProbeRecord[];
	calls: CallObservation[];
	piTree: TreeFile[];
	nativeTree: TreeFile[];
}

/** Absolute path of the installed `pi` binary, or undefined when it is not on PATH. */
export function findPiBinary(): string | undefined {
	const bin = process.env["PI_SPIKE_PI_BIN"] ?? "pi";
	return bin.length > 0 ? bin : undefined;
}

/** `pi --version` output, or undefined when the binary cannot run. */
export async function piVersion(binary: string): Promise<string | undefined> {
	try {
		const outcome = await runProcess(binary, ["--version"], { cwd: tmpdir(), env: process.env, timeoutMs: 30_000 });
		if (outcome.exitCode !== 0 || outcome.timedOut) return undefined;
		const text = outcome.stdout.toString("utf8").trim();
		return text.length > 0 ? text : undefined;
	} catch {
		// A missing or non-executable binary is the documented skip condition, not a failure.
		return undefined;
	}
}

interface RunOptions {
	cwd: string;
	env: NodeJS.ProcessEnv;
	timeoutMs: number;
	/** Kill the whole process group on timeout, so background children cannot hold the pipes. */
	killTree?: boolean;
}

function runProcess(command: string, args: string[], options: RunOptions): Promise<ProcessOutcome> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			cwd: options.cwd,
			env: options.env,
			stdio: ["ignore", "pipe", "pipe"],
			detached: options.killTree === true,
		});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let timedOut = false;
		let settled = false;
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		const timer = setTimeout(() => {
			timedOut = true;
			if (options.killTree === true && child.pid !== undefined) {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch {
					child.kill("SIGKILL");
				}
			} else {
				child.kill("SIGKILL");
			}
		}, options.timeoutMs);
		const settle = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve({
				exitCode,
				signal,
				timedOut,
				stdout: Buffer.concat(stdout),
				stderr: Buffer.concat(stderr),
			});
		};
		child.once("error", (error: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(error);
		});
		child.once("close", (code, signal) => settle(code, signal));
	});
}

function sha256(buffer: Buffer): string {
	return createHash("sha256").update(buffer).digest("hex");
}

async function snapshotTree(dir: string): Promise<TreeFile[]> {
	const files: TreeFile[] = [];
	const walk = async (current: string): Promise<void> => {
		const entries = await readdir(current, { withFileTypes: true });
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			const path = join(current, entry.name);
			if (entry.isDirectory()) {
				await walk(path);
				continue;
			}
			if (!entry.isFile()) continue;
			const info = await stat(path);
			const data = await readFile(path);
			files.push({
				path: relative(dir, path).split("\\").join("/"),
				bytes: info.size,
				sha256: sha256(data),
				text: info.size <= 65_536 ? data.toString("utf8") : undefined,
			});
		}
	};
	await walk(dir);
	return files;
}

/** Probe plan for a fixture: the same scripts, tagged with the fixture id and a unique call id. */
function planFor(fixture: FixtureCase): {
	steps: { calls: ProbeCall[]; abort?: boolean }[];
	finalText: string;
} {
	const multiple = fixture.calls.length > 1;
	const calls: ProbeCall[] = fixture.calls.map((call, index) => {
		const callId = multiple ? `${fixture.caseId}-${index}` : fixture.caseId;
		if (call.tool === "codemode") return { tool: "codemode", caseId: fixture.caseId, callId, code: call.code };
		return {
			tool: "bash",
			caseId: fixture.caseId,
			callId,
			command: scriptFor(fixture.caseId, call.script),
			...(fixture.timeoutSeconds === undefined ? {} : { timeout: fixture.timeoutSeconds }),
		};
	});
	return {
		steps: [{ calls, ...(fixture.abort === true ? { abort: true } : {}) }],
		finalText: "spike complete",
	};
}

/** Group the probe records into one observation per tool call, in start order. */
function groupCalls(records: readonly ProbeRecord[]): CallObservation[] {
	const byId = new Map<string, CallObservation>();
	const order: string[] = [];
	for (const record of records) {
		const id = record.toolCallId;
		if (id === undefined) continue;
		if (record.event === "tool_execution_start") {
			byId.set(id, {
				caseId: record.caseId ?? "",
				toolCallId: id,
				toolName: record.toolName ?? "",
				start: record,
				updates: [],
			});
			order.push(id);
			continue;
		}
		const existing = byId.get(id);
		if (existing === undefined) continue;
		if (record.event === "tool_execution_update") existing.updates.push(record);
		else if (record.event === "tool_result") existing.result = record;
		else if (record.event === "tool_execution_end") existing.end = record;
	}
	return order.map((id) => byId.get(id) as CallObservation);
}

/** Run one fixture through the host and, in a second directory, through `/bin/bash -c`. */
export async function runCase(binary: string, fixture: FixtureCase): Promise<CaseRun> {
	const root = await mkdtemp(join(tmpdir(), `pi-spike-shell-${fixture.caseId}-`));
	const piWorkDir = join(root, "pi");
	const nativeWorkDir = join(root, "native");
	const agentDir = join(root, "agent");
	for (const dir of [piWorkDir, nativeWorkDir, agentDir]) await mkdir(dir, { recursive: true });

	const planPath = join(root, "plan.json");
	const outPath = join(root, "observations.jsonl");
	await writeFile(planPath, JSON.stringify(planFor(fixture)), "utf8");
	await writeFile(outPath, "", "utf8");

	const env: NodeJS.ProcessEnv = {
		...process.env,
		PI_SPIKE_PLAN: planPath,
		PI_SPIKE_OUT: outPath,
		PI_OFFLINE: "1",
	};
	if (fixture.unwritableTmp === true) {
		const readOnly = join(root, "tmp-readonly");
		await mkdir(readOnly, { recursive: true });
		await chmod(readOnly, 0o500);
		env["TMPDIR"] = readOnly;
	}

	const host = await runProcess(
		binary,
		[
			"-e",
			PROBE_EXTENSION,
			"--agent-dir",
			agentDir,
			"--no-session",
			"--no-mcp",
			"--no-skills",
			"--no-prompt-templates",
			"--no-context-files",
			"--no-themes",
			"--offline",
			"-na",
			"--provider",
			PROBE_PROVIDER,
			"--model",
			PROBE_MODEL,
			"--tools",
			"+codemode",
			"-p",
			"spike probe",
			"--mode",
			"text",
		],
		{ cwd: piWorkDir, env, timeoutMs: HOST_TIMEOUT_MS },
	);

	const raw = await readFile(outPath, "utf8");
	const records = raw
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as ProbeRecord);

	const nativeScript = baselineScript(fixture);
	const nativeTimeoutMs = fixture.baselineTimeoutMs ?? 30_000;
	const native =
		nativeScript.length === 0
			? { exitCode: 0, signal: null, timedOut: false, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
			: await runProcess("/bin/bash", ["-c", nativeScript], {
					cwd: nativeWorkDir,
					env: { ...process.env },
					timeoutMs: nativeTimeoutMs,
					killTree: true,
				});

	return {
		fixture,
		root,
		piWorkDir,
		nativeWorkDir,
		host,
		native,
		records,
		calls: groupCalls(records),
		piTree: await snapshotTree(piWorkDir),
		nativeTree: await snapshotTree(nativeWorkDir),
	};
}

/** Remove the scratch root of a finished case run, and the spill files its fixtures made in the OS temp directory. */
export async function disposeCaseRun(run: CaseRun): Promise<void> {
	for (const path of spillPathsOf(run.records)) await rm(path, { force: true });
	await rm(run.root, { recursive: true, force: true });
}

/** Host spill files this run created: only paths inside the OS temp directory that the host named. */
function spillPathsOf(records: readonly ProbeRecord[]): string[] {
	const prefix = `${tmpdir()}/`;
	const paths = new Set<string>();
	for (const record of records) {
		for (const candidate of [record.details?.fullOutputPath, record.structuredContent?.full_output_path]) {
			if (candidate !== undefined && candidate.startsWith(prefix) && /\/pi-bash-[0-9a-f]+\.log$/.test(candidate)) {
				paths.add(candidate);
			}
		}
	}
	return [...paths];
}

/** The observation of the call that produced a fixture's output (the nested bash call for codemode). */
export function primaryCall(run: CaseRun): CallObservation | undefined {
	const bash = run.calls.filter((call) => call.toolName === "bash");
	const nested = bash.find((call) => call.start?.parentToolCallId !== undefined);
	return nested ?? bash[0] ?? run.calls[0];
}

/** The structured `output` field, when it is text (it is absent for tools without one). */
export function structuredOutputOf(structured: StructuredDescription | undefined): TextSummary | undefined {
	const output = structured?.output;
	return output !== undefined && "sha256" in output ? output : undefined;
}

/** The single text block of a content description. */
export function textOf(description: ContentDescription | undefined): TextSummary | undefined {
	return description?.blocks?.find((block) => block.type === "text")?.text;
}

/** Joined text of every text block in a content description. */
export function allText(description: ContentDescription | undefined): string {
	return (description?.blocks ?? []).map((block) => block.text?.head ?? "").join("\n");
}

/** Combined native stdout and stderr, as one byte sequence. */
export function nativeCombined(outcome: ProcessOutcome): Buffer {
	return Buffer.concat([outcome.stdout, outcome.stderr]);
}

/** The script text the fixture hands to the tool, for the S5 "unchanged script" assertion. */
export function expectedCommands(fixture: FixtureCase): string[] {
	return fixture.calls
		.filter((call): call is { tool: "bash"; script: string } => call.tool === "bash")
		.map((call) => scriptFor(fixture.caseId, call.script));
}
