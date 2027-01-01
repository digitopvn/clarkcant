import {
  ARTIFACT_LIMITS,
  ATTACHMENT_LIMITS,
  type AudioMimeType,
  type MediaPolicy,
  type MediaRefusal,
  MEDIA_CONTENT_LIMITS,
  SNAPSHOT_TEXT_LIMIT,
  type Instant,
  EMPTY_MEDIA_POLICY,
  clipWithMarker,
  parseMediaPolicy,
  hostFileRef,
  markHiddenCharacters,
  mediaRefusal,
  normalizeAudioType,
  parseHostFileRef,
  redactSecrets,
  stripBidiControls,
} from "@clarkcant/contracts";
import { type WidgetDeps, placeInstance } from "@clarkcant/core";
import { AUDIO, DOCUMENT, VIDEO } from "@clarkcant/data-canvas";
import {
  blobStillReferenced,
  insertBrokerArtifact,
  putArtifactGrant,
} from "@clarkcant/storage";
import { definitionDigest, validateProps } from "@clarkcant/widget-host";

import { storedBytesForPrincipal } from "./artifact-broker.ts";
import { removeBlob, writeBlob } from "./blobs.ts";
import { checkKeys, heldSource, oneSource, readDocumentProps, refuse } from "./held-sources.ts";
import { type FetchedAudio, checkAudioBytes, fetchAudio } from "./media-fetch.ts";
import type { ViewDescriptor, ViewRequest } from "./model-turn.ts";
import { sniffVideo } from "./video-content.ts";
import { keptText, mediaViewBinding } from "./view-catalog.ts";

/**
 * The audio player, the video player and the document preview, as a model places them.
 *
 * Each takes a source the node can vouch for and nothing the page would have to fetch: a model names an ArtifactRef or
 * an attachment from this conversation, or for audio an https URL the node's media policy allows. The node reads the
 * bytes, holds them to the media content policy, and stores what the renderer needs — a host reference, the type, the
 * duration, or a document's text already split into pages. Anything the node fills in is refused when a model supplies
 * it, so a placed widget never claims a type or a length nobody checked.
 */

export interface MediaViewDeps {
  dataDir: string;
  /** Read on every placement, so a changed setting applies to the next one. */
  policy: () => MediaPolicy;
  /** The fetch, replaced in tests; defaults to `fetchAudio` under the policy. */
  fetchAudio?: (url: string, policy: MediaPolicy, signal: AbortSignal | undefined) => Promise<FetchedAudio | MediaRefusal>;
}

/**
 * The node's media policy from `CC_MEDIA_ORIGINS`, a comma-separated list of https origins.
 *
 * Unset is the default and allows nothing. A setting that cannot be read allows nothing either, and says why once at
 * startup: an operator who mistyped an origin should learn it from the node rather than from every refused placement.
 */
export function mediaPolicyFromEnv(env: NodeJS.ProcessEnv, report: (line: string) => void): MediaPolicy {
  const parsed = parseMediaPolicy(env.CC_MEDIA_ORIGINS);
  if (!parsed.ok) {
    report(`media policy: CC_MEDIA_ORIGINS was not used, so no origin is allowed: ${parsed.problems.join("; ")}\n`);
    return EMPTY_MEDIA_POLICY;
  }
  if (parsed.policy.origins.length > 0) report(`media policy: audio may be fetched from ${parsed.policy.origins.join(", ")}\n`);
  return parsed.policy;
}

/** Bounds the media props schemas set, checked before work that would only be refused afterwards. */
const MAX_AUDIO_TITLE = 200;
const AUDIO_INPUT_KEYS = new Set(["title", "artifactId", "attachmentId", "url", "transcript"]);

function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return `${String(minutes)}:${String(whole % 60).padStart(2, "0")}`;
}

function surface(definition: typeof AUDIO, snapshot: ReturnType<typeof placeInstance>["snapshot"]) {
  return { type: "surface" as const, definitionRef: { id: definition.id, version: definition.version }, snapshot };
}

