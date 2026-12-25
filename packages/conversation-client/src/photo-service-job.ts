import type { ImageEditDecision, ImageEditReason, ImageEditRequest, ImageEditSetup, ImageEditView } from "@clarkcant/contracts";
import { randomUuid } from "@clarkcant/contracts";

import { GatewayError } from "./api.ts";
import { removalFitsHistory, validRemoval, type PhotoRevision, type RemovalInput } from "./local-photo-removal.ts";
import type { LocalPhoto } from "./local-photo.ts";
import { serviceRequest, serviceRevision, type ServiceRequestContext, type ServiceRevision } from "./photo-service-edit.ts";

/** What the photo editor asks of the node. The node holds the key, sends the picture and keeps the result. */
export interface PhotoServiceClient {
  imageEditSetup(): Promise<ImageEditSetup>;
  allowImageEdits(offer: ImageEditSetup["offer"]): Promise<void>;
  sendImageEdit(request: ImageEditRequest): Promise<ImageEditView>;
  imageEdit(requestId: string): Promise<ImageEditView>;
  imageEdits(scope: { conversationId: string } | { attachmentId: string }): Promise<ImageEditView[]>;
  imageEditResult(requestId: string): Promise<Blob>;
  checkImageEdit(requestId: string): Promise<ImageEditView>;
  decideImageEdit(requestId: string, decision: ImageEditDecision): Promise<ImageEditView>;
}

interface Asked {
  requestId: string;
  /** The version and the area this request is about, whatever is on screen by the time it ends. */
  input: RemovalInput;
}

export type PhotoServiceState =
  | { phase: "idle" }
  /** `offline`: the node is not answering this page. The edit itself is the node's and goes on there. */
  | Asked & { phase: "working"; view?: ImageEditView; offline?: true }
  | Asked & { phase: "ready"; view: ImageEditView; result: ServiceRevision }
  /**
   * `code`: the node refused the request before anything was sent. With `sent`, it refused to say more about one it may
   * already have sent, because this page is signed out or another one dropped the result.
   */
  | Asked & { phase: "refused"; code: string; sent?: true }
  | Asked & { phase: "failed" | "unknown"; view: ImageEditView; reason: ImageEditReason };

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One edit an image service makes, followed for as long as the photo's history lives.
 *
 * Kept with that history rather than with the dialog, so closing the editor neither ends nor repeats it. It holds the
 * request's own input from the moment it was asked, which is why nothing that changes on screen afterwards can redirect
 * the result. The node submits a request id once; this never asks for a second submission by itself.
 */
export class PhotoServiceJob {
  private state: PhotoServiceState = { phase: "idle" };
  private readonly listeners = new Set<() => void>();
  private current: Asked | undefined;

