import type { RecallInput, RecallResult } from "../../../contracts/tools.ts";
import type { CaptureOutcome, CaptureRequest, RecallService } from "../../../lib/context/recall/service.ts";

/** A recall service double that records what the host adapter asked it to do. */
export interface RecordingRecallService extends RecallService {
  captures: CaptureRequest[];
  recalls: RecallInput[];
  captureOutcome: CaptureOutcome | undefined;
  /** Makes `capture` throw, to prove the adapter never throws into the host. */
  captureThrows: boolean;
  recallResults: RecallResult[];
}

export function createRecordingRecallService(options: { captureOutcome?: CaptureOutcome } = {}): RecordingRecallService {
  const fake: RecordingRecallService = {
    captures: [],
    recalls: [],
    recallResults: [],
    captureOutcome: options.captureOutcome,
    captureThrows: false,
    capture(request: CaptureRequest): CaptureOutcome {
      fake.captures.push(request);
      if (fake.captureThrows) {
        throw new Error("capture exploded");
      }
      const outcome = fake.captureOutcome;
      if (outcome !== undefined) {
        return outcome;
      }
      return {
        status: "captured",
        id: `Rabc123-${String(fake.captures.length).padStart(3, "0")}`,
        record: {
          id: `Rabc123-${String(fake.captures.length).padStart(3, "0")}`,
          scope: { workspaceId: "ws", sessionId: "session" },
          branchId: "branch",
          callId: request.callId,
          toolName: request.toolName,
          operationHash: "0".repeat(64),
          execution: { executed: true, status: "success", exitCode: 0 },
          captureLevel: request.captureLevel,
          completeness: request.completeness,
          contentHash: "0".repeat(64),
          receivedAt: "2026-12-07T10:00:00.000Z",
        },
      };
    },
    recall(request: RecallInput): RecallResult {
      fake.recalls.push(request);
      const queued = fake.recallResults.shift();
      return queued ?? { status: "not-found", id: request.id, message: "no stored result", note: "note" };
    },
  };
  return fake;
}

export interface RegisteredHandler<Event = unknown, Result = unknown> {
  event: Event;
  handler: (...args: never[]) => Result | Promise<Result>;
}

export interface FakeHost {
  /** Handlers by event name, in registration order. */
  readonly handlers: Map<string, Array<(event: never, ctx: never) => unknown>>;
  readonly tools: Array<Record<string, unknown>>;
  readonly commands: string[];
  /** Command handlers by name, so a test can invoke the registered command. */
  readonly commandHandlers: Map<string, (args: string, ctx: never) => Promise<void>>;
  readonly pi: {
    on(event: string, handler: (event: never, ctx: never) => unknown): () => void;
    registerTool(tool: Record<string, unknown>): void;
    registerCommand(name: string, options: Record<string, unknown>): void;
  };
}

export function createFakeHost(): FakeHost {
  const handlers = new Map<string, Array<(event: never, ctx: never) => unknown>>();
  const tools: Array<Record<string, unknown>> = [];
  const commands: string[] = [];
  const commandHandlers = new Map<string, (args: string, ctx: never) => Promise<void>>();
  const fake: FakeHost = {
    handlers,
    tools,
    commands,
    commandHandlers,
    pi: {
      on(event: string, handler: (event: never, ctx: never) => unknown): () => void {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
        return () => {
          handlers.set(
            event,
            (handlers.get(event) ?? []).filter((candidate) => candidate !== handler),
          );
        };
      },
      registerTool(tool: Record<string, unknown>): void {
        tools.push(tool);
      },
      registerCommand(name: string, options: Record<string, unknown>): void {
        commands.push(name);
        commandHandlers.set(name, options["handler"] as (args: string, ctx: never) => Promise<void>);
      },
    },
  };
  return fake;
}

/** Calls every handler registered for `event`, as the host chains them. */
export async function emit(
  fake: FakeHost,
  event: string,
  payload: unknown,
  ctx: unknown = {},
): Promise<unknown> {
  let last: unknown;
  for (const handler of fake.handlers.get(event) ?? []) {
    last = await handler(payload as never, ctx as never);
  }
  return last;
}