export function audioView(deps: WidgetDeps, media: MediaViewDeps): ViewDescriptor {
  return {
    id: AUDIO.id,
    label: AUDIO.semanticDescription,
    notes:
      `props.title names the audio. Name exactly one source: props.artifactId or props.attachmentId (a file in this conversation), ` +
      `or props.url, an https URL on an origin this node's media policy allows (none unless the operator named some). ` +
      `An optional props.transcript (at most ${String(MEDIA_CONTENT_LIMITS.maxTranscriptChars)} characters) is shown beside the player. ` +
      `The node fetches and checks the file: mp3, ogg, wav or webm, at most ${String(MEDIA_CONTENT_LIMITS.maxAudioBytes)} bytes and ` +
      `${String(MEDIA_CONTENT_LIMITS.maxAudioSeconds)} seconds. It never plays by itself.`,
    shownText: `Shown: ${AUDIO.id}. The person presses play; the host keeps where they paused.`,
    build: async (request) => {
      const props = request.props;
      checkKeys(AUDIO.id, props, AUDIO_INPUT_KEYS);
      const title = typeof props.title === "string" ? props.title.trim() : "";
      if (title === "") refuse(AUDIO.id, "props.title names the audio and is required");
      const transcript = props.transcript;
      if (transcript !== undefined && typeof transcript !== "string") refuse(AUDIO.id, "props.transcript must be text");
      // Props the fetch cannot change are checked before anything is fetched.
      if (Array.from(title).length > MAX_AUDIO_TITLE) refuse(AUDIO.id, `props.title is longer than ${String(MAX_AUDIO_TITLE)} characters`);
      if (typeof transcript === "string" && transcript.length > MEDIA_CONTENT_LIMITS.maxTranscriptChars) {
        refuse(AUDIO.id, `props.transcript is longer than ${String(MEDIA_CONTENT_LIMITS.maxTranscriptChars)} characters`);
      }
      const source = oneSource(AUDIO.id, props, ["artifactId", "attachmentId", "url"]);

      let audio: FetchedAudio;
      let audioRef: string;
      let fetched: { artifactId: string; blobPath: string; digest: string } | undefined;
      if (source.key === "url") {
        const result = await (media.fetchAudio ?? ((url, policy, signal) => fetchAudio(url, { policy }, signal)))(source.value, media.policy(), request.signal);
        if (!result.ok) refuse(AUDIO.id, result);
        audio = result;
        if (request.signal?.aborted === true) refuse(AUDIO.id, "the turn was stopped before the audio was placed");
        const used = storedBytesForPrincipal(deps.db, request.principal.principalId);
        if (used + audio.bytes.byteLength > ATTACHMENT_LIMITS.principalQuotaBytes) {
          refuse(AUDIO.id, "the person's storage on this node is full, so the audio was not stored");
        }
        const extension = audio.mimeType === "audio/mpeg" ? "mp3" : audio.mimeType.slice("audio/".length);
        const written = writeBlob({ dataDir: media.dataDir, bytes: audio.bytes, extension });
        fetched = { artifactId: deps.newId("art"), blobPath: written.blobPath, digest: written.digest };
        audioRef = hostFileRef("artifact", fetched.artifactId);
      } else {
        const held = heldSource(deps.db, media.dataDir, { principalId: request.principal.principalId, conversationId: request.conversationId }, source);
        if (!("bytes" in held)) refuse(AUDIO.id, held);
        const declared = normalizeAudioType(held.mimeType);
        if (declared === undefined) {
          refuse(AUDIO.id, mediaRefusal("type-not-allowed", `that file is ${held.mimeType}, not an audio type this node plays (mp3, ogg, wav or webm)`));
        }
        const checked = checkAudioBytes(held.bytes, declared, "node");
        if (!checked.ok) refuse(AUDIO.id, checked);
        audio = checked;
        audioRef = held.ref;
      }

      const stored: Record<string, unknown> = {
        title,
        audioRef,
        mimeType: audio.mimeType,
        // Tenths of a second: enough to say how long it plays, without a float's noise.
        durationSeconds: Math.round(audio.durationSeconds * 10) / 10,
        sizeBytes: audio.bytes.byteLength,
        ...(source.key === "url" ? { sourceOrigin: audio.origin } : {}),
        ...(typeof transcript === "string" && transcript.trim() !== "" ? { transcript } : {}),
      };
      const discardFetched = (): void => {
        if (fetched !== undefined && !blobStillReferenced(deps.db, fetched.blobPath)) removeBlob({ dataDir: media.dataDir, blobPath: fetched.blobPath });
      };
      const schema = validateProps(AUDIO, stored);
      if (!schema.ok) {
        discardFetched();
        refuse(AUDIO.id, `its props do not fit its schema: ${schema.problems.join(", ")}`);
      }
      const fallback = clipWithMarker(
        // A transcript keeps any hidden character it has; the text a reader gets writes each as a visible marker.
        `Audio: ${title} (${formatDuration(audio.durationSeconds)})${typeof transcript === "string" && transcript.trim() !== "" ? `. Transcript: ${markHiddenCharacters(transcript).text}` : ""}`,
        SNAPSHOT_TEXT_LIMIT,
      );
      const packageDigest = definitionDigest(AUDIO);
      try {
        const { snapshot } = placeInstance(deps, {
          definition: AUDIO,
          packageDigest,
          ownerPrincipalId: request.principal.principalId,
          props: stored,
          messageId: request.messageId,
          textAlternative: keptText(AUDIO.id, request.caption, fallback),
          presentationRef: `catalog:${AUDIO.id}`,
          bind: (instanceId) => {
            if (fetched !== undefined) storeFetched(deps, request, fetched, audio, title, instanceId);
            return [mediaViewBinding(deps, AUDIO, packageDigest, instanceId)];
          },
        });
        return surface(AUDIO, snapshot);
      } catch (error) {
        discardFetched();
        throw error;
      }
    },
  };
}

