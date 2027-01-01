import type { LocalPhoto } from "./local-photo.ts";
import {
  filledFrom, removalFitsHistory, validRemoval, type PhotoRevision, type RemovalInput, type RemovalOutput, type RemovalRequest,
} from "./local-photo-removal.ts";
import { randomUuid } from "@clarkcant/contracts";

type RemovalState =
  | { phase: "idle" | "unknown" | "unchanged" }
  | { phase: "working"; input: RemovalInput }
  | { phase: "ready"; result: PhotoRevision & { fill: NonNullable<PhotoRevision["fill"]> } };

/** Owned by the attachment history. Closing the editor detaches its view, never starts or repeats a job. */
export class LocalPhotoJob {
  private state: RemovalState = { phase: "idle" };
  private readonly listeners = new Set<() => void>();
  private stop?: () => void;

  read = (): RemovalState => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private notify(state: RemovalState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  discard(): void {
    this.stop?.();
    this.notify({ phase: "idle" });
  }

  start(photo: LocalPhoto, edits: readonly PhotoRevision[], input: RemovalInput): boolean {
    const { edit, region, originalSha256 } = input;
    if (this.state.phase !== "idle" || originalSha256 !== photo.sha256 ||
      edits[input.revision] !== edit || !validRemoval(photo.source, region) || !removalFitsHistory(edits, region)) return false;
    const id = randomUuid();
    const request: RemovalRequest = { id, source: photo.source, adjustment: edit, region };
    const work = { phase: "working", input } as const;
    this.notify(work);
    let worker: Worker | undefined;
    const finish = (next: RemovalState) => {
      if (this.state !== work) return;
      this.stop?.();
      this.notify(next);
    };
    const unknown = () => finish({ phase: "unknown" });
    const deadline = performance.now() + 30_000;
    const timer = setTimeout(unknown, 30_000);
    this.stop = () => {
      clearTimeout(timer);
      worker?.terminate();
      delete this.stop;
    };
    try {
      worker = new Worker(new URL("./local-photo-removal-worker.ts", import.meta.url), { type: "module" });
      worker.onerror = worker.onmessageerror = unknown;
      worker.onmessage = ({ data }: MessageEvent<RemovalOutput | null>) => {
        if (!data || data.id !== id || performance.now() >= deadline ||
            !(data.patch instanceof Uint8ClampedArray) || data.patch.length !== region.width * region.height * 4 ||
            ![data.inputSha256, data.outputSha256].every((digest) => /^[0-9a-f]{64}$/u.test(digest))) return unknown();
        const { inputSha256, outputSha256, patch } = data;
        if (inputSha256 === outputSha256) return finish({ phase: "unchanged" });
        finish({
          phase: "ready",
          result: { ...filledFrom(edit), id, fill: {
            ...input, provider: "local-edge-fill@1", inputSha256, outputSha256, patch,
          } },
        });
      };
      worker.postMessage(request);
    } catch {
      unknown();
    }
    return true;
  }
}
