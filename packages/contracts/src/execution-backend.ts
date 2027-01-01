/**
 * The seam between a run and what executes it (#402).
 *
 * One backend owns a run's execution lifecycle: it is recorded before anything executes, survives a restart, and no
 * other backend or recovery path may resume that run. A backend executes inside the host's authority; it holds none.
 */
export type ExecutionBackendId = "pi-coding-agent" | "pi-durable";

/** What a backend is asked to own. `goal` is the request, never a credential. */
export interface ExecutionRequest {
  runId: string;
  goal: string;
  instructions?: string;
  /** What the run may spend in tokens, input and output together. Kept from the first admission. */
  maxTokens?: number;
}

export interface ExecutionSubmission {
  /** The caller's own id. Sending it again after a restart finds the same submission rather than adding another. */
  requestId: string;
  text: string;
  /** `steer` joins the work in progress; `follow-up` waits for its answer. */
  mode: "steer" | "follow-up";
}

export type ExecutionResult =
  | { status: "done"; text: string }
  | { status: "stopped" }
  /** No answer. `reason` is the backend's code for why; it is not a sentence for a person. */
  | { status: "failed"; reason: string };

/** Committed state only: what a client that attaches late or again is shown. */
export interface ExecutionSnapshot {
  busy: boolean;
  /** The answer so far, as far as it has been committed. */
  text: string;
  queued: number;
}

/** Totals over every attempt the backend recorded, failed and aborted ones included. */
export interface ExecutionUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface AgentExecutionBackend {
  readonly id: ExecutionBackendId;
  /** Whether this backend is the recorded owner of the run. Every other recovery path leaves such a run alone. */
  owns(runId: string): boolean;
  /** Whether the time the run was given is up, so that resuming it could only end it. */
  expired(runId: string): boolean;
  /** Let go of one run's storage. It is opened again if the run is asked about later. */
  release(runId: string): Promise<void>;
  /** The backend's own id for where this run's transcript lives, so the host can map its run to it. */
  reference(runId: string): Promise<string>;
  /** Record ownership, then start. Repeating the same request is harmless; a different one is refused. */
  admit(request: ExecutionRequest): Promise<void>;
  submit(runId: string, submission: ExecutionSubmission): Promise<void>;
  /** Stop the run and everything it owns. The decision is recorded first, so a restart cannot undo it. */
  stop(runId: string): Promise<void>;
  /** Wait for the answer to the goal, or to one later submission. */
  result(runId: string, requestId?: string): Promise<ExecutionResult>;
  watch(runId: string, listener: (snapshot: ExecutionSnapshot) => void): Promise<() => Promise<void>>;
  /** Continue the unfinished runs this backend owns and the host still allows. Answers which. */
  resumeOwnedWork(): Promise<readonly string[]>;
  usage(runId: string): Promise<ExecutionUsage>;
  /** Let go of storage. Unfinished work stays unfinished and can be resumed. */
  close(): Promise<void>;
}
