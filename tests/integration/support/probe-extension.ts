/**
 * Scripted provider and observation probe for the host harness self-test.
 *
 * Loaded by the real host with `-e`. It registers a credential-free in-process provider whose
 * responses are the texts in the plan, and writes one JSON line per observed event, so the
 * harness self-test can prove that the host really started, really served a scripted request and
 * really wrote its observations into the scratch root it was given.
 *
 * Environment:
 * - `PI_HOST_HARNESS_PLAN`: absolute path of the plan JSON (`HarnessProbePlan`).
 * - `PI_HOST_HARNESS_OUT`: absolute path of the JSONL observation file.
 */

import { appendFileSync, readFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";

export const PROBE_PROVIDER = "harness-probe";
export const PROBE_MODEL = "harness-probe-1";
export const PROBE_API = "harness-probe-api";

export const PLAN_ENV = "PI_HOST_HARNESS_PLAN";
export const OUT_ENV = "PI_HOST_HARNESS_OUT";

export interface HarnessProbePlan {
  readonly responses: readonly string[];
}

export interface HarnessProbeRecord {
  readonly event: "session_start" | "before_agent_start" | "model_request" | "session_shutdown";
  readonly at: number;
  readonly activeTools?: readonly string[];
  readonly requestIndex?: number;
  readonly text?: string;
}

function mustEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

function readPlan(): HarnessProbePlan {
  const plan = JSON.parse(readFileSync(mustEnv(PLAN_ENV), "utf8")) as HarnessProbePlan;
  if (!Array.isArray(plan.responses)) {
    throw new Error("the harness probe plan has no responses");
  }
  return plan;
}

export default function harnessProbeExtension(pi: ExtensionAPI): void {
  const plan = readPlan();
  const target = mustEnv(OUT_ENV);
  const record = (line: HarnessProbeRecord): void => {
    appendFileSync(target, `${JSON.stringify(line)}\n`);
  };

  let requestIndex = 0;
  const answer = (text: string) => (): ReturnType<typeof fauxAssistantMessage> => {
    requestIndex += 1;
    record({ event: "model_request", at: Date.now(), requestIndex, text });
    return fauxAssistantMessage(text, { stopReason: "stop" });
  };

  const faux = fauxProvider({ api: PROBE_API, provider: PROBE_PROVIDER });
  pi.registerProvider(faux.provider);
  faux.setResponses([
    ...plan.responses.map((text) => answer(text)),
    answer("harness probe complete"),
  ]);

  pi.on("session_start", () => {
    record({ event: "session_start", at: Date.now(), activeTools: pi.getActiveTools() });
    return undefined;
  });

  pi.on("before_agent_start", () => {
    record({ event: "before_agent_start", at: Date.now() });
    return undefined;
  });

  pi.on("session_shutdown", () => {
    record({ event: "session_shutdown", at: Date.now() });
    return undefined;
  });
}