/** A fetched file, kept as a sealed external artifact of the conversation, in the same transaction as its player. */
function storeFetched(
  deps: WidgetDeps,
  request: ViewRequest,
  fetched: { artifactId: string; blobPath: string; digest: string },
  audio: FetchedAudio,
  title: string,
  instanceId: string,
): void {
  const now = new Date(deps.now());
  const createdAt = now.toISOString() as Instant;
  const extension = audio.mimeType === "audio/mpeg" ? "mp3" : audio.mimeType.slice("audio/".length);
  // A file name every platform accepts: no path separators, reserved characters or control characters.
  const safe = Array.from(title, (char) => (char.charCodeAt(0) < 0x20 || '\\/:*?"<>|'.includes(char) ? " " : char)).join("");
  const name = redactSecrets(stripBidiControls(`${safe.slice(0, 200).trim() || "audio"}.${extension}`));
  insertBrokerArtifact(deps.db, {
    artifactId: fetched.artifactId,
    ownerPrincipalId: request.principal.principalId,
    kind: "external",
    state: "sealed",
    conversationId: request.conversationId,
    instanceId,
    name,
    mimeType: audio.mimeType satisfies AudioMimeType,
    sizeBytes: audio.bytes.byteLength,
    digest: fetched.digest,
    blobPath: fetched.blobPath,
    stagingRef: undefined,
    createdAt,
    expiresAt: undefined,
    originNodeId: deps.nodeId,
  });
  putArtifactGrant(deps.db, {
    artifactId: fetched.artifactId,
    instanceId,
    principalId: request.principal.principalId,
    access: "read",
    createdAt,
    expiresAt: new Date(now.getTime() + ARTIFACT_LIMITS.grantTtlMs).toISOString() as Instant,
  });
}