  read = (): PhotoServiceState => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private notify(state: PhotoServiceState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  /** Send one edit of `input.edit`. False when it cannot be asked for now; nothing was sent then. */
  start(client: PhotoServiceClient, edits: readonly PhotoRevision[], input: RemovalInput, context: ServiceRequestContext): boolean {
    const { photo } = context;
    const settled = ["idle", "refused", "failed", "unknown"].includes(this.state.phase);
    if (!settled || input.originalSha256 !== photo.sha256 || !validRemoval(photo.source, input.region) ||
      !removalFitsHistory(edits, input.region)) return false;
    const asked: Asked = { requestId: randomUuid(), input };
    this.current = asked;
    this.notify({ ...asked, phase: "working" });
    void this.submit(client, asked, context);
    return true;
  }

  private async submit(client: PhotoServiceClient, asked: Asked, context: ServiceRequestContext): Promise<void> {
    let request: ImageEditRequest;
    try {
      request = await serviceRequest(asked.requestId, asked.input, context);
    } catch {
      if (this.current === asked) this.notify({ ...asked, phase: "refused", code: "NOT_PREPARED" });
      return;
    }
    let unanswered = false;
    for (let pause = 500; this.current === asked; pause = Math.min(5_000, pause * 1.6)) {
      try {
        const view = await client.sendImageEdit(request);
        if (this.current === asked) return await this.follow(client, context.photo, asked, view);
        // The person stopped waiting while it was on its way: the node has it now, and nobody wants its result.
        await client.decideImageEdit(asked.requestId, "discarded").catch(() => undefined);
        return;
      } catch (cause) {
        if (this.current !== asked) return;
        if (cause instanceof GatewayError && cause.status < 500) {
          // A page that was signed out in between is not told whether the node holds the try that went unanswered.
          this.notify({ ...asked, phase: "refused", code: cause.code, ...(unanswered && cause.status === 401 && { sent: true }) });
          return;
        }
        unanswered = true;
        // The node gave no answer. The same request again is safe: it answers for the id it may already hold.
        this.notify({ ...asked, phase: "working", offline: true });
        await wait(pause);
      }
    }
  }

  /** Take up a request the node already holds: after a reload, or when its result was left waiting. */
  resume(client: PhotoServiceClient, photo: LocalPhoto, input: RemovalInput, view: ImageEditView): void {
    if (this.state.phase !== "idle") return;
    const asked: Asked = { requestId: view.requestId, input };
    this.current = asked;
    this.notify({ ...asked, phase: "working", view });
    void this.follow(client, photo, asked, view);
  }

  private async follow(client: PhotoServiceClient, photo: LocalPhoto, asked: Asked, first: ImageEditView): Promise<void> {
    let view = first;
    let offline = false;
    for (let pause = 300; this.current === asked; pause = Math.min(3_000, pause * 1.4)) {
      if (!offline && (view.state === "failed" || view.state === "unknown")) {
        this.notify({ ...asked, phase: view.state, view, reason: view.reason ?? "no-answer" });
        return;
      }
      try {
        if (!offline && view.state === "ready") {
          const png = await client.imageEditResult(asked.requestId);
          return await this.finish(photo, asked, view, png);
        }
        this.notify({ ...asked, phase: "working", view, ...(offline && { offline }) });
        await wait(pause);
        if (this.current !== asked) return;
        view = await client.imageEdit(asked.requestId);
        offline = false;
      } catch (cause) {
        if (this.current !== asked) return;
        if (cause instanceof GatewayError && cause.status < 500) {
          this.notify({ ...asked, phase: "refused", code: cause.code, sent: true });
          return;
        }
        offline = true;
        this.notify({ ...asked, phase: "working", view, offline });
        await wait(pause);
      }
    }
  }

  private async finish(photo: LocalPhoto, asked: Asked, view: ImageEditView, png: Blob): Promise<void> {
    try {
      const result = await serviceRevision(photo, asked.input, asked.requestId, png, AbortSignal.timeout(60_000), view.part);
      if (this.current === asked) this.notify({ ...asked, phase: "ready", view, result });
    } catch {
      if (this.current === asked) this.notify({ ...asked, phase: "failed", view, reason: "unreadable-result" });
    }
  }

  /** Ask the service what became of an edit whose outcome is unknown. Never sends it again. */
  async check(client: PhotoServiceClient, photo: LocalPhoto): Promise<void> {
    const { state, current } = this;
    if (state.phase !== "unknown" || !current) return;
    this.notify({ ...current, phase: "working", view: state.view });
    try {
      await this.follow(client, photo, current, await client.checkImageEdit(current.requestId));
    } catch {
      if (this.current === current) this.notify(state);
    }
  }

  /**
   * The person's decision. It ends the waiting here at once; the node records it, and frees a result nobody wants.
   * `gone` is called when they wanted it and the node no longer has it.
   */
  settle(client: PhotoServiceClient, decision: "adopted" | "discarded", gone?: () => void): void {
    const { state } = this;
    this.current = undefined;
    this.notify({ phase: "idle" });
    if (state.phase === "idle" || state.phase === "refused" || (state.phase === "working" && !state.view)) return;
    // A decision the node did not hear leaves the edit offered again next time, which loses nothing.
    if (decision === "adopted") keepServiceResult(client, state.requestId, gone);
    else void client.decideImageEdit(state.requestId, decision).catch(() => undefined);
  }
}

/**
 * Tell the node that a result is in use, so a reload leads back to it. `gone` hears that it was dropped meanwhile, on
 * another screen that has the same photo open: this page still shows it, and is then the only place that has it.
 */
export function keepServiceResult(client: PhotoServiceClient, requestId: string, gone?: () => void): void {
  client.decideImageEdit(requestId, "adopted").catch((cause: unknown) => {
    if (cause instanceof GatewayError && cause.code === "IMAGE_EDIT_NO_RESULT") gone?.();
  });
}
