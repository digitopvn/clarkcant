# Realtime protocol and live voice context

> English (default) · [Tiếng Việt](realtime-protocol.vi.md)

This is the shared contract for live sessions in ClarkCant ([#766](https://github.com/digitopvn/clarkcant/issues/766)) and the part of it the voice gateway uses today ([#768](https://github.com/digitopvn/clarkcant/issues/768)).

## Contract

[`realtime.ts`](../packages/contracts/src/realtime.ts) owns the envelope, frame types, limits, allowed sources and verdicts, and includes a reference receiver. The language-neutral form is in [`fixtures/realtime/v1`](../packages/contracts/fixtures/realtime/v1):

| File | Content |
| --- | --- |
| `schema.json` | JSON Schema of one frame |
| `rules.json` | version, size limits, who may send each type, the capability each type needs |
| `scenarios/*.json` | frames in order, the verdict for each, and sometimes the final state |
| `text/*.json` | what was said, what an implementation heard or translated, and whether that passes |
| `manifest.json` | SHA-256 of each file above, over LF line endings |

These are ClarkCant's frames. A provider's own wire stays inside its adapter. The voice socket between a page and the node still uses its existing messages; only the context update follows this contract so far.

### Rules a receiver follows

- `session.open` and `session.ready` negotiate a version and capabilities. Nothing else is taken before that, and nothing after `session.closed`.
- A repeated `eventId` or `callId` is a duplicate. It never runs again. A result of `unknown` is not retried.
- `seq` counts per source and may skip. Transcript fragments are placed by `index`, context and tasks by `revision`.
- A context update counts as applied only after `context.ack` for the newest revision.
- `tool.request` names the context revision it was made from. An older one is refused.
- Barge-in stops audio. Only `tool.cancel` ends a call.
- A model never states context, results, tasks, approvals or decisions. Captured audio and video need consent.
- Media bytes travel beside frames, never inside them.

### Using the fixtures from another implementation

Copy `fixtures/realtime/v1` at a pinned commit, check the digests in `manifest.json`, feed each scenario to your receiver and compare every verdict. Send `frame` as JSON text, or `raw` unchanged. Report the contract version and the commit with the test result.

The owner of the contract is this repository. Adding a scenario is compatible. Removing or renaming a field or type, tightening a limit or changing a verdict needs a new version directory. After an intended change, run `UPDATE_REALTIME_CONTRACT=1 corepack pnpm exec vitest run packages/contracts/test/realtime-conformance.spec.ts` and review the diff.

The text fixtures cover technical terms kept letter for letter, near words never swapped in, and numbers and negation carried through a translation. Each file names its check and the [conformance test](../packages/contracts/test/realtime-conformance.spec.ts) is its reference reading. They judge text only and say nothing about how well any provider does.

There is no live conformance run. Provider-specific fixtures, shared audio for Vietnamese and code-switched speech, and measured fidelity, latency and cost on a real account are not part of version 1 yet.

### Measuring latency and cost

Report a measurement with the provider, model, date, commit, number of turns, and the median and 95th percentile. No number is recorded for ClarkCant yet.

| Field | Meaning |
| --- | --- |
| `firstTranscriptMs` | from the end of the person's speech to the first transcript fragment |
| `firstAudioMs` | from the end of the person's speech to the first audio byte of the reply |
| `bargeInStopMs` | from the start of speech over a reply to the last audio byte played |
| `contextAckMs` | from handing a context update to the provider until it acknowledged it (`ms` in the context log) |
| `promptTokenCount`, `responseTokenCount`, `totalTokenCount` | as the provider reports them, never estimated |
| `contextBytes` | size of the context update (`bytes` in the context log) |

A live run is opt-in, can be billed to your account and is not part of `pnpm verify` or CI. Export `GEMINI_API_KEY`, then run `pnpm test:live`, which sets `CC_LIVE_PROVIDER_TEST=1`; without that variable or the key the suite skips. The microphone journey also needs your own recording named by `CC_LIVE_VOICE_WAV`. A node started with `CC_VOICE_LOG_USAGE=1` writes the token counts and context deliveries to stderr.

## Live voice context

The node sends workspace context only to a provider adapter that declares a [context channel](../packages/voice-adapters/src/provider.ts). The Gemini adapter declares none, because mid-session updates have not been verified for its models and accounts. **With Gemini, nothing new is sent.** The scripted fixture provider declares one, which is how the [tests](../apps/runtime/test/voice-context.spec.ts) run.

The [broker](../apps/runtime/src/voice-context.ts) builds a whole snapshot from what the node holds for one socket:

- the conversation id, and the project id of a session opened to check a code name, while the node still allows reading it;
- the focused widget and open mini-app, when this conversation shows or pins them, with their revisions;
- counts of running and queued jobs, and whether an approval is waiting.

The node reads its own records to build this, including some that hold titles, and sends only ids, revisions, counts and booleans. No title, message text, tool output or widget content is sent. The item schema accepts only single tokens, numbers and booleans. Two devices hold two sessions, so their selections are never merged. Tool declarations are not included: the live connection has no tools, and the agent that answers holds them.

### Updates, revocation and recovery

Changes are debounced. An unchanged snapshot is resent only to renew it at half its time to live. Recognition vocabulary is separate and unchanged.

If the node stops answering for the conversation, or a provider that can only append would keep a conversation or project it should no longer have, the voice session closes with `VOICE_CONTEXT_CHANGED` and a message in Vietnamese or English. The conversation and running jobs are kept; open voice again to continue with current context. A change of focus alone does not close the session. An unacknowledged update is not applied. After three attempts the broker tries once more each half time to live, or at once when the content changes. If the unacknowledged update was meant to remove a conversation or project, the session closes.

Revocation is noticed at the next focus change or within the refresh interval.

### Budgets

The limits are in `REALTIME_LIMITS` and `VOICE_CONTEXT_BUDGET`: 16 items, 4 KiB, 150 ms debounce, 2 s refresh, 30 s time to live, 3 s to acknowledge. Set `CC_VOICE_LOG_USAGE=1` to log the size and acknowledgement time of each applied update. Latency and token cost with a live provider have not been measured.