export function documentView(deps: WidgetDeps, media: MediaViewDeps): ViewDescriptor {
  return {
    id: DOCUMENT.id,
    label: DOCUMENT.semanticDescription,
    notes:
      `Name exactly one source: props.artifactId or props.attachmentId, a PDF or text file in this conversation; an optional props.title. ` +
      `The node reads its text and shows at most ${String(MEDIA_CONTENT_LIMITS.maxDocumentChars)} characters in pages, and says when it was cut. ` +
      `It is a text preview: pictures and layout are not shown.`,
    shownText: `Shown: ${DOCUMENT.id}. The person pages through the text; the host keeps the page they are on.`,
    build: (request) => {
      const { props: stored, fallback } = readDocumentProps(
        deps.db,
        media.dataDir,
        { principalId: request.principal.principalId, conversationId: request.conversationId },
        request.props,
      );
      const packageDigest = definitionDigest(DOCUMENT);
      const { snapshot } = placeInstance(deps, {
        definition: DOCUMENT,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props: stored,
        messageId: request.messageId,
        textAlternative: keptText(DOCUMENT.id, request.caption, fallback),
        presentationRef: `catalog:${DOCUMENT.id}`,
        bind: (instanceId) => [mediaViewBinding(deps, DOCUMENT, packageDigest, instanceId)],
      });
      return surface(DOCUMENT, snapshot);
    },
  };
}

/** The file a video's props name, by either id or by a host reference written as `videoRef`; absent for any other ref. */
function videoFileSource(props: Record<string, unknown>): { key: string; value: string } | undefined {
  if (props.attachmentId !== undefined || props.artifactId !== undefined) {
    if (props.videoRef !== undefined) refuse(VIDEO.id, mediaRefusal("source", "name exactly one source: attachmentId, artifactId or videoRef"));
    return oneSource(VIDEO.id, props, ["artifactId", "attachmentId"]);
  }
  const file = typeof props.videoRef === "string" ? parseHostFileRef(props.videoRef) : undefined;
  return file === undefined ? undefined : { key: `${file.kind}Id`, value: file.id };
}

export function videoView(deps: WidgetDeps, media: MediaViewDeps): ViewDescriptor {
  return {
    id: VIDEO.id,
    label: VIDEO.semanticDescription,
    notes:
      `props.alt describes the video for someone who cannot see it and is required; props.title names it. ` +
      `For a video file of this conversation, name it with props.attachmentId or props.artifactId: the node checks that it is an mp4 or webm video. ` +
      `It never plays by itself. The host keeps where the person paused.`,
    shownText: `Shown: ${VIDEO.id}. The person presses play; the host keeps where they paused.`,
    build: (request) => {
      let props = request.props;
      let fallback = VIDEO.textFallback;
      const source = videoFileSource(props);
      if (source !== undefined) {
        const held = heldSource(deps.db, media.dataDir, { principalId: request.principal.principalId, conversationId: request.conversationId }, source);
        if (!("bytes" in held)) refuse(VIDEO.id, held);
        // The page plays the bytes under the recorded type, so the two have to agree.
        if (sniffVideo(held.bytes) !== held.mimeType) {
          refuse(VIDEO.id, mediaRefusal("type-not-allowed", `that file is ${held.mimeType}, not a video this node plays (mp4 or webm)`));
        }
        const { attachmentId: _attachment, artifactId: _artifact, ...rest } = props;
        props = { ...rest, videoRef: held.ref };
        const named = typeof rest.title === "string" && rest.title.trim() !== "" ? rest.title.trim() : held.name;
        const described = typeof rest.alt === "string" ? `. ${markHiddenCharacters(rest.alt).text}` : "";
        fallback = clipWithMarker(`Video: ${markHiddenCharacters(named).text}${described}`, SNAPSHOT_TEXT_LIMIT);
      }
      const schema = validateProps(VIDEO, props);
      if (!schema.ok) refuse(VIDEO.id, `its props do not fit its schema: ${schema.problems.join(", ")}`);
      const packageDigest = definitionDigest(VIDEO);
      const { snapshot } = placeInstance(deps, {
        definition: VIDEO,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props,
        messageId: request.messageId,
        textAlternative: keptText(VIDEO.id, request.caption, fallback),
        presentationRef: `catalog:${VIDEO.id}`,
        bind: (instanceId) => [mediaViewBinding(deps, VIDEO, packageDigest, instanceId)],
      });
      return surface(VIDEO, snapshot);
    },
  };
}
