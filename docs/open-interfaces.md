# Open interfaces — API, MCP, WebSocket, CLI

> English (default) · [Tiếng Việt](open-interfaces.vi.md)

Actually you don't need to read this: once a node is running, ask Clark (`clarkcant ask "how do I connect Cursor to you?"`).

ClarkCant is built on open standards so that any third-party app or AI tool can work with the same Clark a person
talks to. Every surface below is served by the one runtime node, on the same origin and behind the same check of who is asking,
and every one of them ends at the same gateway handler (`apps/runtime/src/gateway.ts`). There is no second
business-logic stack: an MCP tool, a WebSocket frame and a CLI command are each a request to a route an HTTP caller
could make, so the checks, refusals and audit trail are identical everywhere.

| Surface | Standard | Endpoint | Code |
|---|---|---|---|
| REST API | HTTP/JSON, OpenAPI 3.1 | `/openapi.json` | `apps/runtime/src/routes/*` |
| Streaming | Server-Sent Events | `POST /conversations/{id}/messages/stream` | `routes/conversations.ts` |
| Events | Server-Sent Events, or a `/ws` subscription | `GET /events` | `routes/events.ts`, `node-events.ts` |
| MCP | Model Context Protocol, Streamable HTTP | `POST /mcp` | `routes/mcp.ts` |
| MCP (stdio) | Model Context Protocol, stdio | `clarkcant mcp` | `apps/cli/src/cli.ts` |
| WebSocket | JSON frames, `clarkcant.ws.v1` | `/ws` | `apps/runtime/src/api-socket.ts` |
| CLI | – | `clarkcant` | `apps/cli` |
| Discovery | JSON | `/.well-known/clarkcant.json` | `apps/runtime/src/open-interfaces.ts` |

Tests: `apps/runtime/test/open-interfaces.spec.ts`, `apps/cli/test/cli.spec.ts`.

## Connecting

- Default URL `http://127.0.0.1:8765`. A node binds loopback unless it is told how a network address is protected: TLS
  in front of it, or a private network (see [installation](installation.md#headless-server-and-a-browser)).
- Every route except `/health`, `/.well-known/clarkcant.json`, `/openapi.json`, the page itself and `/web-session`
  requires `Authorization: Bearer <token>`. The token is `localToken` in `<data-dir>/identity.json` (default `~/.clarkcant`,
  Docker `/data/identity.json`). A missing and a wrong token get the same `401 UNAUTHENTICATED`.
- Refusals are JSON: `{ "code": "SOME_CODE", "message": "..." }`.
- Without a valid credential a request may carry at most 256 KiB. Past that it gets its route's `401`, or
  `413 PAYLOAD_TOO_LARGE` where no sign-in would help. Uploads keep their own, larger limits once the caller is known, and
  signed webhooks theirs. A request line that names no path, such as `GET //`, gets `400 BAD_REQUEST_TARGET`.
- The node offers sockets at `/ws`, `/voice` and `/terminal` only. A WebSocket request for any other path gets
  `404 NO_SOCKET_HERE` and the connection is closed. Each socket closes with `4401` when nobody signs in within 10 s, and a
  frame sent to `/voice` or `/ws` may carry at most 256 KiB (`/terminal`: 64 KiB); a larger one closes it with `1009`.

### How a browser signs in

A page in a browser never gets that token. It trades a single-use code from `clarkcant web code` for a session of its own
([installation](installation.md#signing-browsers-in-and-out) is the guide for people).

| Method | Path | |
|---|---|---|
| GET | `/web-session` | whether this browser is signed in: `{ signedIn: false, protocol, ended }` or `{ signedIn: true, protocol, proof, session }` |
| POST | `/web-session` | `{ version, code, label? }` — trades a code for a session |
| DELETE | `/web-session` | signs this browser out |
| GET | `/web-sessions` | the browsers signed in; the owner's token also gets `openAt`, the address another device can open, or `null` |
| DELETE | `/web-sessions?keep=current` · `/web-sessions/{id}` | signs out every browser, every other one (`keep=current`), or one |
| POST | `/web-sessions/codes` | `{ label? }` — a code, the links that carry it, and `ref`, which names the code without revealing it; the owner's token only |
| GET | `/web-sessions/codes/{ref}` | `{ state }`: `waiting`, `used` or `expired`; `404` `CODE_NOT_FOUND`; the owner's token only |
| DELETE | `/web-sessions/codes/{ref}` | takes back an unused code: `{ state }` is `withdrawn`, or `used` when it was too late; the owner's token only, and never a machine surface |
| GET | `/environment` | what this node has to work with: project folders, commands, terminals, model, voice, whether it has a display, and paired nodes |

- **Two halves.** Signing in sets a cookie that scripts cannot read (`HttpOnly`, `SameSite=Strict`, and `Secure` with the
  `__Host-` prefix at an HTTPS address) and answers with a `proof` that the page keeps in memory and sends as its bearer.
  A request needs both, so one that another site provokes carries the cookie and is still refused. Keep the cookie as
  secret as a password: `GET /web-session` answers it with the proof, which is how a reloaded page carries on. Browsers
  send cookies to every port of a host name, so at an `http://` address (loopback or a trusted network) any other server
  under the same name receives it. A socket sends the proof in its first frame.
- **Where it works.** Only at an address the node answers browsers on, which is loopback, the declared public origin or
  the trusted-network address, and only from the node's own page. Anything else is `403 HOST_REFUSED` or
  `403 ORIGIN_REFUSED` when signing in, and `401` everywhere else.
- **Codes.** Good once, for 10 minutes. Refusals are `WEB_CODE_UNKNOWN`, `WEB_CODE_USED` and `WEB_CODE_EXPIRED` (`403`), and
  `WEB_SIGN_IN_THROTTLED` (`429`, with `retryAfterSeconds`) after 5 failures in a minute from one client. Clients are
  told apart by address, so a proxy in front has to add the browser's address to `X-Forwarded-For`.
- **Sessions.** They end after 7 days unused, 30 days after signing in, or when they are signed out, and what they have open
  ends with them: a streamed answer stops and a socket closes with `4401`. After that, requests get `401 SESSION_ENDED`
  with a `reason`. The node stores only hashes of codes and cookies.
- **What a browser cannot do.** Routes that belong to a program with the owner's token, to a paired node or to a signed
  webhook answer a browser with `403 OWNER_TOKEN_REQUIRED`. `apps/runtime/src/routes/access.ts` lists each route family, and
  one it does not list is closed to browsers.
- **Versions.** `protocol` is the range of versions the node speaks. A page and a node with none in common each say which
  one to bring up to date (`409 WEB_SESSION_VERSION_UNSUPPORTED`).
- **Paths.** A browser's request that names a path on the person's own device (`~/…`, `C:\…`, `/Users/…`) as a folder to
  open, or in a one-line message, gets `422 LOCAL_PATH_NOT_ON_NODE`. The node does not look for it on its own disk. A
  message that says the path is on the server, or on the computer running Clark, is let through, and so is every message
  of more than one line.
- **Uploads.** `POST /attachments` takes an `uploadId` the client chose (8 to 80 letters, digits, dots, dashes or
  underscores). `DELETE /attachments/uploads/{uploadId}` cancels that upload whether or not it has finished, and leaves
  neither a record nor a file.

## REST

`/openapi.json` is an OpenAPI 3.1 document that describes the gateway's routes, with a schema for each JSON answer and
for the bodies the routes validate. It is generated from the Zod contracts (`packages/contracts/src/api/`). Answer
objects stay open to new fields. A route being listed does not make it stable: the sections below say which may change.
The core of the stable surface is:

| Method | Path | Body |
|---|---|---|
| GET | `/node` | – — the node's identity, its configured `model`, and `clarkVersion`: the Clark version it runs, or `"unknown"` when the build cannot read its own record (see [Reading a node's answers](#reading-a-nodes-answers)), and `commandIsolation`: `{ available: true, mechanism }` when this machine can keep a command inside its project, or `{ available: false, gap }` with `gap` one of `platform`, `not-installed`, `refused`, `turned-off` |
| GET | `/changelog?since=` | – — what this version of Clark changed, from the release notes embedded with the build (offline, read-only); `since` keeps the releases after a version such as `1.4`; a build run from source adds `notesCover`, the commit and date its notes reach; `400` for a value that is not a version, `503 CHANGELOG_UNAVAILABLE` when the build carries no readable notes ([releases](releases.md)) |
| GET / POST | `/backups` | – — the copies kept with this node's data, newest first, each with the command that puts it back; `POST` makes one while the node runs and answers `201` with it, `409 BACKUP_RUNNING` while another is being made. Putting one back is `clarkcant backup restore` alone, with the node stopped ([backing up](installation.md#backing-up-and-restoring)) |
| GET / POST | `/conversations` | `{ title? }` |
| POST | `/conversations/{id}/delete` | `{ deletionPermit? }` — person-owned deletion; policy may ask or refuse |
| POST | `/conversations/{id}/messages` | `{ text, attachmentIds?, references?, websiteReview?, turnScene? }` — waits for the answer |
| POST | `/conversations/{id}/messages/stream` | same, answered as SSE: `delta`, `reasoning`, `tool-start`, `tool-end`, `host-control`, `widget-perform`, `turn-targets`, `error`, `done` |
| POST | `/conversations/{id}/stop` | `{ source? }` — stops the reply being written; keeps what was written, labelled as stopped; answers `{ stopped }` |
| GET | `/conversations/{id}/timeline?after=N` · `?before=N` · `?window=latest`, each with `&limit=` | – one page of the conversation; see [Reading a long conversation](#reading-a-long-conversation) |
| POST | `/conversations/{id}/questions/{questionId}/answer` | `{ text?, optionIds?, confirmed? }` |
| POST | `/conversations/{id}/questions/{questionId}/cancel` | – |
| POST | `/signals` | `{ source, topic, subject?, payload, occurredAt, dedupeKey, provenance? }` — something happened; `202` recorded, `200` already recorded |
| POST | `/signals/github` | a GitHub webhook delivery, signed with the webhook secret instead of the token — see below |
| POST | `/signals/webhook/{source}` | `{ id, topic, payload?, subject?, occurredAt? }` signed with that source's secret instead of the token — see below |
| POST | `/signals/package/{packageId}/{source}` | a provider's delivery to an installed package's signal source, signed with that source's secret — see below |
| GET | `/automations` | – the standing requests set up in conversation, each with its recent runs |
| POST | `/automations/{intentId}/state` | `{ state: active \| paused \| removed }` – person only |
| GET | `/suggestions?language=vi\|en` | – what to offer on the start screen, written in `language`, or in the saved interface language without it |
| GET | `/composer/suggestions?trigger=/\|@&q=&conversationId=&kind=project` | – what the composer offers after `/` or `@` |
| POST | `/stop` | – emergency stop |

An automation in `GET /automations` may carry `schedule.calendar` (`rrule`, `timezone`, `startAt`, `endAt`, `misfire`, `jitterMinutes`; an interval schedule may carry `jitterMinutes` too) and `envelope` (`resources`, `allowedEffects`, `executor.nodeIds`, `deliveryTargets` of kind `inbox` or `channel`, and `connections` for the latter): see [system-architecture.md](system-architecture.md). Each entry of `recentRuns` has a `state` of `pending`, `started`, `reminded`, `failed` or `skipped`; `skipped` is a parked run closed without being run, which is not a failure.

A message carries at most 20,000 characters (UTF-16 units). A longer one is refused with `413 MESSAGE_TOO_LONG` and
nothing of it is stored: the node never cuts a message. The description in a typed `/report` may carry at most 4,000.

```bash
TOKEN=$(jq -r .localToken ~/.clarkcant/identity.json)
ID=$(curl -s -X POST localhost:8765/conversations -H "authorization: Bearer $TOKEN" | jq -r .conversationId)
curl -N -X POST localhost:8765/conversations/$ID/messages/stream \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"text":"hello"}'
```

On both message routes, a recognized local project lookup such as “Find the local Git project Atlas”
stays in approved locations. A plain API request cannot bind a scheduled edit to that name. Without a
host-verified target, a model can help locate the project, ask a question, stop or read a file attached
to this message. The runtime checks this before choosing a task runner. If no model is available, it
returns instructions for trying again in the app and leaves no queued task. Ask separately for a wider
search and specify its scope. The usual permission checks still apply.

After the local owner answers a project question in the app, an immediate “I meant Atlas” in the
composer or by voice checks the approved index again. If the model failed to answer, the owner can
also say “Try again” and give the name. Neither correction starts a task. After a model reply, a
greeting starts a new turn. A later conversation turn can supersede the question.

A `host-control` event is the agent asking the page to change something (open Settings on a tab, switch the model,
open voice mode). When the agent asked for it, the event's decision carries a `controlId`, and the page answers with
`POST /app-intents/host-control/{controlId}` `{ ran, say }` once it has carried the action out or failed to. The agent
is told the page's own answer, so it says the app changed only when the page reported it did; with no answer within
a few seconds it is told the action is unconfirmed. Each `controlId` is answered once (a second answer gets
`404 HOST_CONTROL_NOT_EXPECTED`), and the plain `/messages` route never waits for one. The audit record of an action
the agent asked for while answering a spoken sentence has `source: "voice-agent"`, distinct from a person's own spoken
command (`source: "voice"`).

A `widget-perform` event is Clark asking a widget the page shows to perform one of the actions its package offers
(`offeredActions`, [widget-development.md §10.3](widget-development.md#103-actions-clark-performs-actionsperform1)).
The node has already checked it: the binding, the input against the declared schema, and the person's execution
policy. The node sends one only on a stream request that carries `x-clarkcant-widget-perform: 1`, the version the page
runs. Any other caller is sent none, and the perform is refused at once with `FRAME_NOT_MOUNTED`. That includes the
plain `/messages` route, MCP, the relay and `clarkcant api`.

The event's `request` is `{ v: 1, performId, instanceId, actionBindingId, action, input }`. The page hands it to the
mounted frame and answers `POST /app-intents/widget-perform/{performId}` with one of the answers below. When the widget
is open in its own desktop window, the desktop host forwards the perform to that window and posts this answer itself,
with the same body:

- `{ status: "done", output? }`;
- `{ status: "refused", by: "page" | "widget", code, message }`;
- `{ status: "no-answer", message }`.

`by: "page"` is taken only with the page's own codes, such as `FRAME_NOT_MOUNTED`, `FRAME_DETACHED` (the widget is
open in its own desktop window and the desktop host predates forwarding the perform there), `SURFACE_GONE`, `PERFORM_UNREADABLE` and `PERFORM_VERSION_UNSUPPORTED`. A page that cannot read a request, or gets another version,
still answers under its `performId`. A widget's refusal reaches Clark as `WIDGET_REFUSED`, with the widget's code in
`detail.widgetCode` and its own reason, when it gave one, in `detail.widgetMessage`. Both are the widget's words, not
the host's: a surface that shows or speaks them quotes them as the widget's.

Each `performId` is answered once; a second answer gets `404 WIDGET_PERFORM_NOT_EXPECTED`. Nothing is queued for
later. With no answer within 8 seconds, or a `no-answer` report, the perform is recorded as uncertain and is not
retried. The report route is person-only, like the host-control report.

When the execution policy asks first, the answer is a host approval card instead. Deciding it at
`POST /conversations/{id}/approvals/{approvalId}/decide` with the same header can hand the approved perform to this
page. Then the decision's answer carries `perform` (the request), and the page reports it the same way. A decide
request without the header approves without sending anything, and the receipt says so. Repeating a perform while the widget, saved state
and published selection are unchanged and its card waits returns `202`
with that card's `approvalRequired.approvalId` and `alreadyWaiting: true`. A changed target needs a new request.
If the current target no longer matches or a card predates the target check, approving records the decision
but returns no `perform`. Both a host-approved `perform` and an immediate voice `perform` carry `approvalTarget` with `stateRevision` and the frame host’s
opaque `selectionRef` (null before a selection is published). Pages must preserve this object through detached
forwarding. A page that sees a late change reports `refused` with `by: "page"` and `WIDGET_TARGET_STALE` before
asking the frame. Without an acknowledgement of `actions.approval@1` the host returns `WIDGET_TARGET_UNSUPPORTED`.
Older strict page readers refuse the new field. The receipt explains how to retry. A conversation holds at most 8 waiting perform cards (`429 PERFORM_CARDS_WAITING`), and an input
longer than 1,200 characters as JSON is refused (`413 PERFORM_INPUT_TOO_LONG`) because the card shows the whole input.

The node's own page sends `x-clarkcant-surface: composer` with the messages a person types into it, and the node
stores that as the message's `surface`; a spoken message is stored with `surface: "voice"` by the node itself. A
message posted without the header (MCP, the WebSocket relay, `clarkcant api`, a script) is stored without a surface.
Only a message with a surface counts as the person's own words where that matters, such as which sites a browser task
may act on; any other value of the header is ignored.

### What changed: the node's event stream

`GET /events` is one Server-Sent Events stream for a whole page or program, so nothing has to ask every few seconds.
It says that something changed, never what: the reader reads the ordinary route again. A frame carries at most a
conversation id.

The web and desktop client follows the same stream with a `subscribe` frame on [`/ws`](#websocket), not with this route:
a browser allows six HTTP/1.1 connections to one origin across all its tabs and windows, so six pages each holding
`GET /events` would leave every other request waiting. A reverse proxy in front of a node therefore has to pass
WebSocket upgrades on `/ws`; without them the page asks on a timer.

```
id: 3f9c01aa-4
event: ready
data: {"v":1,"resumed":false,"cursor":"3f9c01aa-4"}

id: 3f9c01aa-5
event: conversation.updated
data: {"v":1,"type":"conversation.updated","conversationId":"conv_…"}
```

| Event | Read again |
|---|---|
| `inbox.changed` | `/inbox`, `/inbox/summary` |
| `work.changed` | `/work`, `/background-sessions`, `/terminals` |
| `conversation.updated` | the timeline of `conversationId`, or of every open conversation when there is none |
| `workspace.changed` | the workspace scene on the canvas (`/workspace/scenes/:sceneId`) and its `contents` |
| `model.changed` | `/node`, `/readiness` |
| `readiness.changed` | `/readiness`, and whether a widget's service is still there |
| `emergency-stop.changed` | `GET /stop`, and what was running |

- `ready` comes first. With `resumed: false` read everything again. A reconnect sends the last `id` it read as
  `Last-Event-ID` (or `?after=`); when the node still holds what came after it (512 events, kept while somebody listened
  in the last minute, never across a restart) it answers `resumed: true` and replays them.
- A comment frame every 15 s keeps the connection alive. Changes are gathered for about 0.3 s; what only time changes,
  such as a snooze ending or an approval expiring, is noticed within about 5 s.
- Only the owner's token or a signed-in browser may read it, and a browser's stream ends with its session. Another
  node's token is refused. A node holds at most 64 streams (`TOO_MANY_EVENT_STREAMS`).
- A relayed request (`clarkcant api`, MCP) is refused with `403 EVENT_STREAM_NOT_RELAYED`, since it would never be
  answered. A program on `/ws` [subscribes](#websocket) instead.
- The web app holds one stream. It asks on a timer only while it has none, such as against an older node, and lets the
  stream of a hidden page go unless that page may still show a notification.

### Internal work controls on the node

In an open voice conversation, say “Clark, are you there?” on its own for a short local acknowledgement. Say “Let me think” and Clark waits quietly. These phrases leave work and pending decisions alone. They cannot turn on the microphone. Voice recognition and speech playback still use the configured provider.

With voice on, ask “How is the work going?” as a standalone question. The host checks the running and queued work it can verify in the current conversation, even while the agent is busy. It can also report an outstanding reply or confirmation. This temporary status exchange does not submit a second task, answer a pending approval or replace a project selection. A question naming a particular task or submitted with files goes through normal routing. The spoken count does not establish that work on another node has finished.

The app uses these two routes to inspect and stop work, as do `clarkcant work` and MCP's `list_work` and `stop_work`. Both are in `/openapi.json` and may change.

| Method | Path | Result |
|---|---|---|
| GET | `/work` | List work on this node. Use its exact `workId` to stop one item. A terminal with no command running in it carries `idle: true`. |
| POST | `/work/{id}/cancel` | `200 { workId, outcome }` with `requested`, `stopped`, `dequeued` or `already-ended`. `requested` means the owner accepted the signal. Refresh the work list or task status to confirm the outcome. An unknown ID returns `404 WORK_NOT_FOUND`. Multiple owners return `409 WORK_AMBIGUOUS` without signalling any of them. An unconfirmed request returns `409 WORK_STOP_FAILED`. |

### What could help: the capability graph

One read-only query over what a node already knows, for its owner: registered capabilities, the node's own tools, installed packages and the MCP servers they run, pi skills and extensions, indexed projects still inside an approved folder (by name, never path), coding agents installed on the node and the skills, extensions and MCP servers they report, known coding command-line tools found on PATH, what paired nodes say they will run for this one, and what the configured package directories list. The agent's `find_capabilities` tool, `/capabilities <words>` in the composer, `clarkcant capabilities <words>` and this route all ask it.

| Method | Path | Result |
|---|---|---|
| GET | `/capabilities/graph?need=&limit=&furthest=` | `{ version, need?, candidates, matched, providers }`. |

- Each candidate is a `CapabilityCandidate`: source, form, availability, readiness when the registry holds it, what it would still require, and provenance (provider, origin, trust). Registry, tool, service and coding-agent records are `verified` (the host's own observation); package descriptions and peer answers are `publisher-claimed`; skill and extension entries, and what a coding agent says it has, are `unverified`. Project entries are `verified`.
- Directory entries (`dprov_directory`) come from the same composed directory `search_directory` reads: the Marketplace, feeds in `CC_DIRECTORY_MARKETPLACES` and the `CC_DIRECTORY_INDEX` file. A graph query reads only the copies already on the node and never fetches, so a source never fetched lists nothing and is counted in the report note; `search_directory` and installing refresh feeds. Each package that is not installed appears once, as `publisher-claimed`. `acquisition` is set only for an exact npm version or an https git commit. A branch, a version range, an incompatible host or, from a feed, a git tag or a repository on a private address literal gives `unavailable` with the reason, and `search_directory` offers no Install for the feed or unpinned cases. Folder listings, and version tags in your own index file, are left to `search_directory`. Host names are not resolved here. Installing still goes through the `search_directory` Install card, which re-resolves the source and checks the digest.
- Nothing in an answer grants, enables, connects or installs anything. No setting value, credential, token or file path is read into it, and secret-shaped text and machine paths (in a service error, for one) are redacted.
- Coding command-line tools Clark has no adapter for (`dprov_localclis`: `aider`, `cursor-agent`, `gemini`, `opencode`, `qwen`) are listed when a program of that name is in an absolute folder of the node's PATH, the same look that finds a coding agent. They are never run, so version and sign-in are unknown; they are `local`, `cli`, `unverified`, and no path is reported.
- What a coding agent has of its own (`dprov_runtimeinventory`, source `runtime`) is listed only for an adapter whose `skill-inventory`, `extension-inventory` or `mcp-inventory` trait is `supported`. Only a name and a description are read, never a command, address or setting, and no session is started. A signed-out agent's entries are `needs-connection`. **No shipped adapter (Claude Code, Codex, Antigravity) claims these traits yet**, so on a real node this list is empty until an adapter is checked against its agent's own listing commands with a signed-in account.
- `need` is matched by words, ignoring case and Vietnamese diacritics; it is not a semantic search and does not translate. Without it, everything is listed.
- Bounds: at most 40 candidates by default (`limit`, up to 100), 8 seconds, and `furthest` stops at a source (`granted`, `local`, `runtime`, `peer`, `package`, `directory`; all of them by default). `providers` says which source answered, failed, timed out or was skipped, so a short list is not read as a complete one. No folder is scanned. The `/capabilities` card names each row's kind in the person's language; what a package or skill says about itself stays in its own words.
- A paired node cannot read this route. It gets only `GET /peers/capabilities`, from its owner's allowance.
- Relationships between entries (which resource provides what) are not stored or returned beyond `provides` and `location`.
- Not searched yet: other host resources, command-line tools other than those named above, plugins, skills or MCP servers inside another agent runtime, MCP/WebMCP endpoints, OpenAPI documents, command-line package registries and the Internet. Git tags and branches are not resolved to commits.

### What could work better

The host works out recurring weaknesses from its own records when asked, for its owner. `/improvements` or "show me the improvement suggestions" in the composer, `clarkcant improvements` and this route give the same answer. Reading it stores nothing, changes nothing and asks no model. Acting on one is separate: the owner's own `/improvements work <id>` starts a task on a ClarkCant clone that is meant only to push its branch and open a draft pull request. The command guard is not a sandbox; branch protection on the repository is required to stop a merge or release (see [adaptive-substrate.md](adaptive-substrate.md#8-improvement)).

| Method | Path | Result |
|---|---|---|
| GET | `/improvements` | `{ version, checkedAt, windowDays, hypotheses, dismissed }`, at most 10; `dismissed` counts findings the owner hid with `/improvements dismiss <id>`. Each has its `signal`, `subject`, `evidence` (`count` of `total`, from, to, at most 10 record ids), `confidence` (how much evidence), `finding` and `proposedChange`. |

The signals and their thresholds are in [adaptive-substrate.md](adaptive-substrate.md).

### Workspace, scenes and references

A workspace holds scenes, and a scene arranges things that live elsewhere: a conversation, a task, background work, a
widget, an exact version of an artifact, or a note. An item names what it shows by id and node, and adds only a place, a
size, an order, a group, a pin and the words a person wrote on it. Taking an item off a scene, opening it again or
replaying a scene's changes therefore never stops, starts or repeats any work.

The app's [canvas](#the-canvas) shows the workspace's default scene. These routes are outside the stable API published in
`/openapi.json`. Bodies and answers are the versioned schemas in `packages/contracts/src/workspace.ts`,
`packages/contracts/src/scene-contents.ts` and `packages/contracts/src/resource-references.ts`. A body may be at most
512 KiB.

| Method | Path | Body → result |
|---|---|---|
| GET | `/workspace` | – → `{ workspace, scene }`. The workspace and its empty default scene are made the first time this is asked, and nothing else changes for someone who never asks. |
| GET | `/workspace/scenes/{sceneId}` | – → a snapshot: `items`, `groups`, open `conflicts`, `lastLayout`, and the `revision` and `cursor` they stand at |
| GET | `/workspace/scenes/{sceneId}/contents` | – → `{ v: 1, sceneId, revision, items }`: what each item is showing now, so a screen can name thirty things without starting thirty widgets |
| GET | `/workspace/scenes/{sceneId}/changes?after={cursor}` | – → what is different now from that cursor, as state and never as commands |
| POST | `/workspace/scenes/{sceneId}/commands` | `{ v: 1, clientId, after, commands }`, 1 to 50 commands → `{ outcomes, revision, delta }`. `after` is the cursor of the scene the client holds. `delta` brings it up to date from there, or is `null` when it needs a fresh snapshot. |
| POST | `/workspace/scenes/{sceneId}/conflicts/{conflictId}/resolve` | `{ v: 1, clientId, commandId, after, expectedRevision, choice }` → `{ conflictId, resolvedRevision, resolvedCursor, revision, delta }`. `choice` is `{ use: "current" }`, `{ use: "draft", commandId }` or, for a title or note, `{ use: "text", text }`. Only the person may call it: [machine surfaces](#mcp) are refused with `403 PERSON_ONLY`. |
| GET, PUT | `/workspace/scenes/{sceneId}/views/{clientId}` | PUT takes `{ v: 1, camera, zoom, selection, focusItemId, collapsedGroupIds }` → `{ view, savedAt }`. One screen's own view: it changes no revision, and no other screen receives it. The node keeps the 32 used most recently for each scene. |
| GET | `/workspace/references` | – → `{ references }`, the ones the person kept |
| POST | `/workspace/references` | `{ v: 1, clientId, kind, resourceId, source, symbol?, revision?, label?, operations?, ttlMs? }` → `201 { reference, kept }` |
| POST | `/workspace/references/check` | `{ v: 1, nodeId, handle, revision, operation }` → `{ reference, kept }` when it may be used for that now |
| POST | `/workspace/references/{handle}/keep` | – → `{ reference, kept: true }`; it no longer expires |
| DELETE | `/workspace/references/{handle}` | – → `{ handle, revoked: true }` |
| PUT | `/workspace/screens/{clientId}` | `{ v: 1, shape, attended, conversationId, voice, notifies, notices? }` → `{ v: 1, others, tells, told, movedTo }`. An open page says now and then what it is doing and hears what the person's others are. |
| POST | `/workspace/screens/{clientId}/take-over` | `{ v: 1, shape }` → the same answer. The person goes on talking here; the screen that had the microphone is told in `movedTo` and lets go of it. |
| DELETE | `/workspace/screens/{clientId}` | The page was closed. |

**Screens.** `shape` is `phone`, `tablet` or `desktop`. `tells` is true on at most one screen: the one that shows a notice
arriving now. `notices` names the ones that just arrived there, and `told` answers with those another screen has shown
in the last half hour, also when that screen has gone since. An older node leaves `told` out, and takes no `notices`. `voice` is true
while a voice conversation is there, also with its microphone off. A `PUT` never takes the talk: when one turns `voice` on
while another screen has it, the answer names that screen in `movedTo`. Only `take-over` moves it. This is presence, held in memory and forgotten 75 seconds after a page stops reporting; after 15 seconds it
no longer counts as the screen the person is at, so a page that was killed delays a notice and never loses it. It starts no turn,
approves nothing and carries no camera, zoom or selection. Only the person's screens use it: [machine surfaces](#mcp) are
refused with `403 PERSON_ONLY`. The bodies are in `packages/contracts/src/workspace-screens.ts`.

**Revision and cursor.** `revision` counts the changes made to a scene and is there to show and to compare. It does not
say which changes: a node restored from an older backup counts on from there, and gives out the same numbers again for
other edits. The `cursor` says which: it names one revision of one history. A client keeps the one it was given and sends
it back as it was, and only the node can say whether its scene has been there.

**Commands.** `item.add`, `item.move`, `item.resize`, `item.reorder`, `item.pin`, `item.rename`, `note.edit`,
`item.remove`, `item.group`, `item.ungroup`, `group.rename`, `layout.apply` and `layout.undo`. Each carries a
`commandId` the client chose and a `base`, the cursor of the scene the person was looking at. Commands in one request run
in order and succeed or fail one by one:

- `applied`: done. `changed: false` means it was already so; `skippedItemIds` names items a layout or a group left alone.
- `conflict`: part or all of it met a newer edit and is kept as a draft in the conflicts named. The rest was applied.
- `rejected`: nothing changed, for the reason in `code`, such as `ITEM_REMOVED` or `TARGET_UNKNOWN`.

Sending a `commandId` again answers with its first outcome and changes nothing, whichever `base` it is sent with. The
same id for a different edit, or from a different `clientId`, is `IDEMPOTENCY_KEY_REUSED`.

**Two screens at once.** Edits to different parts of an item, such as its title and its note, never meet. An edit to a
part that changed after its `base` does not overwrite it: the scene goes on showing the newer value, and a conflict
holds both until a person chooses. It keeps one draft for each `clientId`, the newest, so pages or editors open at the
same time each need a `clientId` of their own. A conflict is settled once, against the `revision` of the conflict the person was
shown (`expectedRevision`) in the scene they were shown it on (`after`): `409 CONFLICT_CHANGED` when a newer value or draft
arrived meanwhile or that scene is not in the node's history, `409 CONFLICT_ALREADY_RESOLVED` when someone else settled
it. A layout leaves pinned items, and items moved after its `base`, where they are; the last layout can be undone once.

An ordinary edit can end a conflict as well: it replaces its own screen's draft, it writes what a draft says, or it takes
the item away. Only the person's screens may do that. When a request from a [machine surface](#mcp) would let go of any
waiting draft, even one it sent itself, all of it is refused with `403 PERSON_ONLY` and nothing in it is applied.

**What an item shows.** `contents` describes each item from the node's own records and grants, starts and stores nothing.
`look` is its kind for an icon and for words such as "the photo". `name` and `summary` are its own text, `null` when it
has none. `headings`, for something with tables, are what the tables and their columns are called. `state` is `ready`, `missing`, `disabled` (its package is not running), `incompatible` (this node cannot draw
it) or `elsewhere` (another computer holds it). `live` says whether it has content only one view at a time may own.
For a task or background work, `activity` says how it is going; `unsure` is an outside effect nobody has confirmed and is
neither done nor failed. `computer` names the other computer it runs on or was handed to, and is absent for this one.
`conversationId` and `conversationTitle` say where it came from, and `changedAt` when it changed.

**Catching up.** The node keeps each scene's newest 5,000 commands, for at most 30 days. `410 CURSOR_EXPIRED` means the
changes since that cursor are not in the node's history: they are no longer kept, or the node went back to an older backup
after giving the cursor out, even if its revision has since passed the client's. The refusal names the `snapshot` path to
read instead. An edit whose `base` is not in that history is judged as if the person had seen nothing of the scene, so it
replaces nothing: where it differs from what is there it waits in a conflict with the person's words kept, and a layout
leaves the items where they are. A command resent after its record is gone is judged by its `base` like any other, and an
addition that old is refused with `BASE_EXPIRED`. The node does not push scene changes: a client asks again.

**Home.** One node is a workspace's home, and only it orders changes. A write anywhere else is
`409 AUTHORITY_HELD_ELSEWHERE` with `homeNodeId`. An item may show something on a paired node; it keeps that node's id,
and a node that is not paired is `TARGET_NODE_UNKNOWN`.

**References.** A reference says what a person pointed at, on which node, from which screen, at which version, for how
long, how sensitive it is and the most that may be done with it. Its `handle` is random and stands in place of the
resource's own id. It lasts 10 minutes unless asked otherwise, at most 24 hours, and is gone with a restart; only one the
person keeps is written down. A reference is not permission: the node looks up the resource, its version and what is
allowed each time one is used. The kinds it reads are `conversation`, `task`, `background-work`, `widget-instance`,
`artifact`, `attachment` and `code-symbol`. Pointing at something that is not there is `404 RESOURCE_NOT_FOUND`. Using a reference is
refused with one of these:

| Code | Status | Meaning |
|---|---|---|
| `REFERENCE_WRONG_NODE` | 409 | Another node issued it. Nothing here was looked up, even something with the same name. |
| `REFERENCE_UNKNOWN` | 404 | This node never issued it to this person, or forgot it in a restart. |
| `REFERENCE_REVOKED` | 410 | The person revoked it. |
| `REFERENCE_EXPIRED` | 410 | Its time is over. |
| `REFERENCE_NOT_ALLOWED` | 403 | That operation is not allowed on it now. |
| `REFERENCE_GONE` | 410 | What it points at is no longer there. |
| `REFERENCE_STALE` | 409 | What it points at has changed since. |
| `REFERENCE_KIND_UNSUPPORTED` | 400 | The node cannot read that kind of thing. |

**In a client.** `GatewayClient.workspace` makes these calls, and `createSceneStore` in
`packages/conversation-client/src/workspace/` holds one scene for one screen: it shows an edit at once, sends edits in
order, keeps them while the node cannot be reached and catches up before sending them on. After `CURSOR_EXPIRED` it reads
the snapshot and sends its waiting edits again: one whose parts still hold what the person saw applies, any other asks. A
host goes on using numbers: the `revision` the store shows is what it hands back as `baseRevision`, and the store finds the
cursor. That number is never used for two scenes, so after a restore it can be higher than the node's own. Pages of one
browser share their waiting edits, and an edit two of them send is done once and settles on both.

### The canvas

The canvas puts results, widgets, files, tasks, conversations and notes where a person arranges them. It is a view of the
default scene over the conversation, or beside it in a window at least 1080 px wide (960 px on a touch screen). Closing it
cancels nothing and keeps what was being written. A widget is drawn in one place at a time: chat and canvas share one mounted copy of a widget with
live content, so moving it neither reloads it nor takes a second lease.

Every way of asking ends in the same app intents, through `POST /app-intents`, a typed or spoken sentence, `/canvas` and
the agent's `control_app`:

The window and the host have three more. `window.orb` shrinks the desktop window to the Orb ("just show the icon").
`widget.detach` presses Detach on the one detachable widget on screen ("pop the chart out into its own window"); with none
or several it says so. `work.stop-all` is the emergency stop ("stop everything"): it is the person's alone, and agent
sources and `control_app` cannot ask for it. Typed as a message from the person's own composer, the node performs the
stop itself, answers with what it stopped and returns no `appIntent`; the same words from MCP, a relay or an API client
are refused and stop nothing.

The canvas intents:

| Intent | What it does |
|---|---|
| `canvas.open` | Opens it. `canvasPlace` is `beside` or `instead`; without one it opens where the person last had it. |
| `canvas.add` | Puts the conversation's newest result on it |
| `canvas.focus` | Shows one item on its own: `canvasItemId`, or what `canvasQuery` describes ("the photo from before"). When the words do not settle one, see below. |
| `canvas.select` | Chooses what `canvasQuery` says: names, places in reading order, a range, an exception ("2 to 5 except 3") |
| `canvas.back` | Goes to the item before this one |
| `canvas.overview`, `canvas.arrange`, `canvas.group`, `canvas.undo-layout` | Shows all of it, tidies it, groups the selection, takes the last arrangement back. `canvasItemIds` can say which items to group or choose, in place of the selection or the words. |
| `canvas.undo`, `canvas.redo` | Takes back the last change this screen made to the canvas, or the newer one made inside a composed view (through that view's `data.undo`), and does it again. What can be taken back is kept for the tab, so it is still there after a reload. A thing that was changed since is left as it is, and that is said. |
| `canvas.ungroup` | Takes the group that is chosen apart |
| `canvas.view` | Looks closer (`canvasView` `in`), from further away (`out`), or `left`, `right`, `up` or `down` along it, on this screen only |
| `canvas.remove` | Takes the items in `canvasItemIds` off the canvas. What they show stays where it lives. |
| `canvas.change` | Does everything one request asks for, in order, as one step to undo: `canvasSteps`. Only Clark sends it, for the person who asked. See [below](#a-whole-request-for-the-canvas). |
| `lens.open`, `lens.close` | Puts a number on everything in view that has one to take, and puts the numbers away. They work in the conversation too, without the canvas. |
| `lens.choose` | Makes `lensNumbers` the whole choice for the numbers `lensId` names. |
| `lens.divide` | Puts nine numbered squares over one thing that has no parts of its own: the one that is chosen, or the one number in `lensNumbers` of `lensId`. Both are given or neither. |
| `lens.undo` | Takes the last choice back |

With the canvas in front, a sentence need not name it: "phóng to", "undo that", "gom lại" and "tidy up" are then about the
canvas. So is going to one thing by its name ("mở bảng lương", "take me to the map"), or taking it off ("xóa bảng lương"),
when one thing answers every word of it, wherever on the canvas that is; and choosing or grouping all of a kind ("chọn tất
cả ảnh", "group the notes"). In the conversation the same words are an ordinary turn, unless they say "canvas".

**Words that do not settle it.** The node looks for what a person says in names, summaries, table titles and column names.
When exactly one item answers all of them, it opens, and no model is asked. When several answer as well as each other, or
a word is left over ("the quote from Việt Đức" beside a quote from Hoà Phát), a sentence goes on as the ordinary turn it would have been. There Clark can call `control_app`, which
answers unsettled words with a bounded list (at most 30 items: id, name, kind and a short description, as data), and
either opens one by `canvasItemId` or asks which was meant. The list holds only what the canvas itself shows. A press or
`/canvas` command says which ones could be meant, or which came closest, and opens none.

#### A whole request for the canvas

What the canvas has no sentence of its own for goes to Clark, and so does a request for more than one thing. `control_app`
gives Clark two kinds for it:

- `canvas.look` reads what is there and changes nothing. Each item is one line of data: `canvasItemId`, the number the
  person sees beside it, name, kind, a short description, its group, its rough place in words and in canvas coordinates,
  its size and whether it is pinned. At most 120 items are listed with their places.
- `canvas.change` takes `canvasSteps`, 1 to 20 steps in the order they are to be done. The steps are `open`, `view`,
  `select`, `remove`, `move`, `size`, `front`, `back`, `pin`, `unpin`, `rename`, `note`, `group`, `ungroup` and `arrange`; their shapes are in
  [`canvas-steps.ts`](../packages/contracts/src/canvas-steps.ts). A step names things by id, by the id of a group, by the
  reference of something the person pointed at, or as `all`, with `except` for what stays.

The node checks the whole list against the canvas as it is, and the screen checks it again. If one thing is not there or
one step cannot be done, nothing is done, and Clark is told which step and what there is to choose from. A pinned thing is
not moved or resized unless a step before it unpins it; `all` leaves pinned things where they are. What the screen did
comes back to Clark in words, and “undo” or “hoàn tác” within two minutes takes back all of it.

**Who can ask.** Nothing here waits for a yes, because it is one step to undo. The list, and Clark's `canvas.undo` and
`canvas.redo` (either of which can take things away), are therefore only carried out in a
turn that a person started on this node, by typing in the app, by speaking or by answering a question of Clark's.
`control_app` refuses it in a turn of background work, of a widget's button, of a paired computer, of a program that uses
the API or MCP, and of a coding agent. An answer counts only when the turn that asked the question was one a person
started: a yes to a question raised by one of those turns gives them nothing more. `POST /app-intents` takes no `canvasSteps` from anyone. The audit keeps which kinds of
step were done to which items, without names or the words of a note.

`POST /conversations/:id/questions/:questionId/answer` hands the app what Clark asked of the screen while it carried on, as
`hostControl`: a list of decisions, the same as the one in a message's answer. A caller that asks with
`Accept: text/event-stream`, as the app does, is instead sent each decision as a `host-control` frame while the turn goes on,
reports what its screen did like a streamed message, and then gets `done` with `{ ok, note, timeline }`, or `error` with
`{ status, code, message }`.

**A widget the chat could not take over** stays on the canvas, which stays open and says so until the next try.

`experience.canvas` (on by default; Settings › Experience) turns it off. Everything on it is kept, chat does everything
as before, `/canvas` is not suggested, and a sentence that names the canvas is answered with how to turn it on.

**For other parts of the client.** `@clarkcant/conversation-client` exports what a lens, a voice target, a phone view or
an export needs, so none of them reads the canvas's markup. The one reading order that the list, the spoken
numbers, ranges, the keyboard and Clark share is `readingRuns` in `@clarkcant/contracts`.

| Module | Use |
|---|---|
| `canvas/semantic-bounds.ts` | `visibleBounds(root, options)` lists what is on screen as things: a `ref` that survives zoom, reflow and a redrawn row, a label, a kind and a rectangle in `viewport`, `canvas` or `scene` coordinates. `boundsOf` finds one again. It works on the canvas and on the conversation with the widgets opened in it; an opened widget is the thing, not the copy of it in its message. A widget marks its own parts with `data-semantic-node="kind:id"`. |
| `canvas/selection.ts` | Ranges, lassos and choices in words, over ids alone |
| `canvas/canvas-capture.ts` | `withoutChrome(canvas, take)` runs `take` while outlines, handles, numbers and toolbars are hidden |
| `canvas/canvas-results.ts` | `thingKey` and `CanvasResult`: what can be put on the canvas, under one identity |
| `workspace/turn-snapshot.ts` | What this page shows, as a `TurnSnapshot`, and the short memory of it kept while the microphone is on |
| `lens/lens-numbering.ts` | What gets a number and in which order |

**Code from an editor.** With the kind `code-symbol`, `resourceId` is the project's id and `symbol` is
`{ path, name, lines: [first, last] }`: a file inside that project, what the code is called there, and at most 2,000
lines counted from 1. `revision` is required, because a line number means nothing without the version it was counted in:
`sha256:` with the digest of exactly those lines as UTF-8, joined by a line feed and without one at the end, and without
the byte order mark that a file can start with, or `commit:` with a whole commit id. The node reads the file itself, each time. The project has to be in a folder the person allows,
and the file inside the project once links are followed. A change elsewhere in the file leaves the reference as it was.
When its own lines changed or moved it is `REFERENCE_STALE`, also when it is being made; a commit this repository does not
have is `REFERENCE_GONE`.

"Sửa hàm này", "have Claude fix this function" and "mấy hàm này" then mean the code pointed at last, or all of it for as
long as each reference lasts. Clark is told the project, the file and the lines, and a coding agent the person names is
handed those lines as one of its inputs. When the code changed in between, Clark says so and starts nothing. Lines that
hold a key are not handed to an agent. With nothing pointed at, the sentence is read as before. Because the person's next
words act on it, a `code-symbol` is theirs to send: [machine surfaces](#mcp) are refused with `403 PERSON_ONLY`, while the
other kinds stay open to them. An editor calls the route over HTTP.
[`docs/examples/point-at-code.mjs`](examples/point-at-code.mjs) sends one from a shell or from any editor that can
run a command: `node docs/examples/point-at-code.mjs src/account.ts 12-30 getUserId`. There is no editor extension.

### What a sentence points at

"Xóa cái bên trái", "compare this with the one before" and "mấy ảnh vừa chụp" are about the screen as it was when the
sentence began. The page that was looked at says what was on it, and the node works out what was meant. The shapes are in
[`turn-snapshot.ts`](../packages/contracts/src/turn-snapshot.ts).

A snapshot names the page, the scene and its revision, and each visible thing by its stored id, name, revision and
rectangle, with the selection, what was open, what was seen before and what is pinned to the message. It holds no
picture, no pointer path and nothing from the clipboard. It is kept in memory for one sentence, or for
up to two minutes while a question about that sentence waits for its answer, and is never stored.

| Way | How it travels |
|---|---|
| Typed | `turnScene: { version: 1, snapshot, captures }` in the message body, taken as the message is sent. A body that does not read is treated as if the page had said nothing. |
| Spoken | `turnScene: { version: 1, clientId }` in the `/voice` auth frame, and `turnSceneVersion: 1` in `ready`. The node sends `turn-scene-ask` with the audio sample at which speech began, and the page answers `turn-scene` with what it showed then. |
| Pressed while speaking | `turn-press` when the button or finger comes up where it went down, with the audio samples before and after it. At the end of the sentence `turn-presses-ask` is answered by `turn-presses-sent`. Where the pointer passes or rests is never sent, and a press from another page is not joined to the sentence. A drag, a scroll, a finger held down, a second finger and a touch that stops a list still gliding are no press. A phone's list counts as the canvas. |
| Pictures just taken | `turn-captures-ask` is answered by `turn-captures` with the ids of files stored for the conversation. Only the screenshots folder that the person allowed in the desktop app is read. Without that permission the answer is `off`, and nothing is looked at. "Mấy ảnh vừa chụp" reads the last 15 minutes, and a number ("hai ảnh vừa chụp") reaches back at most a day. A sentence that says not to use them ("đừng gửi ảnh vừa chụp") asks for none. "Đừng xóa ảnh vừa chụp, thêm vào README" does use them, and brings them. When they cannot be brought, Clark still gets the sentence, with the reason beside it. |
| Pictures of something | "Mấy ảnh trang giá vừa chụp" and "the pricing page shots I just took" carry `about` in `turn-captures-ask`. The page compares those words with the file name of each of the 12 newest pictures and with the title of the window it was taken of, when the capture kept one. It brings the ones that say so and no others. When that leaves it open, or matches nothing, `refused` is `unsure`: at most 8 pictures are stored for the conversation, a typed message names them in `turnScene.candidates` and carries none of them, and Clark asks which with each picture shown under a number. "Số 2", "hai cái đầu" or "tất cả" carries on with the sentence. No picture is looked at to decide, so one whose name says nothing has to be chosen by the person. |

`turn-targets`, a frame on `/voice` and an event of the message stream, says what was taken to be meant and why:
`named`, `numbered`, `pressed`, `pinned`, `selected`, `open`, `place`, `before` or `answered`, strongest first. With
`asking` the reply is one question about the one thing that is missing, and an answer such as "số 2" or "ảnh số 2" carries on with the
sentence. Only a reply that does nothing but say which one is an answer: "đừng xóa ảnh núi" and "gửi ảnh núi cho Nam" are new
sentences, and the question is dropped. With `gone` the thing is no longer there or was changed, and nothing else is used in its place.

**Without pointing.** A whole request for the canvas can also say its thing by name ("xóa ảnh biển"), by order or size ("open
the third one", "xóa ảnh to nhất"), by a corner, by what stands next to it ("the photo next to this one") or as "nó" and "the
other one". Every word of the name has to fit the thing, so a sentence that is about something else goes to Clark. So do a
question ("bạn xóa ảnh biển à?") and "bỏ" with only a name, unless it says "khỏi canvas". "Xóa ghi chú về khách mời" is the
note on the canvas in front, and a note Clark remembers only when none there is called that. So does a sentence that asks
for something the canvas has no sentence for ("đổi tên cái này thành Ngân sách", "make this bigger") or for two things at
once: Clark then gets what the words point at, and [carries it out](#a-whole-request-for-the-canvas).

**Changing one's mind.** In "xóa cái bên trái, à nhầm, cái bên phải" only the last one is meant. "Thôi khỏi" and "never mind" at the
end leave everything as it was. For two minutes after a sentence changed the canvas, "hoàn tác" or "undo" in the same
conversation, on the same screen, takes that back, and "à không, cái bên phải" takes it back and does it to the right one: the intent then carries
`canvasInstead: true`. At any other time "hoàn tác trên canvas" and "undo on the canvas" do it.
Said at another screen, even one showing only the conversation, nothing there is undone: Clark says the change was made on the
other screen. Words that name the removed thing ("lấy lại mục vừa xoá", "restore what I deleted") bring back what was removed
last, whatever was changed since: the intent is `canvas.undo` with `canvasRemoval: true`. When the request reaches Clark
instead, `control_app` can ask for the same.

A change to the canvas that comes of it is an ordinary app intent, and anything that is asked of Clark reaches it as data
about those things. A remark that asks for nothing to be done, such as "cái này khó thật", tells Clark what is selected
without limiting the answer to it. Words still being recognised do nothing, and a sentence or a snapshot received again is not used again.

**Numbers.** Only a person can put numbers up, choose, go back or put them away; `control_app` cannot. While they are
up, the snapshot carries `lens`: which number is on which thing, whether it still stands, and what is chosen. "Lấy từ 3
tới 8 trừ số 6", "2 and 7", "thêm số 9" and "bỏ số 4" change the choice and nothing else. "Xóa số 2" is an action on
that thing and goes through the same checks as "xóa cái này"; "xóa hết các số" puts the numbers away and leaves the things. "Xóa hết" is about the chosen ones
while some are chosen, and about everything otherwise. "Mục 3 của hợp đồng" is about the contract and "hai năm" is a length of time, so neither chooses a number. A number that is not there, said twice, or whose thing
changed or left the view is refused with the numbers there are, and no part of the sentence is carried out. A number is
never given to another thing; numbering again makes a new set. At most 99 things get a number. What is inside a picture, a
framed app or a drawing has none, and the page says so. No picture is taken and no model is asked.

**A place in one of them.** `lens.divide` numbers the squares of such a thing in a set of their own, with the same
expiry, Undo and refusals. A square is an entry of kind `region` whose `ref` is the thing's own ref and a rectangle:
`item:…/region:640,0,320,240@1280x720` is 320 by 240 whole pixels at 640,0 of something 1280 by 720. For a picture that is
its own size, scaled to at most 8,192 pixels a side; for anything else the size it is laid out at. The entry carries the
thing's revision, and a square of a thing that changed is refused like any other number. Where a
thing shows several pictures, the label names the one the squares are on, and they go when another takes its place. "Ô 5" and "square 5" are read as
numbers only while squares are up. Clark gets the thing with `onlyPart`, that rectangle and the size it is measured in.
[`context-lens.ts`](../packages/contracts/src/context-lens.ts) owns the notation.

### This line of a change

In the line-by-line view of an agent's change, a person points at one line and says or types "this line". The shapes are
in [`diff-anchor.ts`](../packages/contracts/src/diff-anchor.ts). The routes are the person's own: requests marked
`cli-api`, `mcp` or `relay` get `403 PERSON_ONLY`.

- `POST /conversations/{id}/diff-anchor` with `{version: 1, binding, headSha, digest, taskId, lineId?}` says which change
  is open and, with `lineId`, which of its lines is pointed at. An id is `patchLineId(digest, path, line)`. The node reads
  the patch of that revision itself, through the same checks as `selected-patch`, and keeps the line it finds there.
  `anchored` returns that line with its text; `watching` means no line was named; `changed` means the change is another
  revision now, and `no-line` that this one has no such line. `changed`, `no-line` and `unavailable` drop what was held.
  Text sent by a client is refused with the other extra fields (`400`).
- `GET` returns the held `line` and what became of the last sentence about it (`heard`: `asking`, `sent`, `declined`,
  `stale`, `unavailable` or `expired`). `asking` is reported only while a yes would still be taken. `DELETE` forgets both.
  They are kept in the node's memory for ten minutes at most.
- While a change is open, a typed or spoken sentence that says "this line" is checked against the change as it is then.
  Only a sentence that is plainly one of a few whole questions ("what does this line do?", "giải thích dòng này") reaches
  the model turn at once, with the line in its data. Every other sentence is taken for a request: it is repeated back with
  the line first and reaches the turn only after "yes"; "no" changes nothing. The "yes" is taken only while that
  read-back is still the last message of the conversation: anything written after it, by a person, a program, a channel,
  a widget or Clark itself, ends the wait, since it may ask something else. So do a command, a message with files,
  answering a question or approval card, `POST /conversations/{id}/stop` and the emergency stop (`POST /stop`). A word that stops
  something ("stop", "cancel", "thôi") is never an answer and stops what it would otherwise stop. After two minutes a
  late "yes" or "no" is answered by the host, which says the question has expired. When the wait ended without anything
  being written (the sheet's "No" or closing it, another line, a Stop), a "yes" right after the read-back is answered by
  the host too, which says the question is no longer waiting. The node keeps the read-back in memory only, so this does not hold
  across a restart. A change that has moved on is refused
  with that reason.
- A request to change the line that comes with files, attached to a typed message or picked while speaking, is not taken:
  the host says nothing was done, and the files stay in the composer. A whole question about the line sent with files is
  an ordinary turn. A change to the line sent as `/background …`, with files or without, is not taken either: a
  background run carries only words, so the host says nothing was done.

### Reading a long conversation

A conversation can grow far past what one read should carry, so the timeline route answers one page of its messages,
oldest first, chosen by message sequence: the order the node stores one conversation's messages in.

| Query | Page |
|---|---|
| none, or `after=N` | the messages just after sequence `N`; none is `after=0`, the page this route always answered |
| `before=N` | the messages just before sequence `N`, for scrolling back |
| `window=latest` | the newest messages, which is what reopening a conversation shows |

At most one of the three may be given, and `limit` sizes the page: 1 to 500, 200 when absent. `instances=a,b` also brings
those widgets of this conversation, whichever message shows them; an id that is not this conversation's is left out.
Anything else is `400 INVALID_SCHEMA`.

Every timeline, from this route or carried in another answer, includes `window`:

```json
{ "version": 1, "fromSequence": 1901, "toSequence": 2100, "hasOlder": true, "hasNewer": false, "sequences": [1901, 1902, "..."] }
```

The page holds every stored message with `fromSequence <= sequence <= toSequence`, and no other. `sequences` gives
each message's sequence in the order of `messages`. `hasOlder` means `before=<fromSequence>` reads the page that meets
this one, and `hasNewer` means `after=<toSequence>` does. Two pages whose ranges meet or overlap merge into one range
with no message twice and no gap. Inside its own range, the more recent page is right, so a removed message goes.
Pages that do not meet cannot be stitched together, and a reader can tell that from the numbers.

The event `cursor` a timeline also carries is a different number. It says which events a reader has seen, not which
messages it holds, and is never a page cursor.

This route also answers `replying`: whether a reply is being written in the conversation right now. A reader that did not
ask for that reply, such as a second browser, can say so and read again instead of sending the message twice.

Every answer that carries the conversation answers with its newest page. This covers sending a message, the SSE
`done` event, widget actions, pins, answered questions and cards, and approvals. A widget action's answer also
carries the instance it acted on, and every timeline carries the instances of the conversation's pins, wherever their
messages are. A reader holding older history merges that page into what it holds instead of starting over.

### Who asked: a turn's origin

The node also records who started each turn, as the user message's `origin`, when it accepts the message. It is read
from what the gateway already knows and never from the request body:

| `origin` | Set when |
|---|---|
| `person` | the node's own page sent the message (`x-clarkcant-surface: composer`), it was spoken, or the person answered a card or pressed a widget action in the page |
| `mcp` | MCP `ask_clark`, which posts with `x-clarkcant-surface: mcp` |
| `relay` | the WebSocket relay, which posts with `x-clarkcant-surface: relay` |
| `cli-api` | any other token holder: `clarkcant api`, a script, or any other value of the header |
| `automation` | a scheduled or standing automation's task |
| `peer` | a task another node delegated to this one |
| `channel` | a message on an external messaging channel bound to the conversation (set only by the node's channel service) |

A widget action pressed with any of `mcp`, `relay` or `cli-api` records what it writes as Clark's: a value it enters in
a composed widget is marked assumed, not given by the person, and the change is listed as Clark's.

A body field such as `"origin": "person"` is ignored, so a machine surface cannot claim to be the person. The token
is the trust boundary, as it is for `surface`: a holder that sends the composer's header itself is treated as the page.

The origin is passed to the execution policy as part of the intent, and is written on the approval card a turn
causes, on its row in `GET /activity` (`origin`), and in the audit log. By default it changes no decision: a turn an
AI client started over MCP is decided exactly as the person's own message is. A person who wants more sets the
policy's `machineTurns` to `"ask"` (the `execution.machineTurns` preference, or Settings → Control → Requests from
other programs). Then a turn from `mcp`, `relay` or `cli-api` asks before a risky effect (`external-write`,
`destructive`, `financial`, `communication`, `media-capture`) the policy would otherwise have run. A deny rule or a
prohibition still wins; reads, local writes, the person's own turns, automations and peers are unchanged.

The origin stays with the work it started:

- When the person approves a card a program's turn raised, the turn that carries on after the approval keeps the
  program's origin. The person approved that one effect, not the rest of the program's plan, so the next risky step
  is asked about again under `"ask"`. The approved effect's audit and activity rows keep the origin too.
  Nobody typed the user message that turn answers, so the node stores it with
  `hostWritten: { "kind": "host-continuation", "version": 1 }`. A client draws such a message as a quiet line from the
  host in its own language ("Approved — Clark carries on") rather than as the person's words, and treats any kind or
  version it does not know the same way; search and a new session's recap leave it out.
- On `/voice`, a provisional user transcript can update the displayed words. Local silence cannot
  submit a request or answer an approval. Live waits for a final input fragment or the provider's
  non-interrupted turn completion. The dedicated recognizer can carry speech across a reconnect.
  If its timer expires without a provider final, the node skips the incomplete request and requires
  a new speech start. Repeat the entire sentence, including any correction. When the recognizer
  fails, only complete Live readings are eligible immediately. An unfinished tail waits for its
  own final. A buffered fallback cannot answer a pending card or request a job stop. Repeat your
  response after checking the card. A spoken approval must still match the proposal identifier
  and digest from the start of speech. App and widget confirmations and question replies must
  match the prompt present at speech start, or at the first words if no start signal is available.
  If the prompt changed, check the current question and answer again. A queued choice is checked
  again against the conversation before recording. When several speech starts arrive before
  any words, the gateway skips ambiguous answers. Wait for the prompt and speak again. If the
  problem continues, start a new voice session. These checks cannot detect a provider that
  reports a wrong word as final.
- For a direct spoken widget action, the [resolver](../apps/runtime/src/widget-voice-action.ts)
  checks the focused widget's offered labels. A recognized withdrawal or an unresolved choice
  ends the request without invoking the widget, asking for approval or handing it to the agent.
  Ask again with one choice. A clear correction such as “Xem theo tuần, à không, xem theo tháng”
  selects the month. An unrelated question can still reach the agent.
- A Gemini Live input fragment or dedicated reading (including carried words) may contain up to
  8,000 UTF-16 code units. If either exceeds this limit, the ordinary voice gateway sends
  `denied` with `VOICE_INPUT_TOO_LONG` and closes the session. Reopen voice and use a shorter
  request. Never retry a prefix or switch to the other reading of the same audio. A photo-only
  session keeps its existing `VOICE_PHOTO_UNAVAILABLE` refusal and leaves the preview unchanged.
- To watch the work behind a spoken reply in Chat, send `progressVersion: 1` and `conversationId` in the
  `/voice` auth frame. When `ready` echoes the version, [voice-progress](../packages/contracts/src/voice.ts)
  frames carry the conversation ID, the stored user message ID as `turnId` and one display event.
  If the speaker changes the destination of an explicit website request before dispatch, Clark acknowledges
  the change aloud. With `progressRevisions: true` in auth, `revised` clears the draft for the same turn.
  Otherwise the node sends `end` then `begin`. Refresh Chat to show the correction. Once the action has
  started, Clark cannot retract it and asks for a fresh request.
  `begin` follows acceptance. Text and reasoning deltas and tool starts and ends follow in order when available.
  `end` names the stored assistant message if there is one. Refresh the timeline then and discard transient
  activity on disconnect. Never replay a tool, act on a progress frame or send its contents to speech.
  Voice captions and playback omit command receipts and model notes. Chat retains the details.
- If the provider advertises `supportsPreview`, first save `voice.voiceName`. Send only
  `{ type: "auth", token, voicePreview: { version: 1, voiceName: "Kore" } }` to `/voice` on a separate
  socket, with the saved name or `null` for the provider default. The node needs the voice slot to be free.
  It reads a fixed phrase and sends one complete mono PCM16 sample at 24 kHz (eight seconds maximum)
  and closes, or sends `denied`. Never capture or send microphone audio for preview. Closing the socket
  cancels a pending sample. Preview adds no messages. The next voice session uses the saved voice for all replies.
- To report playback, send `playbackVersion: 1` in the `/voice` auth frame. When `ready` advertises the same version,
  count every binary output frame on that socket, starting
  at one. Once no output remains to decode or play, send `{ type: "playback-drained", version: 1, through: count }`.
  **Mute replies** stops local playback, discards pending sound and keeps counting discarded frames.
  A drain only reports an empty queue. The microphone and captions remain independent.
  Turning sound back on only plays new frames. The voice view remembers the choice in the same window.
  Keep counting across interruptions. Drop queued sound on `playback-interrupted`, including late decodes.
  A provider switching to listening can precede the last audible sample. Only a matching count clears the queue
  on the node. This report cannot answer a pending question or stop a task. For older pages the node estimates
  playback from the duration of the audio it sent.
- When `ready` carries `trayVersion: 1`, send [`{ type: "tray", version: 1, items }`](../packages/contracts/src/context-tray.ts)
  whenever the number of things in the context tray changes. The node uses the count only to tell “remove the second
  picture” about the tray from ordinary words. An intent carries `trayNumbered: true` when the place was said as the
  number drawn on the thing, “picture 2”. On a session opened with `attachmentSelection`, add `attachmentIds`:
  they replace the files the next request takes. An ordinary microphone never gains a file this way. A typed message
  and `POST /app-intents` carry the same count as `trayItems`.
- `tray.remove` names one thing in `trayPosition` or several in `trayPositions`, where a number below zero counts from the
  end. With `trayExcept` those are the ones that stay, and every other `item` or `picture` goes. A client takes out all it
  names or, when one is not there, nothing. A client that reads only `trayPosition` finds no place in such an intent and
  must ask which thing is meant.
- To check a code name in one selected project, include [`projectSelection`](../packages/contracts/src/composer-references.ts)
  in the local `/voice` auth frame with `version: 1`, the same `conversationId`, `projectId`, the exact indexed
  `label` and a fresh UUID `revision` for this selection. Omit attachment and website offers. Require
  `projectSelectionVersion: 1` in `ready` before capturing audio. The host checks local authority and read
  permission and pins local Git branch tips. A pause alone cannot complete the request.
  On `check-voice-project`, echo `requestId` and `revision` in `voice-project-current` with `current: true` only
  for the first check of the same live selection. Otherwise return false. A changed conversation, expired
  selection (two minutes), missing reply or mismatched revision invalidates the lookup. Handle
  `VOICE_PROJECT_UNAVAILABLE` without opening a regular microphone. Only the spelling question can be
  answered in that session. The accepted message contains the spoken text and a project reference with the pinned commit in its `note` when resolved. Draft
  text and the list of branch tips stay local to their respective owners.
  A separate [Pi edit request](voice-live-provider.md#give-pi-a-separate-instruction) immediately following
  the answer can produce an interactive [task](../packages/contracts/src/tasks.ts) with `symbolEdit.version`
  set to 1. Only the host derives this origin. It binds the instruction, original selection and option ids,
  case-sensitive symbol and relative path, target commit, local project identity and original checkout branch
  and commit. The selection permits at most one task. Clients cannot supply a path or submit this origin to start work.
- On the welcome screen, **Edit a photo**, a drop or a paste opens a private draft, a PNG, a JPEG or a still WebP. Up to four images and
  their edits stay in this window through setup. This tray never attaches images or opens the microphone.
  Export copies before removing drafts, reloading or closing the window.
- A picture picked on this device has an edit button in the composer: a PNG, a JPEG or a still WebP, on the node or still
  waiting in the browser. A picture of another kind, such as HEIC, AVIF, TIFF or an animated WebP, is refused with the
  kinds to save it as. With one such photo on the node and no other references,
  type “Edit this photo” to open the same preview. A typed “Brighten this photo and remove the trash can”
  opens it too and is carried out there, exactly as the same words spoken to **Adjust by voice**; it is not
  sent as a message. A command has to name the photo or image. Without that, as in “Increase contrast” beside a
  screenshot, or with a file that is not a picture attached, the words are a message to Clark. With more than one
  photo, choose one explicitly. In a signed-in browser a picked file waits there until you press Upload. A command typed
  before that stays in the box and says so.
  Brightness, contrast, saturation, the square crop and the rectangle measured in original
  pixels stay in this client. **Crop square** keeps the pixels outside it: **Undo the crop** brings them back without
  taking back what was done since. Undo and redo apply to that attachment while it stays in this draft. Export
  a separate PNG before sending, removing the file or reloading. Sending still uses the original. To send
  the edited copy, attach it separately, or mark a part and press **Attach only this area**: it becomes a PNG of its own
  (a JPEG where the PNG would be over 25 MiB, as for the exported copy of a large photo) beside the original, and its chip says what it was cut from. The original still goes with the message until it is
  removed. Any picture may be up to 25 MiB, so an edited copy can always be
  opened again. A still 8-bit PNG, noninterlaced, in sRGB or without a color profile and without EXIF, of up to 8,192 pixels per
  side and 16,777,216 pixels in all, is edited in its own pixels. Every other still PNG, a JPEG and a WebP are read as the
  browser shows them and scaled down to those pixel limits; the panel says when it was made smaller. A PNG that says it has
  more than four times that many pixels, a cut-off file and an animation are refused.
  Desktop export requires a new filename and a filesystem that supports hard links. An older desktop
  bridge or a destination without that support refuses the save. Browser downloads follow browser settings.
- **Remove an object** uses an on-device fill for both private drafts and attached photos. Draw a tight rectangle or enter its
  coordinates, leaving some background outside. **Create preview** starts a local worker that fills the
  rectangle with surrounding colors. It works best on plain backgrounds and cannot identify objects
  automatically. No image leaves the device during the edit and there is no charge. Each photo
  keeps the result separate, tied to the original file digest, the input revision, its adjustments,
  the rectangle and the input and output pixel digests. Keep editing or reopen the same draft to
  compare. **Use this version** adopts the result from that input. Undo restores the edit that was open
  when you adopted it. **Discard result** leaves it unchanged. Stop or a 30-second timeout ends local
  processing without retry. Dismiss an unconfirmed result before starting a new request. Mark up to
  1,048,576 pixels per fill. A photo retains up to eight fills and 16 MiB of patches across undo and redo.
  If full, export and open a copy to continue without losing the current history.
- **Remove with an image service** is a second choice in the same place, for attached photos whose background is
  too complex for the on-device fill. It needs a key saved in Settings → AI & Routing → Photo edits. Without one, everything
  on the device still works and the panel says what is missing. Before the first send it names the picture and
  version, the service, what leaves this machine with its size in pixels and bytes, and the listed price, or says the price is unknown. **Allow and
  send** records that once for this service; later edits are one press. The key and the permission can be removed
  in Settings. The edited version and a mask of the marked area leave; the file name, your words and the conversation
  do not. The service takes PNG, so of a JPEG, a WebP or a PNG only the browser can read, the client makes a PNG copy of the
  picture as it shows it. Of a cropped photo only what it shows leaves. Of a photo larger than the service takes, mark the object
  first: only the part around it leaves. Every send, also after the permission, says which of these it is. The copy is made before the question is
  asked, and exactly those bytes are sent: when the photo or the marked area changed in between, nothing is sent and the
  panel says so. Only the marked area of what comes back is used. The version it was made from stays as it is and the
  original file never changes.
  You can keep editing, close the editor or start other work meanwhile. A result that arrives later is its own
  version, made from the one that was sent. Compare it, then **Use this version** or **Discard result**. Undo brings back the
  edit that was open before, and refunds nothing. Results are kept on the node until discarded: after a reload or a
  restart, the photo is listed above the message box until you export or drop it. With the same photo open on two
  screens, each keeps its own edits. When one discards a result the other is using, the other says that only it still has it.
  An answer that never arrives leaves the outcome unknown. Clark asks the service again by the service's own
  request id when there is one, and never sends the edit again by itself. **Send again** is your decision and says it
  may charge again. The [routes](#photo-edits-through-an-image-service) are the same for every service.
- **Adjust by voice** is available only for attached photos. It listens for one instruction on the visible revision. Try
  “Brighten this photo”, “Reduce contrast by 20”, “Set brightness to 20”, “Make it black and white”, “Crop it square”, “Show
  original”, “Show edits”, “Undo” or “Redo”. One sentence may ask for up to four changes: “a bit brighter, more contrast,
  then crop it square”. They are one step to undo. A sentence with a part that was not understood changes nothing.
  Ordinary wording works in both languages, and Vietnamese may be typed without marks: “make this picture a bit lighter”,
  “ảnh hơi tối, làm sáng lên chút”. The default step is 10, “a little” is 5 and “a lot” is 20. A question about the
  photo, or a request about the background or another part of a page, is not a photo command. Sliders stay within −100 to 100. A value
  beyond that is set to the nearest end, and the answer says the value that was really set. “Brighten this photo and remove the trash can”
  brightens the current edit and opens selection.
  “Remove the object” opens selection alone. Neither starts processing or adopts a result. An
  unsupported instruction asks for clarification. The same sentence typed in the composer, or asked of Clark in the
  conversation, becomes the same typed edits. Clark carries them out with the app action `photo.edit` (`photoEdits`) on the
  photo that is open, attached or just sent. Stopping the mic leaves the preview and background work in place.
  The only fields of this `/voice` auth frame are `type`, `token` and `photoEdit: { version: 1, revision }`
  with a fresh UUID. The speech provider receives microphone audio. No picture, prompt history,
  file selection or conversation ID accompanies it. Require `photoEditVersion: 1` and `willRecord: false`
  in `ready` before capture. The node sends at most one `{ type: "photo-edit", version: 1, revision, edit }`
  and closes without recording a conversation turn. To receive selection suggestions, wait for
  `photoRemovalVersion: 1` in `ready` and send `{ type: "photo-removal", version: 1, revision }` once
  before audio with the same revision. Without mutual support the result stays `clarify`.
  For everything one sentence asked for, wait for `photoEditsVersion: 2` in `ready` and send
  `{ type: "photo-edits", version: 2, revision }` in its place. The answer is then
  `{ type: "photo-edit", version: 2, revision, edits }` with one to four of `adjust` (a step), `set` (a value), `crop` and, last,
  `select-removal`; or one of `undo`, `redo`, `before`, `after` and `clarify`. A client that does not ask gets one version 1 edit as
  before, and `clarify` for a sentence version 1 has no words for: never a part of it.
  See [the schema](../packages/contracts/src/voice.ts).
  Apply only while the matching preview is still listening. A manual adjustment, closing or hiding the
  preview, a disconnect or a 30-second timeout ends the request. There is no automatic retry, tool call or export.
- A person can explicitly choose files for one spoken request. Send `attachmentSelection: { version: 1, attachmentIds }`
  with the conversation id in the `/voice` auth frame. Use one to eight distinct uploaded ids in display order.
  The composer previews picked, dropped or pasted images locally while uploading the originals. With two or more
  files, use the arrows to move a file earlier or later, or remove it. Both typed messages and **Ask by voice** use
  the order shown when sending. Moving files does not upload them again.
  Before sending audio, require `attachmentSelectionVersion: 1` in `ready`. The ordinary microphone sends no selection.
  Direct commands, widget actions, answers to pending questions or approvals and partial transcripts leave it pending.
  The first agent request reserves the files. The node rechecks ownership, conversation, metadata and content digest
  within two minutes of authentication. Invalid selections end the session without a text-only retry.
  Clear only the ids in a matching `{ type: "attachments-used", attachmentIds }` receipt after the user message is stored.
  The receipt confirms storage only. Closing before acceptance leaves the files in the composer. Keep typed drafts separate.
- With two or more ready files, **Choose while speaking** lets you press each file in the desired order.
  Press a selected file again to remove it. Hovering or moving focus changes nothing. The remaining files
  stay in the composer. A pending command or task approval in this conversation blocks this mode.
  The node checks before starting and again before using the files. Choosing files never decides an approval.
  Set `attachmentPickVersion: 1` alongside the candidate selection in `auth` and require both versions in
  `ready` before starting the mic. Send each `attachment-pick` with `version: 1`, consecutive `sequence`
  from 1 through 64, `attachmentId`, `selected`, `since` and `through`. Count 16 kHz PCM samples sent on
  this socket. Use the last count delivered before the button event for `since`. Send a sequence marker
  to the capture worklet. When it echoes on the same port as microphone chunks, send the pick with the
  current count in `through`. This covers audio already queued when the button was pressed. The node
  checks the count and bounds the press from `since` through the end of the chunk following the echo. For every press, including deselection, that whole range must fit inside the first speech
  interval the active recognition provider reports. The node compares input sample positions, so a late
  transcript cannot extend this interval. Speech boundaries provide no word or sentence timestamps.
  Both elapsed time and audio since the first press are limited to 15 seconds within the original two minutes.
  A pause alone cannot close the request. If the final transcript arrives first, the node waits up to four
  seconds for the speech boundaries. Once it has the transcript and both boundaries, it sends
  `freeze-attachment-picks`. Automatically echo the version, sequence and ordered ids as
  `attachment-picks-frozen` within four seconds only if they match exactly. Only `attachments-used` confirms storage.
  Missing or ambiguous timing, a press that crosses a boundary, a competing message, a pending interaction
  or an empty or inconsistent selection cancels the request with `VOICE_ATTACHMENTS_UNAVAILABLE`.
  Ending, muting or losing the connection before agreement also cancels it. The node never retries with
  text alone. Resolve any pending approval, then try again with the files still in the composer.
- To correct the destination after a spoken PNG selection, wait for the reply and say, for example, “Add those
  same images to the Atlas README.” This works once, on the next utterance of the same connection, within the
  original two minutes. The node checks the latest user message, ordered references and bytes again. It cannot
  reuse the selection while an interaction or approval is pending, after another user message or if a README
  task already exists for the first request. An accepted correction stores the same references on the new
  message without a second `attachments-used` receipt. If the selection is unavailable, check the earlier
  request before selecting again.
- For a README draft, name one indexed local Git project and its README in the same typed or spoken request as the
  [selection](../apps/runtime/src/selected-images.ts). Attach one to eight distinct, nonblank static PNGs in the
  desired order, totaling at most 8 MiB. Only the host sets the optional
  [`TaskRecord.origin.readmeImages`](../packages/contracts/src/tasks.ts) on an `interactive` task. Version 1 binds
  the message and project to the repository, branch, HEAD, selection digest and count. The ordered attachment
  references stay on the message. This metadata grants no write permission.
  For the local owner, a direct request such as “Add these screenshots to the Atlas README” uses the
  [accepted message](../apps/runtime/src/readme-images-turn.ts) before model routing on both message endpoints
  and in voice. Clark checks read permission and verifies the selection, Git checkout and destination again
  before queuing the isolated draft. The task still requires local write permission. No chat model is needed
  for this route. Voice still requires a recognizer. Wait for the task report to confirm the edit.
  A draft that failed or was stopped is reported with a `task-summary-card` too: `outcome` is `failed` or `cancelled`,
  `evidence` is `not-verified`, there is no `readmeReview`, and `summary` says why, that the original is unchanged and
  what to do next. When the host cannot tell whether the edit landed, `outcome` is `not-verified`.
  A write approval cannot restore revoked read access. If the target is unclear, say the project name before
  “README” or use “the README for Atlas”, substituting the exact project name.
- For a [public website capture](browser-computer-use.md#check-a-public-project-homepage), the host’s
  [summary card](../packages/contracts/src/surfaces.ts) carries `websitePreview` for one image or `websiteShots`
  for a verified pair. Read the two `{ slot, preview }` entries in array order. The initial pair starts with
  `overview` (homepage), then `section` (guide). A retake can return them in reverse order. The images have
  distinct digests and expire together.
  The person’s client calls `POST /tasks/{taskId}/website-preview` once per image. Send the unchanged
  `websitePreview` or individual `websiteShots[i].preview` object as the body (`version: 1`, `conversationId`,
  `digest`, `width`, `height`, `expiresAt`). Each response is `image/png` with `Cache-Control: no-store`,
  `403` for a machine surface or `410` for an expired, mismatched or unavailable preview.
  Before uploading attachments, fetch and verify each selected PNG again in the person’s chosen order.
- When the request also named a dashboard, the card carries [`protectedShot`](../packages/contracts/src/surfaces.ts):
  `shotId`, `conversationId`, `target`, `reason`, `headless`, `ways` and `expiresAt`. It says that this shot waits for
  the person. It is not a captured image. A desktop client captures a region with that `shotId`, so the reference
  carries it, and sends `POST /tasks/{taskId}/desktop-shot` with `version: 1`, `conversationId`, `shotId`, the unchanged
  region reference as `ref`, the milliseconds that reference still has on the desktop's own clock as `remainingMs`, and
  the PNG as `contentBase64` (at most 8 MiB). The node counts that time down from when the picture first came and never
  compares the two computers' time of day. The
  [host](../apps/runtime/src/desktop-shot.ts) answers `200` with a separate preview `card`. Sending the same picture
  again returns the same card. Refusals: `400 INVALID_SCHEMA`, `403 CAPTURE_NOT_ALLOWED`, `403 PERSON_ONLY` for a
  machine surface, `409` `SHOT_MISMATCH`, `CAPTURE_CHANGED`, `SHOT_TAKEN` or `SHOT_BUSY`, `410` `SHOT_NOT_WAITING` or
  `CAPTURE_EXPIRED`, and `422 CAPTURE_REFUSED` for a blank or repeated picture.
  `SHOT_TAKEN` also means that the terminal review shared a picture for this shot first.
- For a numbered retake, send the person’s request and [`websiteReview`](../packages/contracts/src/website-review.ts)
  on `/messages` or `/messages/stream`. Omit attachments and references. Only one preview may be visible,
  with both images ready. Include `version: 1`, `taskId`, `cardId`, `conversationId` and a fresh `revision`
  for this view. List both `{ slot, digest }` entries in `shots` in display order. The number refers to that
  order, including any swap. If the pair is missing or stale, the host asks for clarification.
- For “Retry the dashboard screenshot”, send the same `websiteReview` with the original live public pair.
  The original request must have included the dashboard. A busy terminal or an unshared review permits
  one retry before expiry. The [host](../apps/runtime/src/dashboard-review.ts) rechecks access and asks
  the local operator again. A client cannot approve capture or replace an already shared preview.
- For [voice](../apps/runtime/src/voice-session.ts), send the same `websiteReview` in the `/voice` auth frame
  without `attachmentSelection`. Require `websiteReviewVersion: 1` in `ready` before sending audio. Only the first
  utterance can use the pair. On `freeze-website-review`, reply within two seconds with
  `{ type: "website-review-current", requestId, current }`. Echo the request ID and set `current` to `true` only if
  the same pair stayed visible and unchanged. The reply cannot substitute another pair.
- To edit the selection locally, a person’s page may also offer `websiteEdit` with `version: 1` and an opaque
  `revision` in the same auth frame. Use the revision of the visible `websiteReview` pair. With one image left,
  omit the pair and offer only Undo. Enable spoken edits only with `websiteEditVersion: 1` in `ready`. Otherwise
  use the preview buttons and keep ordinary voice and supported retakes available.
  Pending questions and approvals take precedence. Only the first utterance can target a preview.
- On `freeze-website-edit`, return `{ type: "website-edit-current", requestId, current }` within two seconds.
  Confirm only an unchanged, visible, editable selection. Check it again on the matching
  [`apply-website-edit`](../packages/contracts/src/website-review.ts) with the same request ID and revision.
  Apply at most one of `swap`, `omit-first`, `omit-second` or `undo` within two seconds of confirmation. Reply with
  `{ type: "website-edit-result", requestId, applied }`. Without a matching receipt the outcome is uncertain.
  Never replay an edit. Edits and retakes consume the same opportunity. A typed edit stays in the composer
  client and uses the same local action as a button. Neither route grants capture, storage or sharing access.
- The [host](../apps/runtime/src/website-capture-task.ts) checks both digests and rechecks read and capture
  permissions for the source and the retake. The review grants no access. Retries cannot create a second
  retake task for the same source card. On success, use the new card’s task ID for both previews. The other
  PNG, display order and original expiry stay unchanged.
- A host task result can carry one [Git observation](../packages/contracts/src/surfaces.ts) per repository in
  `task-summary-card.gitObservations`. Image drafts keep their original card. Request
  `POST /tasks/{taskId}/readme-review?includeGitObservation=1` with the existing review reference to
  receive `gitObservation` on a stale review when available. Without that option the response stays
  unchanged. Send one unchanged observation from either source to the person-only
  `POST /tasks/{taskId}/diff-status`. It pins the conversation, local run, admitted task revision, repository
  identity, base, HEAD, diff digest and observation time. Extra fields return `400`. Requests marked
  `cli-api`, `mcp` or `relay` get `403`. The response uses `Cache-Control: no-store`.
  `current` and `stale` include the observed `headSha`, `digest` and `observedAt`. A new commit or changed
  staged, unstaged or untracked content can invalidate the comparison. A lost binding, changed permissions
  or incomplete read returns only `unavailable`. Never infer approval, test success or permission to merge.
  An image draft offers the comparison after the README review reports a change. A local coding automation
  can provide the same comparison only if its worker ran and recorded evidence. This does not enable a
  runner or remove the [fresh-node scheduling limitation](https://github.com/digitopvn/clarkcant/issues/857).
- On a successful local Pi edit of a selected file, or a successful run of an installed coding agent,
  `POST /tasks/{taskId}/diff-status?includeSelectedPatch=1` can return `canPreviewPatch: true`. Omitting the query keeps the original response. Only on request,
  send `{version: 1, binding, headSha, digest}` to the person-only `POST /tasks/{taskId}/selected-patch`.
  Use the original card's Git observation as `binding` and the HEAD and digest from the latest comparison.
  The host resolves the file and rechecks access and Git. A path or other extra field returns `400`.
  The response uses `no-store`. Only `available` includes `headSha`, `digest`, `observedAt` and a complete
  UTF-8 `patch` against the admitted base (up to 32 KiB). The copy must have one unstaged modification
  at the base or a clean commit changing only that file. For a coding agent's run the patch covers every file it
  changed, new ones included. Compare again on `changed`. Missing access,
  incomplete reads or unsupported changes return `unavailable`. Neither failure returns any patch text.
  Where it can be told, an `unavailable` patch carries `why`: `too-large`, `not-text`, `staged` (what is staged differs
  from the files) or `repository` (another Git repository lies in the copy). `diff-status` says `why: "repository"` too.
- For a successful run of an installed coding agent, `diff-status?includeChanges=1` can return `canBringIn: true`. Omitting
  the query keeps the original response. Three person-only routes then take the [same Git observation](../packages/contracts/src/coding-agent-changes.ts)
  as `binding`; requests marked `cli-api`, `mcp` or `relay` get `403 PERSON_ONLY`, and extra fields return `400`.
  - `POST /tasks/{taskId}/changes` with `{version: 2, binding}` writes nothing. `available` lists every changed file with
    how it fits the project folder now (`ready`, `merged`, `same`, `conflict` or `unsupported`), the project, the branch
    that is checked out, `headSha`, `digest`, and how many files were put in before (`brought`). An `unsupported` file
    carries `why` (`repository`, `link`, `too-large`, `name` or `in-the-way`), and a file that only got a new name carries
    `renamedFrom` on the new path and `renamedTo` on the old one.
    Version 2 also returns `destination` with the opaque `repositoryId`, the full branch `ref` (null for detached HEAD)
    and destination `headSha`. Echo it unchanged. Version 1 reads keep their original shape. An unbound version 1
    apply returns `changed` without writing. Repeat the preview with version 2 before applying.
  - `POST /tasks/{taskId}/changes/bring` with `{version: 2, binding, headSha, digest, destination, files?}` puts exactly that revision into
    the project's working folder, or only the named `files`, uncommitted. `conflict` names the files in the way and means that
    nothing was written, as does every other answer but `done`. Ask for the list again on `changed`.
  - `POST /tasks/{taskId}/changes/take-out` with `{version: 1, binding}` takes out what was put in from that copy. `left` names
    the files the person has changed since, which stay as they are.
    The server checks the stored destination again before undoing. If the checkout has changed or an older receipt
    does not identify a destination, it returns `changed` and keeps the files. Return to the original branch and
    commit before retrying. For an older receipt without a destination, inspect and undo the edits manually.
  A lost answer does not say whether it was written: read `changes` again.
- Add `?includeReview=1` to the preview request. An available patch can then include `canReview: true`
  if the host offers review. Previewing never contacts the model. Only on an explicit request to send, call
  `POST /tasks/{taskId}/review-selected-patch` with the original `binding`, `version: 1` and the displayed
  `headSha` and `digest`. The [host](../apps/runtime/src/selected-patch-review.ts) reads the patch from Git.
  Extra fields, including a path or patch text, return `400`. Machine clients marked `cli-api`, `mcp` or
  `relay` receive `403`. The `200` response uses `no-store`. Only `queued` and `running` include a `workId`
  for `POST /work/{id}/cancel`. Compare again on `changed`. Missing access, an unsupported patch or an
  unavailable reviewer can return `unavailable`. An active review for the task or a full queue returns
  `busy`. On `busy` or a lost response, check `GET /work` and the conversation before requesting a new
  review. Never replay a request. A retained review run returns `409 WORK_NOT_RETRYABLE` on `POST /work/{id}/retry`.
- To check an accepted run after a restart, use `GET /work?includeFinished=1&conversationId=…&finishedWorkId=…`.
  If absent from memory, only a finished background run on this node in that conversation can supplement
  the list. It exposes the public work fields. A missing entry does not confirm that the run ended.
- The host posts `task-summary-card.patchReview` in the original conversation. Treat `findings` as
  untrusted plain text (up to 8,000 UTF-16 code units). `model` names the model or the coding agent that reviewed.
  `tokens` is absent when the reviewer reported no usage. Compare both `headSha` and `digest` from a fresh
  Git check with the reviewed pair. The status from `diff-status` refers to the original edit, which
  may predate the reviewed revision.
- To compare with that review, request `selected-patch?includeReview=1&sinceReview=<workId>` with the
  same body as the current preview. Encode the work ID from the review card (1–128 characters).
  The optional `sinceReview` field on an available preview describes the earlier revision. Both
  `available` and `same` include its `workId`, `headSha` and `digest`. Verify these against the card and
  the outer identifiers against the current check. Only inner `available` includes a plain text
  `patch` (up to 32 KiB) from the reviewed Git text to the current text without surrounding lines.
  `same` means identical Git text. It never renews a stale review. An absent field or inner
  `unavailable` means no comparison. Neither prevents inspection of the outer patch. A changed
  checkout or revoked access during the read withholds both patches.
- Only with that opt-in, outer `restored` returns `headSha`, `digest`, `observedAt` and an available
  `sinceReview` showing the reversal. There is no outer `patch` or `canReview`. This requires a clean
  checkout and selected file bytes matching the base blob exactly. Without a verified reversal a
  clean copy returns `unavailable`. The host limits the whole read to 26 seconds.
- A verified local draft can carry a [review reference](../packages/contracts/src/surfaces.ts) in
  `task-summary-card.readmeReview`. All three [person-only routes](../apps/runtime/src/routes/control.ts) use the
  original task ID and accept exactly that object (`version: 1`, `conversationId`, `runId`, `taskRevision`, `digest`).
  The digest identifies the verified Git diff. Extra fields such as a path return `400 INVALID_SCHEMA`.
  MCP, the WebSocket relay and `clarkcant api` are refused with `403 PERSON_ONLY`.
- `POST /tasks/{taskId}/readme-review` checks the original request, owner, read policy and project, then compares
  the draft checkout with the recorded diff. Only `current` returns `baseSha` and a dated `code-diff-card` with
  changed README lines and ordered PNG paths. Recheck after editing. A changed diff returns `stale`.
  A mismatched reference, missing access or unsupported layout returns `unavailable`.
- A verified image draft can carry two plain text blocks after the host's review card in the same message.
  Expand **README draft location** to see the folder and branch recorded when the draft finished. These
  values remain in the transcript after Undo. They are not proof that the folder still exists or authority
  to open it. Keep separate recovery warnings visible.
- To preview the added images, send the same binding to `POST /tasks/{taskId}/readme-preview`. The
  [no-store response](../packages/contracts/src/surfaces.ts) has `version: 1`. Only `status: "current"` includes
  the recorded diff `digest` and ordered `images`. Each entry has `path`, `alt`, `attachmentId`, `sha256` and
  `sizeBytes`. Read only the authenticated attachment content. Never open the paths or render project HTML.
  Match the ordered paths to the current diff, check the length and SHA-256 of every PNG, then request the
  manifest again. Show the gallery only if both responses match. This is a dated snapshot. Recheck after
  external edits. Close, hiding the page, recheck and Undo all discard the images.
  A stale draft, lost access, missing original checkpoint or unavailable image gives `status: "unavailable"`.
  If verification fails, retire the old diff and check the review again. A fresh text review can still
  work when only the gallery is unavailable.
- Offer Undo only for `current` with `undoAvailable: true`. A draft may still be readable after the original
  branch moves or the original README changes. Restore the original source state and check again before Undo.
  Send the same reference unchanged to
  `POST /tasks/{taskId}/readme-undo`. The host rechecks the draft and applies the current `local-write` policy
  to a separate task. Review grants no approval, commit or merge authority.
  The review and Undo routes can return `undoing` while the task runs or awaits approval.
  Only `undone` confirms that the host restored the README and removed the added PNGs in the draft checkout.
  Check each returned digest against the reference. Only `unavailable` omits it.
- The host allows one Undo task per draft. Repeated requests cannot start another attempt, even after failure.
  If the reply is lost, use **Check README again** to read the result. If the write outcome remains unknown,
  inspect the draft checkout before making further changes.
- Each time the node reads an attachment for a prompt, `read_attachment`, a media view or a download, it checks the
  bytes against the stored size and SHA-256. If the file has changed or disappeared, `GET /attachments/{id}/content`
  returns `410 BLOB_MISSING`. The metadata stays available at `GET /attachments/{id}`. Attach the file again to use it.
- Files can be the whole message: `text` may be empty when `attachmentIds` names at least one available file. The
  message is stored with the files and no text block, no command is read from it, and while a turn is answering it
  waits for its own turn instead of joining or replacing the running one. Empty `text` with no file is
  `400 INVALID_SCHEMA`. `text` itself is still required, as a string.
- Closing the connection to `/messages/stream` does not stop the turn: the answer goes on being written and stored. The
  node sends a caller that has gone no `widget-perform` or `host-control` request.
- On both `/messages` and `/messages/stream`, `attachmentIds` is checked before anything else acts on the message. A
  file that is not available, or an `attachmentIds` that is not a list of ids, is refused with
  `400 ATTACHMENT_NOT_AVAILABLE` on every path: a slash command, a typed app command, or on `/messages` a message sent
  while a turn is answering, whose running turn is left as it was. A host command, slash (`/new`, `/thinking`) or typed
  (such as "open settings" or "stop"), is about the app, not a file, so it is answered by the host even when the
  message carries attachments, and those attachments are not attached to any message. That includes a command the
  host recognises and turns down, such as deleting the conversation while a reply is running: the refusal is the
  answer, and a running turn is left as it was. The one exception is `/background` with a request and attachments:
  its request may be about them and a background run carries only words, so the message is stored with its files and
  answered as a turn, with its text as typed. A bare `/background` gets its usage hint either way. A sentence shaped
  like a command that names none is answered "not understood" without attachments; with attachments it is stored with
  them and answered as a turn. A client tells the two apart from the stream's `done` frame: `resolution: "app-intent"`
  means the host answered a command and no file was attached; anything else means the message was stored with them.
  The bundled composer keeps the file chips for the next message after any command, with a short note that commands
  don't carry files, including a command that is refused or declined. Starting over, by a command or the header's
  button, drops them, so they never ride into the new conversation.
- `/settings` opens the Settings dialog the header's gear opens, and `/settings <tab>` opens it on that tab. A tab is
  named by its id (`experience`, `ai`, `control`, `extensions`, `devices`, `memory`, `developer`), by its label as the
  panel shows it in English or Vietnamese, whole or either side of "&" (`Bộ nhớ`, `giọng nói`, `AI & Routing`,
  `routing`), or by the other words a typed "open settings" command accepts (`model`, `tab ai`, ...); a typed
  "open the Bộ nhớ tab" accepts the same names. The answer carries the host's own `settings.open` or `settings.tab`
  decision as `appIntent` (on `/messages/stream`, in the `done` frame), made by the same app-intent decision a typed
  "open settings" reaches and recorded as the same `app.intent` audit event (`/new` likewise, as `nav.home`). The page
  runs it through its app-intent executor: the same dialog, not a second one and not stacked on another, with the
  conversation and the composer's file chips left as they were and focus returned to the composer when it closes. A
  tab that does not exist opens nothing and is answered with the list of tabs by their labels in the person's
  language. No model is asked.
- `POST /app-intents` with `text` reads `/settings`, `/settings <tab>` and `/new` the same way, so the bundled composer
  sends one typed while a reply is being written there and it opens Settings (or starts over) at once. `/new` does not
  stop that reply: it goes on in the conversation left behind, which `/sessions` reopens, and the decision's
  `readBack` says so, as the bundled composer shows. Any other slash command is answered `none` there, because it is
  answered in the conversation and has to wait for the reply: the bundled composer keeps it in the draft and says so,
  as it does for any slash command typed before the first message has made the conversation.
- On the plain `/messages` route, a message that arrives while a turn is answering is decided there: it joins the running turn (a
  steer), interrupts it, or runs in the background. Its `references` are checked before that decision, so a reference
  that is not available is refused with `400 REFERENCE_NOT_AVAILABLE` and the running turn is left as it was. A
  message with a different origin and a typed message during a spoken turn cannot join the active turn.
  If the original reply ends or is replaced during the routing decision or before a refused steer returns,
  the host skips the message and returns `409 TURN_FAILED`. Check the conversation before resending.
  Attachments and requests to capture an indexed project's website require their own stored message.
  They cannot join the active turn or run in the background. If one of those choices is unavailable, the message
  waits for a turn of its own with its original sender and files. Stop cancels it while it waits. A running turn is interrupted only when the decider chose that, when the
  new message carries references, or when a background run has no worker to take it. A message sent to the background
  lane is recorded in the audit log with its origin.
- A turn that is only being set up — its session still being created, or a model switch still pending — is not
  answering yet. A Stop reaches it, but a new message is not decided against it: the message never stops it, and is
  answered after it the way the next point describes. Two quick messages after a model switch are both answered.
- Every other way a turn starts (the streaming route, an approval's continuation, an answered question, voice) never
  sends a running turn a second prompt. Bare text of the same origin, with no attachments, references, guidance or
  data, can join the active reply unless it is speech or a request to capture a project website. Words the person typed do not
  join a turn that may not change the canvas (a widget's button, an approval's continuation): they wait for a turn of
  their own. When it joins, the
  message response and the stream's `done` event report `resolution: "steered"` with no message ids (`clarkcant ask`
  says so on stderr). Typed words never join a spoken turn. Anything else waits for the running turn to end and then
  becomes a turn of its own, reading its own attachments and references. A waiting message holds its HTTP request (or
  stream) open until its own turn has answered. A Stop, the emergency stop or the node shutting down ends every message
  still waiting, so none of them starts; its reply card says it was stopped before it started and is still saved.
- A widget action is refused with `TURN_IN_PROGRESS` while the conversation's turn is running or being set up; press
  it again when the answer is done. A widget action for the background lane does not wait on the turn.

`machineTurns` is part of the execution policy, which only the person writes: every `/preferences/execution.*` route,
its `/undo` and `POST /autonomy` answer `403 PERSON_ONLY` on MCP, the relay and `clarkcant api`
([which settings are the person's](#mcp)). Undoing `execution.machineTurns` puts back only that choice; it answers
`undone: false` when the last policy write did not change it.

`unisolatedCommands` is part of the same policy, with a preference of its own, `execution.unisolatedCommands`, and the
same access and undo. It is what the owner says about a command on a machine that cannot keep it inside its project
([how far a process can go](system-architecture.md#74-autonomy-execution-policy-host-preflight-guardrail-and-secret-broker)):
`ask`, the default, asks about each one in every mode; `run` lets the mode and the rules decide as they do for an
isolated command. It changes nothing where isolation works, and never covers a command that asked to read other
folders or to run on the whole machine.

The owner can give the same answer together with a yes. An approval that exists only for this reason has an
`operationDigest` that begins with `sha256:isolation-question:`, and both decide routes (`POST
/conversations/{id}/approvals/{approvalId}/decide` and `POST /tasks/{taskId}/approvals/{approvalId}/decide`) take
`"standing": "unisolated-commands"` beside `"decision": "granted"` for it. Any other approval, or a denial, answers `409
STANDING_NOT_OFFERED` and decides nothing; a request marked by a machine surface answers `403 PERSON_ONLY`. The task route
answers `waitsItsTurn: true` when the task was allowed and starts once the task that uses the same executor has ended.

A denial may carry `"note"`, the person's reason (at most 500 characters), which reaches the model in the turn that
follows. An answered approval a model's turn asked for starts that turn. `POST /credentials` with the `requestId` of an
open credential card answers `resumed: true` when it started one. A message that was not sent for its data class can be
sent again on the model its recovery card names with `POST /conversations/{id}/messages/{messageId}/retry-with-model`
and `{"provider", "id"}`; it answers `409` with `RETRY_NOT_OFFERED`, `RETRY_SUPERSEDED`, `RETRY_MODEL_CHANGED` or
`TURN_RUNNING`. That route is the person's: only the page's composer mark is taken, and anything else answers `403
PERSON_ONLY`. A decision answers as soon as the operation has; the turn that follows arrives in the conversation, and no
such turn starts while an emergency stop holds. The inbox lists an open credential card as a waiting item of kind `credential-request`.

A `channel` turn is different from the machine surfaces: its sender is someone on an external channel, not a holder of
this node's token, and what the turn may do depends on who that is. The node decides it from the principal the
sender's account maps to, never from a display name or anything the message says:

- **Owner.** The owner's own account, or any external account linked to the owner's principal, acts as the owner: the
  turn gets the owner's context and is decided by the one execution policy like any other turn, with no extra prompt.
- **Participant.** Anyone else. The turn gets none of the owner's memory, personal or project instructions, screen
  context or the machine's context files, and runs on a model session of its own (a session that served the owner is
  never reused for it). The host tells the model the sender is not the owner. Conversation (the reply to the same
  thread, a view or a question put in it) stays autonomous; any other tool call runs only when a standing grant on the binding covers that tool
  (`grantRefs`, each `tool:<name>`) or the owner approved that exact call. Otherwise the call is held, nothing runs,
  and the owner is asked on an approval card in the conversation; approving it carries on as the participant's turn and
  lets that one call through once. Deciding an approval is never opened to a participant. Clark's answer after an
  approved call goes back to the chat it was asked in; the approval card says so.

A grant covers a tool and not its arguments, so only tools that read one fixed listing can be granted
(`list_automations`, `list_peers`, `list_work`, `search_directory`). A grant on any other tool is refused when the
binding is written and covers nothing if it is already stored.

What a participant's turn leaves on screen keeps that sender's standing when the owner acts on it. Answering its
question, approving its card or pressing its `agent` button starts a participant's turn again, not an owner's. The
reply carries `participantBindingId`, set only by the node. A participant's turn cannot show a form, a button that
calls a capability or runs a workflow, or a view of a dataset this node keeps, and is not told which datasets exist.
In the owner's later turns, what a participant said and was answered is labelled as not the owner's instruction.

The default binding audience admits everyone in the bound space; the rules above are what keep that safe. Such a user
message also carries `authorPrincipalId` (the principal the channel's sender maps to, so the
transcript can tell several speakers apart) and, when it answers a message of this conversation, `inReplyToMessageId`.
Both are optional, set only by the node, and absent on every other message. No provider ships in this build and no
HTTP route accepts channel deliveries yet; the substrate is described in
[system-architecture.md](system-architecture.md) (§7.3, "External messaging channels").

### Which model answered: the model note

Each model turn ends with a host `system-card` whose `subject` is `"connection"`: the note that records which model
answered. Its `fields` are rows to read, worded in the owner's language when they are written. The same facts are on
the card as data, so a client never has to read a row's label:
`modelNote: { "version": 1, "elapsedMs": <integer ≥ 0>, "fallback"?: { "from": "<provider/model>" } }`.
`elapsedMs` is how long the model took, the same figure the time row shows. `fallback` is there only when a fallback
model answered instead of the one the person chose, and `from` names the chosen one. A card written before the field
existed has no `modelNote`. A client that meets one without it, with a version it does not know, or with a note it
cannot read, falls back on the rows.

### Conversation deletion

The person's text command “delete this conversation” and spoken equivalent resolve to the same `conversation.delete`
intent as the REST capability. `POST /conversations/{id}/delete` accepts `{}`. Current execution policy decides whether
to execute, ask or deny: autonomous mode honours the person's explicit instruction; guarded/ask mode or an ask rule
may return `202` with `{ deleted: false, decision: { kind: "needs-confirmation", intent, readBack, confirmationToken } }`.
Answer through person-owned `POST /app-intents/confirm` with the token and `decision: "granted" | "denied"`. A granted
decision carries `intent.deletionPermit`; send it to the original delete route. It is principal/target bound, expires
after two minutes and is spent once in the deletion transaction. A denial consumes the question without deleting.
Policy is checked again; a new refusal still wins over an earlier approval.

`200` reports `{ deleted: true, conversationId, attachments, artifacts, pendingFiles, readBack }`. `409` with
`{ deleted: false, decision: { kind: "refused", say } }` explains what was kept and what to do next. Unfinished,
paused or uncertain tasks, running turns, background work and widget actions still settling refuse deletion. Foreign
keys stay enabled; conversation-owned rows, attachments, all widget artifacts (including never-attached finalized
files), grants and cleanup jobs commit together. Physical files are removed only after commit; shared bytes stay.
Locked files remain queued for startup/periodic cleanup, and `pendingFiles` says how many are still waiting.

The model's own session files for the conversation go the same way, with their rows and what was indexed from them. A
file from before the node noted whose it was is recognised by the messages it answers; one that matches no conversation,
or two, stays.

There is no Undo copy: deletion releases retained files and quota. Saved memory, independent resources
and append-only audit/replication history remain. The client starts a fresh conversation only after success. A lost
network reply means the result is unknown, so reload before retrying. MCP, the WebSocket relay and `clarkcant api`
refuse the delete route and confirmation with `403 PERSON_ONLY`; agent app intents cannot delete either.

### Photo edits through an image service

One typed request, `ImageEditRequest` in [image-edits.ts](../packages/contracts/src/image-edits.ts), whoever asked for
it. It names the attached original and the edited version by digest, the marked region, the ordered steps that made
that version and the size expected back, so nothing that happens later can point it at another picture. The input is always
a PNG. `source.copy.from` says that it is a copy the client made of a picture it shows, and what kind of file the original
is; `part` says which pixels of that version it holds when it is not all of them, and the marked region lies within it. The node
reads the original's own kind and size, turned as its EXIF says and scaled as the client does, and compares both with the
request and with the PNG it was given. When anything differs it sends nothing and answers `409 IMAGE_EDIT_SOURCE_MISMATCH`. The
copy, the part and the original's kind stay in the edit's record. The service
sits behind [`ImageEditProvider`](../apps/runtime/src/image-edits/provider.ts); the one adapter so far is
[FLUX Erase by Black Forest Labs](../apps/runtime/src/image-edits/bfl-erase.ts). It has been tested against a local
stand-in, not yet against the paid service.

| Method | Path | Body and answer |
|---|---|---|
| GET | `/image-edits/provider` | `{ offer, keySaved, allowed, refused }`. `offer` holds the service, what it is sent, its price and its size limit. Never the key. With `?copies=1` also `copies: true` on a node that takes a copy and a part; without it, send neither |
| PUT, DELETE | `/image-edits/key` | `{ provider, value }` to save. A host-owned secret that only that service's adapter reads. **Person-only** |
| POST | `/image-edits` | `ImageEditRequest` — `202 { edit }`, or `200 { edit }` for a `requestId` sent before, which is not sent again. **Person-only** |
| GET | `/image-edits?conversation=&attachment=` | `{ edits }`, newest first. Without `copies=1`, those with a copy, a part, a crop or saturation are left out, since an older client cannot read them |
| GET | `/image-edits/{requestId}` | `{ edit }`: input, region, steps, state, charge and the service's own id |
| GET | `/image-edits/{requestId}/result` | The finished PNG, checked against its digest |
| POST | `/image-edits/{requestId}/check` | Asks what became of an unknown outcome and never sends. **Person-only** |
| POST | `/image-edits/{requestId}/decision` | `{ decision: "adopted" \| "exported" \| "discarded" \| "open" }`. **Person-only** |

Permission is the preference `images.editProvider`, `{ provider, boundary }`, which only a person can write. A service
that starts sending something else publishes a new `boundary`, and the old permission no longer covers it. The
execution policy still applies: an edit is a `financial` effect that also leaves the machine, and a prohibition refuses it.

An edit is written down with its effect before anything leaves, and is `submitting`, `running`, `ready`, `failed` or
`unknown`. A second edit of the same picture waits for the first to end. An edit whose outcome is unknown is sent again
only under a new `requestId` with `retryOf`, and once: a second repeat of the same edit is refused. After a
restart the node asks about accepted edits by the service's id, and calls one it was still sending `unknown`. A result of another size or type is refused, though the service may have
charged for it.

### Saved tools

A saved tool is a mini-app's layout, wiring and typed inputs without the data it showed, kept so a person can open it on
other data. Bodies and answers are the schemas in [saved-tools.ts](../packages/contracts/src/saved-tools.ts); the exported
file is [saved-tool-file.ts](../packages/contracts/src/saved-tool-file.ts). Every tool belongs to the node's owner.

| Method | Path | Body and answer |
|---|---|---|
| GET | `/saved-tools` · `/saved-tools/{id}?version=` | `{ tools }`, or one tool with its versions and whether this node can draw it |
| POST | `/saved-tools/draft` | `{ instanceId }` — what saving that mini-app would keep and leave out; `contents` lists its code, diff, tree, diagram and document parts; stores nothing |
| POST | `/saved-tools` | Save it. A part in `contents` is left out unless `keepContent` names it; then what it shows is kept on this node. `409 SAVED_TOOL_WORDS_REPEAT_DATA` until every word that repeats a data value is changed or kept by name |
| POST | `/saved-tools/{id}/versions` · `/restore` · `/undo` | Each adds a version and changes none. `expectedVersion` is required; `409 SAVED_TOOL_CHANGED` when it is no longer the newest |
| GET | `/saved-tools/{id}/diff?from=&to=` | What changed between two versions |
| POST | `/saved-tools/{id}/preview` | `{ sources, bindings?, words?, allow? }` — which column fills which field, example values, and what is still open; stores nothing. When it cannot open, `reasons` says why as data ([`SavedToolReason`](../packages/contracts/src/saved-tools.ts)) for the client to put in the person's language; `problems` is English text for developers |
| POST | `/saved-tools/{id}/open` · `/variant` | Open it as a new view in a conversation (once per `requestId`), or save the fit as a tool of its own without the data. `409 SAVED_TOOL_NOT_READY` while a question is open |
| POST | `/saved-tools/{id}/clone` · `/undelete`; DELETE `/saved-tools/{id}` | Copy, remove, bring back. A removed tool can be brought back for 30 days; after that it is erased with the next tool saved or removed |
| GET | `/saved-tools/{id}/export` | The file, without the parts that keep their content; `/variant` leaves them out too. `409 SAVED_TOOL_NOT_PORTABLE` names each path, token, personal detail, sample row, code or link in it, and `409 SAVED_TOOL_NOTHING_PORTABLE` says no part is left for a file |
| POST | `/saved-tools/import/check` · `/import` | Read a file and say what is in it, then keep it. A file that was changed, is too large, or holds an unknown field is refused whole; one from a newer format is shown as words only |
| GET | `/saved-tools/offers` | `{ offers, problems }`: the tools installed packages carry that the person has not added, and the ones this node cannot read |
| POST | `/saved-tools/offers` | `{ packageId, facetId, digest }` — keep a copy of an offered tool; asking again answers with the same copy. `404 SAVED_TOOL_OFFER_UNKNOWN`; `409 SAVED_TOOL_OFFER_CHANGED` when the package now holds another version of the tool |

Every write and the export are **person-only**. A column in another unit is never converted without a rate the person
gave, and two columns that fit equally well are a question (`several`). With several `sources` and no binding, each input is
offered the one that has the most of its columns by name; when two have as many, or none has any, its `sourceId` is `null`
until the person picks one. An exported file leaves out the headings other data had (`knownAs`). A part this node no longer has makes the tool
`needs-replacement`: `versions` takes `replace` for a part that can stand in, or `leaveOut` to go on without it. What a tool
may read of the node (tasks, calendar, pictures) is off for every opening until `allow` names it, and is never saved.

The app intents are `tools.open` and `tools.save`. A sentence ("open my saved tool …"), `/tools`, `/tools <name>`,
`/tools save`, a press and `control_app` reach the same decision. A name that fits one tool opens its page; one that fits
several answers with `savedToolChoice` and a question, and opens none. `tools.save` opens the form for the mini-app named
in `savedToolSource`, or the newest one, and saves nothing by itself. "This" is the mini-app the person has open or
selected: a client says which with `openMiniApp`, the instance id, on `POST /app-intents` and on a typed message, and with
`{ type: "mini-app", instanceId }` on the voice socket (no `instanceId` when none is open). The node checks that it is one
of the person's own mini-apps. When it is no longer there, the answer says so and no other one is taken instead.

`words` lists every word that travels with a tool. It includes a column whose name in code says more than its label, such
as `gia_an_phu` under "Đơn giá", because a client's name can sit there unseen; ordinary names such as `price` are not
listed. Changing one renames the column everywhere the tool reads it: tables, formulas, totals, orders, saved changes,
charts and sample rows.

### The library

`GET /library?q=&kind=&sort=` answers `{ kinds, items, total, truncated, contentPartial, problems }`: what this node holds that the person and Clark made or brought. Items are saved tools, finished widget files, files a message carried, and held widgets of a kind some rule names. Each item has `kindId`, `title`, `updatedAt`, `sizeBytes` and `version` where known, and a `target` that says where it lives, never a path. Without `q`, each place the node keeps things gives only its newest 500, and `truncated` says when any were left out. `sort` is `recent` (default) or `name` (by title, numbers read as numbers; up to the newest 2,000 of each place are looked at before the 200 are taken). `q` matches without minding case or tone marks and looks at the newest 2,000 of each place first, so `total` and each kind's `count` cover the matches among those, and `truncated` says when older items were left out; `kind` narrows only `items`, which holds at most 200. `q` matches titles and, failing that, content: text files (text, Markdown, CSV, JSON and XML types), what a widget or saved tool shows (`props`, `textAlternative`), a widget's saved state, and the newest text file that state holds. Such an item carries `matched: "content"`. PDF, pictures and office files are found by title only. One search reads at most 256 KiB of a file or saved widget state and about 8 MiB of content altogether; `contentPartial` says when text was left unread. No content is returned. `problems` lists package kinds left out, each with `packageId`, `kindId`, a `code` and a detail `message`. A kind carries `create` only when one can be made on this node now. The list is read from the node's own records on each request and nothing leaves the machine; files are opened through the existing artifact and attachment routes. The route is reachable with the same token. The shapes are `packages/contracts/src/artifact-library.ts`; packages add kinds with an [`artifact-kinds` facet](widgets-and-extensions.md#library-kinds).

Opening a widget item brings its conversation on screen, reads back to the message that holds the widget and scrolls to it; nothing is pinned.

The app opens it for `/library`, for a whole sentence such as “open my documents”, and for the `artifacts.open` app intent, which the agent's `control_app` can ask for.

### What Clark remembers

A note is something the owner told Clark to remember, wrote in Settings, or said while background learning was on. A
corrected name is a spelling the owner put right and the one approved project it means. Their shapes are in
[memory.ts](../packages/contracts/src/memory.ts) and [memory-learning.ts](../packages/contracts/src/memory-learning.ts).

| Method | Path | Body and answer |
|---|---|---|
| GET | `/memory` | The notes, each with its words, scope, date, `origin`, the conversation it came from and `earlier`, the number of versions before this one |
| DELETE | `/memory/{id}` | Removes one note and every version of it |
| PUT | `/memory/{id}` | `{ text?, scope? }`. **Person-only** |
| POST | `/memory/notes` | `{ kind, scope, text, conversationId?, projectId? }`. **Person-only** |
| GET | `/memory/notes/{id}/revisions`, `/memory/names/{id}/revisions` | `{ revisions }`, newest first, at most 20. **Person-only** |
| POST | `…/revisions/{n}/restore` | Goes back to that version by adding one. **Person-only** |
| GET | `/memory/names` | The corrected names, and whether each still finds its project |
| POST, PUT, DELETE | `/memory/names[/{id}]` | Adds, changes or forgets one. **Person-only** |
| GET | `/memory/learning` | Whether learning is on, why nothing is being read right now, today's use, the last reading with its own cost, the earlier sets of notes, and how many things were removed |
| POST | `/memory/learning/check`, `/memory/learning/stop` | Reads now, or stops the reading. **Person-only** |
| POST | `/memory/versions/{n}/restore` | Goes back to an earlier set of notes. **Person-only** |
| GET, POST | `/memory/export`, `/memory/import` | One JSON file. Projects are named, never located. **Person-only** |
| POST | `/memory/forget-project` | `{ projectId }`: its notes, their earlier versions and its corrected names. **Person-only** |

- **Only the owner's own words.** The `remember` tool keeps a note only when the owner's message says it, and refuses
  one that rests on tool output, a page, a widget, another person in a channel, another machine, a program using the API
  or a reply of Clark's. Quoted, fenced and pasted text in a message is not the owner speaking, and neither is the text
  beside a request to translate, sum up or answer it. While learning is not on, the owner also has to ask for it. "Do not
  remember this" holds for that message, and right after a message it holds for the one before: a note just kept from it
  is removed.
- **Forgotten by saying what it is about.** "Forget that I like tea", "delete the note about tea" and "quên chuyện mình thích
  trà đi", said or typed, remove the one note that says all of it, and the reply shows which. When several could be meant,
  nothing goes and they are named. A single loose word ("forget the deadline") is asked about first. This is the host's own
  answer to the person: no model is asked, and Clark cannot remove a note.
- **A password or key is never kept.** `remember` cuts it out before anything is stored. Learning, Settings and an import
  leave out the whole sentence, and do the same for an e-mail address, a phone number or a private folder. One said in
  plain words ("my PIN is ...") is refused by `remember` and learning; Settings and an import recognise only its shape.
- **Learning is off until the owner turns it on**, with the preference `memory.learning`,
  `{ mode: "off" | "on" | "paused", dailyTokens: 5000 | 20000 | 60000 }`. A reading then sends the owner's sentences
  that were not read yet, from before it was turned on as well, and the notes they touch, to the node's background model. The model has no tools and can only point at a sentence.
  The node checks each choice against the notes as they are at that moment, and a note the owner asked for, wrote or
  changed is never replaced.
- **Paused means "not this".** What the owner says while learning is `paused` is skipped for good: no later reading takes
  it up, and Clark does not keep it by itself after learning is on again. Asking to remember it still works. What was said
  before the pause and not read yet is read once learning is on again. `off` skips nothing: turning learning on reads
  what was said before.
- **A reading that fails, is stopped, or meets a change the owner made meanwhile changes nothing.** While nothing can
  be read, `now` says why: too little is new, the day's tokens are used, the computer is on battery, or work is running.
- **Removed means removed.** Only a mark without the words stays, so a later reading, an import or an earlier set of
  notes does not bring it back. The owner writing it again does. The conversation keeps the message it came from until
  that is deleted, and a backup made earlier still holds the note.
- **The model lets go of it too.** A model session keeps what it was given, in memory and in a file under `sessions/`, so
  the node records which notes each session was given, by id and never by their words. A session that was given a note
  ends when the owner removes that note or everything about its project, changes its words or takes that change back, or
  goes back to a set of notes without it: at once when it is idle, and when its reply is done when it is answering. Its
  file is deleted, with what was indexed from it for searching, and the conversation goes on in a fresh session built
  from its messages, as after a change of model. What was said in those messages is still there. A session that was never
  given the note goes on as it is. Session files from before database version 57 have no such record and are not found.
- **A note never grants anything.** A file that carries a permission is refused, a sentence about what Clark may do
  without asking is left out, and nothing here reads or changes a permission.

### Product reports

A bug report or a feature request about ClarkCant itself is filed from the conversation, to the canonical repository
`digitopvn/clarkcant` only: the target comes from trusted configuration, and no request field can aim it elsewhere.
`/report` alone (or with only a kind) summons the Feedback Composer, a host-owned `feedback-card`: Bug or Feature, the
person's words, and "What will be shared" one disclosure away. `/report bug ...`, `/report feature ...` (also `lỗi`,
`tính năng`) reach the same report service through the slash-command handler; a sentence to Clark and voice reach it
through the model tool `report_feedback`. Each of these only prepares: it shows the issue exactly as it would be filed,
with Create issue, and sends nothing. Only the person's press on that card files a report; Clark, its tool and voice
cannot.

| Method | Path | Body and answer |
|---|---|---|
| POST | `/feedback/reports` | `{ request, conversationId? }` — `201 { draft, diagnostics }`. Prepares and keeps a draft; nothing is filed |
| GET | `/feedback/reports/{reportId}` | `{ draft, status, publication? }` |
| POST | `/feedback/reports/{reportId}/publish` | `{ conversationId, intent?: "send" \| "check" \| "send-anyway", answers? }` — `{ publication, eligibility?, messageId, timeline }`, with the result card written into the conversation. **Person-only** |

`request` is `{ kind: "bug" | "feature", description, source, includeDiagnostics?, title?, subsystem?, bug?, feature?,
evidence?, error?, philosophy? }`. Sections nobody spoke to are left out of the issue, and a reproduction nobody gave
reads "Not known yet." Safe diagnostics are shared by default and can be turned off: the ClarkCant version, OS and
architecture, runtime, locale and input mode, subsystem, provider and model, and an error as a redacted 300-character
excerpt with a 12-hex fingerprint. No transcript, system prompt, file, environment variable, raw log, home path or
credential is collected, and every outbound text passes the shared secret redaction with the home directory replaced
by `~`. A feature carries a philosophy fit (`aligned`, `aligned-with-constraints`, `material-conflict`); the host's
rules and the model's reading are combined and the stricter stands, and a conflict is still filed as asked.

Before filing, open issues and issues closed in the last 90 days are searched. A strong match on an open issue (the same
error fingerprint, or nearly the same title and description) makes the publish a comment on that issue instead of a new
one. `publication.status` is `published` only after GitHub is read back holding the report's hidden marker
`<!-- clark-report:rpt_... -->`. `intent` defaults to `send`; `answers` names the card the press was on, so
that card reads as used from then on, after a reload too. A write whose answer never arrived is `unknown`, and its card
offers Check again (`intent: "check"`), which only looks for the marker and never sends; checking a report never sent
is `409 NOTHING_SENT`. Once GitHub's own list shows the marker absent at least two minutes after the attempt (the
attempt's time, not the last check's), the report becomes `failed` with `retryable`, and its card offers Send again,
which files it for the first time. Nothing is sent while GitHub cannot be checked. The marker is looked for among the
issues opened by the account the write was sent as (`creator`: the `GET /user` login recorded on the node when it was
sent, so a `github_token` replaced since does not hide it), at most three pages of 100. Without a recorded login the
token's current owner is asked; a token GitHub will not name an owner for (an App installation token) is scanned
without the filter. The login is kept on the node and is shown back to its owner only in the inconclusive search link
below. When that list still runs
past the scan, or the ledger no longer holds the attempt, checking cannot settle it: the report is `unknown` with
`inconclusive: { since, searchUrl, manualUrl }`, and its card says "Clark can't tell whether GitHub kept this report,
and checking again won't change that." Instead of Check again it links the issues opened since the attempt by the
account the report was sent as (`author:<login>` in `searchUrl`, or `author:@me` when no login was recorded) and the
prefilled new-issue page, warns that filing again may create a duplicate, and offers Send anyway
(`intent: "send-anyway"`, accepted only for such a report, otherwise `409 NOT_INCONCLUSIVE`), which may file it twice.
A Send anyway pressed again once its own attempt was sent is only checked, like any report left `publishing` or
`unknown`. A press takes the report as `publishing` before the node asks GitHub anything, so a second press that
overlaps a send running on the node answers with where the report stands and sends nothing.
The node never sends one again on its own. When the node starts, every report
left `publishing` or `unknown` is checked the same way, and a settled outcome is written into its conversation as a
result card. The other statuses are `needs-access` (no `github_token`; with `manualUrl`, GitHub's prefilled new-issue
page) and `refused`. The write is an `external-write` effect in the action ledger, and the execution policy applies to
the person's press: a rule or prohibition that denies it makes the report `refused` with nothing sent, and a policy that
would ask is answered by the press itself, recorded as such. The token is the GitHub credential the person set for
signal sources, read through the secret broker as consumer `feedback:github`. `@handles` in the person's words are
neutralised so filing a report notifies nobody.

A published report carries `eligibility`: whether Clark may handle the issue. The checks are the repository, open
state, epic (`suggestion: "plan-split"`), assignees, in-progress, `external-gate` and `blocked` labels, open pull
requests, claim comments, open blockers named in the body, Clark's own unfinished work, and a philosophy conflict. In
this build every report ends `eligible: false` with `code: "handling-unavailable"`, because the canonical background
execution backend (#402) and the release contract (#508) it needs are not available; nothing offers a Handle button. A
node started with `CC_GITHUB_FIXTURE=1` files to an in-process GitHub instead, for the browser suite.

A signal is how anything outside the conversation tells the node that something happened: a CI run, a script, a
service of your own. It is recorded before anything is matched, then answered against the standing requests the person
set up by saying "when X happens, do Y" to Clark. A topic is dotted lower-case words (`build.finished`); the payload is
at most 64 KB; the same `(source.sourceId, dedupeKey)` sent again is answered `200` with the signal already recorded,
so a sender that retries never starts the work twice. `timer` and `system` sources are the node's own and are refused
with `403 SOURCE_RESERVED`. Automations are created and edited in conversation; the person can also pause, resume or remove one from the `/automations` card. `GET /automations` only
reads them.

**List commands.** `/processes`, `/automations` and `/projects` answer with a host card: running or waiting work with Stop (also on `/sessions`), automations (with the schedule in words, its time zone and the next run, in the interface language, plus any run time limit and what the Inbox was narrowed to) with Pause, Resume and Remove (one with no time left to run reads as finished and offers only Remove, or as not finished while its task has not ended), and indexed projects with the approved folders (read only). `/inbox` and `/memory` open the inbox and Memory settings. `/terminal [folder]` opens a shell in the conversation, only for what the person typed or said themselves (a program or another client is refused and nothing opens), and `/voice` starts voice. After `@`, inbox notices can be picked as references. A whole sentence such as "show my automations" or "open a terminal" asks the same, typed or spoken. The card is what was true when it was asked for. Resume on a scheduled project edit works from the card while the message that asked for it can still be read; otherwise the card offers no Resume and says why.

```bash
curl -X POST localhost:8765/signals -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{
  "source": { "kind": "external", "provider": "ci", "sourceId": "ci:my-repo" },
  "topic": "build.finished",
  "subject": { "type": "build", "id": "812" },
  "payload": { "status": "failed" },
  "occurredAt": "2026-09-29T08:00:00.000Z",
  "dedupeKey": "build-812"
}'
```

GitHub delivers to `POST /signals/github` without the node's token: a repository webhook (content type
`application/json`) signs each delivery with a secret the node keeps as `github_webhook_secret`, and a delivery whose
`X-Hub-Signature-256` does not verify is refused `401` with nothing recorded. Clark asks for that secret through its
host-owned secret form the first time a GitHub automation is set up, so the value never enters the conversation. A
verified delivery becomes a signal — `github.issue.labeled|opened|edited`, `github.pull_request.opened|synchronize`,
`github.issue_comment.created`, `github.pull_request_review_comment.created`, `github.workflow_run.completed`,
`github.check_suite.completed`, and the other actions of those events — with the repository as
`subject.refs.repository`, deduplicated on `X-GitHub-Delivery`. What the node's own GitHub logins did (the
`signals.github.selfLogins` preference) is marked self-generated and starts nothing unless an automation asked for it,
and a task only starts in a local clone whose `origin` is the repository the signal is about. Bodies over 2 MiB are
refused `413`.

A node GitHub cannot reach polls instead, with nothing to set up. Each github.com repository an active `github.*`
automation names with `subject.refs.repository` (`equals`, or each name of `in`) has its Events API listing read
into the same signals — issues, pull requests and their comments; CI runs still need the webhook — deduplicated on the
event id. A repository is polled at most every five minutes, or less often when GitHub's `X-Poll-Interval` says so,
with `If-None-Match` so an unchanged listing is a `304`; a rate limit waits until GitHub's reset. The cursor and tag
are stored per repository, so a restart goes on where it stopped and records each event once. A repository with a
verified webhook delivery in the last 24 hours is not polled, and a node with no such automation makes no request. A
public repository needs no token; a private one is read with `github_token` when the person stored it for the
`signals:github` consumer. A refusal, or three failures in a row, leaves one inbox notice, and the repository is tried
again with a growing wait (up to six hours) or at once when the token is stored again. Automations bound to another
`subject.refs.host` are left to the webhook.

Anything else that can sign a request delivers to `POST /signals/webhook/{source}`, also without the node's token. The
person names the source when they set up a standing request on a `webhook.<source>.<what happened>` topic, and Clark
asks for the source's shared secret through the same host-owned form, stored as `webhook_<source>_secret` for that
source only. The sender signs the raw body with it — `X-Signature-256: sha256=<hex HMAC-SHA256>` — and sends
`{ "id": "build-812", "topic": "build.failed", "payload": { "branch": "main" } }`; the node records the signal
`webhook.<source>.build.failed`, deduplicated on `id`. The topic is always prefixed with the source's name, so a sender
cannot make its delivery look like GitHub's or another source's. A missing or wrong signature is refused `401` with
nothing recorded, a source with no secret set is `404`, and bodies over 256 KiB are refused `413`.

```bash
BODY='{"id":"build-812","topic":"build.failed","payload":{"branch":"main"}}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" | sed 's/^.* //')
curl -X POST localhost:8765/signals/webhook/deploys -H 'content-type: application/json' \
  -H "x-signature-256: sha256=$SIG" -d "$BODY"
```

<a id="package-signal-sources"></a>
An installed package can declare a signal source ([widgets and extensions](widgets-and-extensions.md#signal-sources)). Its deliveries go to `POST /signals/package/{packageId}/{source}`, without the node's token: the provider's own JSON, signed with HMAC-SHA256 in the header and prefix the package declares (over the body, or over the send time and the body when the package declares `verify.timestamp`; a time more than five minutes off is `401`). The node records `package.<packageId>.<source>.<event>`, deduplicated on the event's own id from the signed body. It answers `202` when recorded, `200` for a resend or an event the source does not yield, `401` for a bad signature, `404` when no such source is installed or no secret is set, and `413` over 256 KiB. After 30 refusals (`401` or `404`) from one address in a minute it answers `429` before reading anything; senders behind one proxy share that address. A numeric event id too large to read exactly is refused `400`. A subject id or reference is kept only when it is one identifier, without spaces or line breaks. A source declared with `ingress: "poll"` has no delivery address (`404`): the node asks the provider itself, and records the same topics ([polled sources](widgets-and-extensions.md#signal-sources)).

A paired node tells another what happened with `POST /peers/{nodeId}/signals` `{ id, topic, payload?, subject?,
occurredAt? }` on its own gateway, with its own token. The signal is queued in the outbox and carried to the peer as a
NodeLink `signal` message; the peer records it as `peer.<topic>` from the node the authenticated channel says sent it,
so its standing requests decide what, if anything, it starts. See [distributed runtime](distributed-runtime.md).

A paired node puts something in the other owner's inbox with `POST /peers/{nodeId}/notices` `{ id, title, body?,
category?, severity? }` on its own gateway, with its own token (`202` queued; `404` `PEER_UNKNOWN` for a peer that is
not paired and confirmed; `409` `NOTICES_UNSUPPORTED` for a peer that has not said it takes notices, with a message
saying to send that peer something first or update it; `400` for anything else). This route is the producer for now: nothing on a node sends notices by itself, so local tools — the CLI, an MCP
client, an automation — use it to tell a paired Clark that accepts them. It travels as a NodeLink `notice` message
whose payload is `notice` `{ key, category, severity, title, body? }` — a strict object: title at most 120 characters,
body at most 500, key at most 160, and nothing else, so there is no field for actions, a subject or a link. The
receiver records it only when its own owner chose to work with the sender — a live grant the receiver wrote to that
peer, or a live allowance for it; a grant the sender wrote does not count — and at most 30 a minute from one peer.
Otherwise it answers `accepted: false` with a `code` (`PEER_NOT_ALLOWED`, `RATE_LIMITED`, `NOTICE_UNREADABLE`,
`NOTICES_OFF`) and a `reason`, which is final: the sender does not retry it, records it on the outbox row, and puts
one notice per peer and reason in its own owner's inbox saying what did not arrive, why, and what would change it. It is recorded as
the peer's (`sourceKind` `peer`, `originNodeId`, subject `peer`) under the key `peer:<senderNodeId>:<key>`, so a resend
or a replay is one notice; its text is treated as data (control, bidi and zero-width characters removed); one peer keeps
at most 20 undismissed notices, its oldest going first, without pushing out the node's own or another peer's; and what
can be done with it is worked out by the receiving host like for any notice.

Every `200` from `POST /peers/messages` carries `features` (what the answering node takes beyond the base envelopes;
today `["notice", "skip", "capabilities", "artifacts", "routing"]`) and `label` (what it calls itself), and so does a `409` `SEQUENCE_GAP` (`{ code, expected,
received, features, label }`). The sender records both for that peer, only from an answer to something it delivered
over the authenticated channel; a pairing offer may carry `features` too. Unknown features are dropped, the label is
cleaned and cut to 64 characters, and a peer that advertised nothing — a build from before this — is sent no notices
and no skips until an answer says it takes them. The sender reads at most 16 KiB of an answer, within the delivery's
30-second deadline; an answer past either is ignored, and the message stays acknowledged when its status was `200`.

A node that advertises `capabilities` answers `GET /peers/capabilities` for a paired peer, with that peer's derived peer
token (anything else is `401` `UNAUTHENTICATED`), with `{ version: 1, allowed, waits, capabilities: [{ ref, ready }] }` — a
strict object, at most 32 entries, built only from the allowance that node's owner set for the asking peer: the
capability refs the allowance covers and whether the node can run each one now; `allowed: false` with an empty list when
there is no allowance. `waits` says whether a run the asking peer hands over that the node cannot start yet waits there
(`true`) or is refused at once (`false`: the node has not yet heard that the peer advertises `capabilities`), and the
setup warning says the run waits only when it is `true`. It holds no folder, no other capability and no reason. The asking node waits at most 5 seconds,
refuses redirects, and drops an answer that does not match the schema exactly; `list_peers` and `create_automation` with
an `executor` use it to show and to warn, never to refuse. When a hand-over has to wait for a capability on the
receiving node and the sender advertises `capabilities`, the receiver sends a NodeLink `status` whose payload is `{
taskState: "waiting_capability", taskRevision, message, capabilityRef }`, then the same with `taskState: "running"` once
the task starts. The wait has no time limit; both owners are told when it starts, and the sender can stop it. A sender that
does not advertise `capabilities` is refused at once, as before. The envelope stays at protocol version 1; the
advertised feature is what versions the route and these statuses. See [distributed runtime](distributed-runtime.md).

To a sender that advertises `artifacts`, a node that ran a handed-over task offers each file its worker wrote as its own
NodeLink `artifact.offer` for that `taskId`, queued ahead of the `result`: payload `{ artifact: { artifactId, digest,
sizeBytes, mimeType, classification, originNodeId }, digest, sizeBytes, classification, name }`, where `name` is the
file's path relative to the folder it was written in (at most 200 characters, treated as data). The `result`'s
`evidence.artifacts` names the same files as `[{ artifactId, digest, name, sizeBytes, mimeType }]` — at most 8, each at
most 4 MiB, digests `sha256:<64 hex>`. The sender answers each offer `accepted` or not with a `reason`, decided only
by its own owner's grant for that task: its `budget.maxArtifactBytes`, counted across the task's files, where none or
0 takes no file. It then pulls an accepted file from `GET /peers/artifacts/{digest}` with its derived peer token; the
offering node serves a digest only to the peer it offered it to (`401` without a peer token, `404` otherwise, the same
as an unknown digest) and only while what it was offered under stands (`403` `GRANT_REVOKED`, `410` `GRANT_EXPIRED`), and the sender reads no more than the size offered and checks the digest before storing it.
The offering node offers files only when the sender's grant for the task sets a byte budget above 0 and its own
owner's allowance for that sender sets one too (`allow_peer_tasks` takes `maxArtifactBytes`, 0 to 16 MiB; none when
omitted), both covering the `internal` class, and within the smaller budget. It drops any path its worker reports
outside the task's folders, never offers a markup or script type, and names each file it leaves out in the `result`
message without storing it. Blocked MIME types are matched after lowercasing and dropping parameters.
`create_automation` takes `maxArtifactBytes` (0 to 16 MiB, with an `executor` only). A sender that does not advertise
`artifacts` is offered nothing. The envelope stays at protocol version 1; the advertised feature versions the offers
and `evidence.artifacts`.

A person's own screen pairs two nodes and hands work to one. These routes take the person's token; those that start or
change something (`POST /peers/invites`, `/peers/join`, `/peers/{nodeId}/confirm`, `/mesh/tasks`, and `PUT` and `DELETE
/peers/{nodeId}/allowance`) refuse a machine surface.

- `GET /peers` answers `{ self: { nodeId, label, fingerprint, endpoint? }, peers }`. `POST /peers/invites` `{ endpoint? }`
  answers `{ invite, code }`, and `POST /peers/join` `{ code, endpoint? }` uses that code on the other node: `201`
  `{ self, peer }` with the peer still unconfirmed, `400` `CODE_UNREADABLE` or `ENDPOINT_NEEDED`, `409` `OWN_INVITE`,
  `FINGERPRINT_MISMATCH`, `COMPARISON_MISSING`, `INVITE_UNKNOWN`, `INVITE_EXPIRED` or `INVITE_ALREADY_CLAIMED`, `502`
  `UNREACHABLE` or `REFUSED`. Each peer has `comparison`, the number both screens show, or `null` when the other node's build shows none.
  In `GET /peers` it also has `worksHere`, `{ places: [{ name, readOnly }], until }`: where this node's owner lets it run
  work, or `null` when nowhere.
  `POST /peers/{nodeId}/confirm` takes the `comparison` the person saw (that `null` included) and the `fingerprint`; a
  value that is no longer the current one is `409` `COMPARISON_MISMATCH` or `FINGERPRINT_MISMATCH`. Leaving out
  `comparison` where the peer has a number is `400` `COMPARISON_NEEDED`. Between nodes, `POST /peers/claim` with `compares: true` is answered with a `salt` ([how the number is made](distributed-runtime.md#4-bootstrap-and-pairing)).
- `PUT /peers/{nodeId}/allowance` lets a paired node's work run here: `{ places: [{ path, readOnly }] }`, one to eight
  folders, which replace what was allowed before, or `{ restore: true }` for what was last withdrawn. It gives reading, and
  changing files where `readOnly` is false, and nothing else. `DELETE` withdraws it. Both answer `{ worksHere, stopped, going }`:
  `stopped` counts tasks that had not started and now will not, `going` those that run or wait for an approval and go on.
  `GET` answers `{ worksHere, projects }`, the folders to offer. A folder that is, holds or lies in this node's data folder is refused (`400` `FOLDER_HOLDS_DATA`). What only words can give (acting outside, sending files back) is kept, and `worksHere` says so with `actsOutside` and `returnsFiles`. Refusals: `404` `PEER_UNKNOWN` or `NOTHING_ALLOWED`, `409` `NOTHING_TO_RESTORE`, `422`
  `LOCAL_PATH_NOT_ON_NODE`, `403` `PERSON_ONLY`.
- `POST /mesh/tasks` starts a task on the node that suits it (`meshTaskRequestSchema`: `conversationId`, `goal`,
  `resources`, and optionally `node`, `inputs`, `keepHere`, `acceptedCost`, `maxArtifactBytes`, `sceneItemId`): `201`
  when it was handed over or runs here, `202` with an `approvalId` when it waits for the person to agree to the terms,
  `409` with the reason's code when it runs nowhere. `POST /mesh/route` takes the same body, answers the `decision` and
  starts nothing. `inputs` are exact revisions, `{ artifactId, digest, placeIn? }`.
- `GET /mesh/tasks?conversationId=` and `GET /mesh/tasks/{taskId}` answer where a task is, what its node last said and
  how old that is. `POST /mesh/tasks/{taskId}/reconcile` asks that node again by the same id and starts nothing.

Between nodes, one that advertises `routing` answers a paired peer's `POST /peers/readiness`, `GET /peers/tasks/{taskId}`
and `GET /peers/scene-items/{itemId}` with that peer's derived token; it says only what concerns work the asking node
handed to it or runs for it. The envelope stays at protocol version 1.

NodeLink sequences every envelope a node sends one peer, and the peer refuses anything past a gap with `409`
`SEQUENCE_GAP`. When the sender gives up on a message after 12 failed attempts, a peer that advertises `skip` is sent a
NodeLink `skip` message in its place; the envelope stays at protocol version 1, and the advertised feature is what
versions it. (A revoked pairing's messages are given up on too, but nothing, a skip included, is sent to a revoked
peer.) Its payload is `skip` `{ through, lost: [{ sequence, messageId, kind, taskId? }] }` — a strict object:
`through` equals the envelope's own `sourceSequence` (the slot of the last message it gives up on, so it can never reach
past a message not yet sent), `lost` lists 1 to 50 given-up messages in ascending sequence order, the last one at
`through`, none of kind `skip`, and a `taskId` is id-shaped; anything else is refused whole with `400` `SKIP_INVALID`.
The sender covers only given-up messages above the highest sequence the peer acknowledged and below the lowest one still
owed, one skip at a time, and sends as many skips as a longer run needs before anything the gap would refuse is sent
again. The receiver processes a skip only ahead of its cursor, moves the cursor to `through`, and answers
`accepted: true` with `from` (the first sequence it had not received), `through` and `settled` (tasks it handed the
sender whose lost `result` it settled as uncertain); a replay is answered from its inbox, and a skip whose every
sequence had arrived after all is answered `200` `status: "stale"` with `code` `SKIP_STALE`, changing nothing. The
sender acknowledges a skip only once it has read that answer: it tells its owner first, then records the
acknowledgement and its audit event together, so an answer it cannot read, or a crash, sends the skip again and the
replay's answer tells it once. Both sides write an audit event of kind `peer` and put one notice in their owner's inbox
(keys `peer-lost:<peerNodeId>:out|in:<through>`) that says what failed, what was kept and what happens to the tasks
involved before it lists what was lost, so the list is what gets shortened to fit; the receiver tells its owner at most
30 times a minute per peer. A node without a skip handler answers `400` `UNSUPPORTED_KIND` and does not advertise it; a
sender whose skip is answered `400` with any code but `SKIP_INVALID` records that the peer takes no skips (until an
answer advertises `skip` again), gives the skip up and reports the pairing as stuck. To a peer that does not advertise
`skip`, delivery stays as before, and the sender's owner is told once per stretch without an acknowledgement
(`peer-stuck:<peerNodeId>:<lastAck|never>`) that the pairing is stuck until that device updates, but only while a
message given up on is still missing there; the next `409` from an updated peer carries `skip`, and the skip follows.
To a peer that takes skips, messages go lowest sequence first and one at a time, so what waits behind a refused message
is not refused with it.

A standing request's task can also run on a paired node. That is set up in conversation, not through a route: the
sending node's owner names the peer as the task's executor, and the receiving node's owner says what that peer may run
there (folders, repositories, effects). The nodes exchange the grant, the hand-over (`delegate`), its answer
(`result`) and a stop (`cancel.request`) as NodeLink messages; the receiver runs the task only within both, and each
owner hears the outcome in their own conversation. While the task waits for the receiving owner's approval, the
receiver says so with `status` (`taskState` `waiting_approval`, then `running` once allowed), and the sender's owner
is told without being offered the decision. Pausing or removing the automation withdraws its own grant with
`revoke` (`grantId`, `reason`), which only the grant's sender can send. A per-run time limit given when the automation
is set up (`maxMinutesPerRun`) travels as the grant's `budget.maxWallClockMs`, and the receiver stops a run when it
runs out; a grant's `maxRuns` and `maxTokens` are held the same way. A task automation this node runs takes the same
limit: it is kept in the intent's envelope, given to each run's task, and the worker is stopped when it runs out. A
per-run token limit (`maxTokensPerRun`, 1,000 to 10,000,000) is kept the same way and travels as `budget.maxTokens`;
a run that goes over it is stopped and not accepted.

A message can carry what the person picked after `/` or `@` in the composer as `references`: `{ "version": 1,
"items": [...] }`, at most 8, each one of `skill { skillId, source, revision }`, `project { projectId }`,
`file|folder { projectId, path }` (a path relative to the project, never absolute), `mcp-server { serviceKey }`,
`conversation { conversationId }`, `background-work { workId }` or `notice { noticeId }`, all with a `label`. The node
checks each one again when the message is sent — the skill is still there at that revision, the path still resolves
inside the project once links are followed, the project is still inside the approved folders, the notice is still in the inbox —
and a reference that no longer holds refuses the whole message with `400 REFERENCE_NOT_AVAILABLE`, naming it, before
anything is stored. What passes is kept on the user message as a `reference` block and briefed to the turn by
project-relative path; a skill's instructions are included in that turn. A reference is a pointer, not a permission:
reading, running or changing anything it names still goes through the node's usual checks.

`GET /composer/suggestions` is what fills the picker: the node's slash commands, then skills, after `/`; projects,
services, conversations (by title, or by the start of the first message when the title is the clients' placeholder) and
background work after `@`; one directory of a project after `@<project>/`. At most 8 rows, ranked exact, then prefix,
then substring, then by kind (commands, skills; or projects, services, conversations, work), recently used first, with
diacritics optional when typing. `kind=project` after `@` lists the projects alone, at most 20, for the stage header's
project list. With nothing typed after `/` or `@`, each kind gets its share of the rows, and a share
one kind cannot fill goes to the others, so a bare `/` always lists skills however many commands there are. A skill is
written into the draft as `/<name>`, or as `/skill:<name>` when `/<name>` would be read as one of the node's slash
commands, so a message that carries a skill named `new` is that skill and never the `/new` command; `/skill:` typed
after the slash lists skills only. A row that cannot be chosen says why in `disabledReason`. A
service is labelled with the id its package gave it and carries only its state (running, failed, not running), never
what it was started with or why it failed; its `serviceKey` also names the package generation running it, so an update
makes an earlier reference stale.

`/model` (and `/model <words>`, which the picker searches for first) answers with a `command-card` whose `picker` is
`{ "kind": "model" }` and whose `rows` are empty. The card itself freezes no list: the client draws the picker from
`GET /model` (the catalogue and the model in use) and `GET /providers/auth` (which providers are signed in), with a
search, a provider filter and a marker on the model in use. Opening it changes nothing. A model is applied only once
the person confirms it, through `POST /model` — the same catalogue-checked path Settings uses — and it answers from the
next message (`applies: "next-session"`), or from the next node start on a node that runs no model yet
(`"next-start"`). A signed-out provider's models are shown but cannot be applied until it signs in: `POST /model`
itself refuses one with `409 CAPABILITY_NOT_AUTHENTICATED`, so the API and `clarkcant api` meet the same rule as the picker
(a provider the sign-in list does not name needs no sign-in, and an unreadable list leaves the catalogue check alone).
After a sign-in on a
`/login` card (or in Settings → AI & Routing) finishes, the card names the provider, re-reads both lists rather than assuming the sign-in made models
available, and offers that provider's models in the same picker or keeping the model in use; a provider that is not
listed as signed in yet, or has no models, is said so with a way to check again. A record of the card — a transcript, a
search result — draws no picker.

A sign-in itself — from a `/login` card or Settings → AI & Routing — goes through person-only routes: `POST /providers/:id/sign-in { method }` (`oauth` or `api_key`) starts the provider's own sign-in, or
answers with the one already running for that provider; `GET /providers/sign-ins/:id` is where it is (a page to open, a
code, a question, or how it ended); `POST /providers/sign-ins/:id/answer { value }` hands the person's answer to the
provider without keeping it; `POST /providers/sign-ins/:id/cancel` ends it; and `POST /providers/:id/sign-out` removes a
credential pi stored. `GET /providers/sign-ins` answers `{ "signIns": [...] }`, the sign-ins still running or waiting
(at most one per provider), so a surface opened again — a Settings tab switched back to, a reloaded page — shows the
sign-in where the person left it instead of offering buttons that would resume it unseen; a `/login` card shows each
one in its newest row only. A sign-in is in memory and is given up after ten minutes without an answer.

`GET /coding-agents` looks for the coding agents this node knows how to run and answers
`{ posture, isolation, agents: [{ descriptor, state, held? }] }` ([contract](../packages/contracts/src/coding-agents.ts)). `descriptor` is a
`RuntimeDescriptor`; a trait it marks `unknown` has not been established and must not be offered. `state` is `available`,
`not-installed`, `not-signed-in`, `unsupported` (installed, but not a version or form the node can run) or `unknown`
(installed, but it did not answer: too slow, ended early or failed). Only a version below the minimum or an answer that
says the request cannot be read makes it `unsupported`. An `unknown` result is not reused, so the next request looks
again. The look asks each program for its version and whether it is signed in, starts no
session and reads no sign-in. A node without a task dispatcher answers `503 CODING_AGENTS_UNAVAILABLE`. `posture` is how
much the next run may touch: `restricted`, `own-copy` (free inside its own copy) or `full-access`. It is the preference
`execution.codingAgentPosture`, and only the person writes or undoes it. `isolation` says whether this machine can keep a
program in one folder, or why not (`gap`). `held` says, for an available agent, whether it is kept that way in
`restricted` runs (`restricted`) and can be started under `own-copy` (`ownCopy`), and names the settings of its own that
are links and stand in the way (`linkedSettings`). Choosing `own-copy` where `isolation` is not available answers
`409 ISOLATION_UNAVAILABLE` and stores nothing. Handing work to an agent, guiding it and going on from a run have no route of their own:
the person asks in the conversation. The run is a task, so it is stopped with `POST /tasks/{id}/cancel` or
`POST /work/{id}/cancel`, and its entry in `GET /work` names the agent in `agent`. While it runs, `lastWords` is the last
line it wrote (at most 280 characters, secrets removed), and a canvas card for that task has the same in
`agentWords: { agent, words }` of `GET /workspace/scenes/{sceneId}/contents`. Both are the agent's text: show them as a
quote and never act on them. Work that waits for another agent's work is listed as `queued` with `waitsFor` naming that
agent, and `POST /work/{id}/cancel` takes it off before it starts. A question a running agent asks waits in
`GET /inbox` as a `task-approval` while the task stays `running`, and is decided on the ordinary
`POST /tasks/{taskId}/approvals/{approvalId}/decide`; that route now refuses a request marked by a machine surface with
`403 PERSON_ONLY` as well.

`GET /coding-agents/runs` and `GET /coding-agents/runs/{runId}` show what a run does while it
works and what it came to ([contract](../packages/contracts/src/coding-agent-activity.ts)). Both only read. The listing
takes `conversationId` and `limit` (default 20, at most 50) and answers `{ runs }`, this node's runs still open first,
then the latest that ended. A run has `runId`, `taskId`, `conversationId`, `agent { runtimeId, name, version? }`, `mode`
(`write` or `review`), `posture`, `state`, `startedAt`, `seq` and, where known, `endedAt`, `goal`,
`asked { messageId, at, spoken }`, `project`, `fromBranch`, `copy { copyId, branch, path }`, `lastMessage { text, at }`,
`current` (the call still running), `plan { done, total, current? }` and
`changes { fileCount, added, removed, observedAt, final }`. The second route answers
`{ run, events, cursor, more, dropped, plan?, changes? }` and takes `after` (the `cursor` of the last read, 0 at first)
and `limit` (default 200, at most 500); `more` says another read has more now. `events` are what changed after `after`,
in the order it changed: `kind: "message"` entries are the agent's own words (`question: true` when it asked the person
something nobody could answer), and `kind: "tool"` entries are its calls, with `tool`, `name`, `status` (`running`, `ok`,
`failed`, `declined` or `unknown`) and, where the agent reported them, `title`, `target`, `files`, `output` (the end of a
command's output, or why a call failed), `exitCode`, `durationMs` and `endedAt`. An entry that changes is served again
under the same `id`; `position` is its place in the run. `plan` is the agent's own list of steps and `changes` the files
of the run's copy with their line counts, both whole each time. The node reads `changes` from the copy against the commit
it was made from, so a run that goes on in an earlier copy includes what was already there; a `review` run has none. A run
keeps its last 400 entries and `dropped` counts the others. Text is redacted and bounded before it is stored, paths inside
the copy are relative to it, and no file content or diff is kept. A part an agent does not report is absent: Claude Code
reports a command's output only when it ends and no exit code. A `restricted` Claude Code run is given no tool to run commands
or keep a list of steps, so it reports neither, and some of its models keep no list in any posture. An unknown
run is `404 RUN_NOT_FOUND`, and a bad query `400 INVALID_SCHEMA`. Runs and what they reported are deleted with their
conversation.

The app draws these two routes and `GET /work` as one card per agent on the stage, and as a view of one run. The view
opens for `/agents`, for a whole sentence such as “show my agents”, and for the `agents.open` app intent, which the
agent's `control_app` can ask for. Stop there is `POST /work/{taskId}/cancel`, one piece of work at a time.

`GET /coding-agents/copies` lists the working copies those agents left on the node's machine, last changed first:
`{ copies, omitted }`, at most 200. Each has `copyId`, `project`, `path`, `inUse`, `bytes` (at least that many when
`bytesExact` is false) and a `digest`, and, where known, `goal`, `agent`, `branch`, `changedAt` and `onlyHere`
(`{ files, commits, ignored, ignoredWork }`, what the project does not have). `ignoredWork { count, names }` are files Git
ignores that no tool makes again, with the first five names; `ignored` says that there are others, such as build output. Without `onlyHere` nobody could read what it holds, which
counts as holding work. `POST /coding-agents/copies/{copyId}/open` shows it in the file manager of that machine, or answers
`409 OPEN_UNAVAILABLE`. `POST /coding-agents/copies/{copyId}/remove { digest, discard }` removes it with what is in it and
keeps its branch. It refuses with `404 COPY_NOT_FOUND`, or `409` and `COPY_IN_USE`, `COPY_CHANGED` (it is no longer the copy
that `digest` was listed with), `COPY_HOLDS_WORK` (something is only there and `discard` is false) or `COPY_NOT_REMOVED`.
Both `POST` routes are the person's.

The inbox routes are in `/openapi.json` and may change: `GET /inbox`
(what waits on the person, the notices, the notices snoozed for later, the kinds quieted and the versions skipped),
`GET /inbox/summary`,
`POST /inbox/read` and `/inbox/unread`, per notice `POST /inbox/notices/:id/<action>` where the action is `dismiss`,
`restore`, `snooze`, `unsnooze`, `suppress`, `unsuppress`, `skip-version` or `unskip-version`, and
`DELETE /inbox/suppressions/:id`, plus `DELETE /inbox/skipped-versions/:kind/:name/:version` (`package` or `pi`, each part
URL-encoded) to take a skip back from the list, even after its notice is gone. `snooze` takes `{ "until": "<ISO instant>" }`, ahead of
now and at most 30 days away (else `400 SNOOZE_OUT_OF_RANGE`); the notice leaves the list and the unread count and comes
back unread once that time has passed; `unsnooze` returns it at once, read or unread as it was before. `suppress` quiets
the notice's kind for this principal: later notices of that kind are still listed but arrive read and raise no
notification. Only a narrow kind can be quieted, one tied to an automation, a signal source, a package, a node, or a
person's own background work; any other kind would also silence reminders and every other automation's notices, so
the route refuses it with `409 SUPPRESSION_TOO_BROAD` and the notice's `actions` never offer it. `skip-version`
stops update notices for the version the stored notice names, and anything older, for this principal, and dismisses
the notice; any body is ignored, a notice that names no version answers `409 NOT_AN_UPDATE`, and `unskip-version`
undoes it. Each route acts only on the calling principal's own notices. `POST /effects/:effectId/reconcile` with
`{ "outcome": "confirmed" | "failed", "source"?: "click" | "chat" | "voice" }` records what the person saw of an action
whose outcome was unknown (a command a task ran, or a form a browser task submitted and the page never answered), the answer an unknown-outcome notice offers as its two buttons: `404 RESOURCE_NOT_FOUND` for
an effect of another principal's task, of another node, or none at all, `409 EFFECT_NOT_UNKNOWN` once it is no longer
unknown; it is person-only, as below. `source` is a label the caller supplies for where the answer was given and is
stored as given, not provenance; who answered is the authenticated principal. A notice's `actions` (at most 12) may
also offer operations on the thing itself, each backed by a route: `retry` is `POST /work/:id/retry` (runs failed,
stopped or interrupted background work once more in the same conversation if the request text was saved), `ask-again` is
`POST /conversations/:id/questions/:questionId/ask-again` (asks an expired question again as a new one), `update` is
the ordinary `POST /packages/install` with the version the notice names, and `review-update` opens Settings.
`turn-on-parts` (on a notice whose subject is `{ kind: "package-parts", packageId, version }`) installs the installed
version again so the facets its install skipped are turned on. It is person-only like `update`, goes through the same
execution policy, and is unavailable as `package-gone`, `already-on` or `listing-changed`. That notice, and an
`install-approval` item it raises, carry `newParts`: `{ parts: [{ kind, id, lane }], lane, reach? }`. A package

update notice also carries `reachChange` when the package is installed: what the named version's listing reaches
compared with the installed manifest, as `{ verdict: "wider" | "narrower" | "unchanged", profile?, gpu?, origins, secrets,
keyDestinations, browserTokens, connectionScopes, connectionEndpoints }`, each set as `{ added, removed, addedMore?,
removedMore? }` with at most 32 items per list and the rest counted, `keyDestinations` as each (key, origin) pair a key
is sent to, and `profile` as the two profile names with each bounded limit that changes; or `{ verdict: "unknown" }`
when the package is installed at another version and the two cannot be compared
(`packages/contracts/src/reach-change.ts`). It also carries `unreadFields` (`{ count, names }`) when the listing of the
named version has fields this node does not read and dropped, so the change it shows does not pass for everything the
listing says. A waiting command or task approval carries `leftOut` (`command`, `description` or `changes`) when the item does
not hold everything the decision covers; a phone then offers no approval. The web client parses `GET /inbox` item by item, so one item that does not
match the contract is left out and counted rather than failing the whole inbox. An action
listed with `unavailable` (`conversation-gone`, `work-gone`, `package-gone`, `already-current`) says why it cannot be
taken now. The shapes are `packages/contracts/src/inbox.ts`; the behaviour is described in
[system-architecture.md](system-architecture.md) under the inbox.

The theme routes are in `/openapi.json` and may change.
`GET /themes` answers `{ themes, problems, unchecked }`: Clark Default first, then every theme the `themes` facets of
the installed packages provide, each with its `themeRef` (`package:<package id>#<theme id>`) and its provider (package
id, version, digest, trust lane and source tier); `problems` names each theme that did not pass validation, and
`unchecked` each installed package whose files this node could not read. A theme whose colours fail the contrast audit Clark
Default is held to (`requiredPairs` in `packages/design-tokens/src/contrast.ts`) is a problem too, with a `contrast`
list of the pairs that fail, and is not listed as selectable. Each pair is `{ scheme, foreground, background, ratio,
minimum }`: the colour scheme, the two colour token names, the measured ratio rounded to two decimals and the ratio
required. A readable theme that would make a protected state hard to tell apart (danger from warning or success, a
status from body text, the focus ring from other edges, disabled text from enabled text, an edge from the card or the
page, text, a status colour, the accent or the focus ring on a surface finished by an effect or on the page under the
backdrop and its pointer light, or an Orb default whose light vanishes into the page) is a problem in the same way,
with a `protected` list instead: each entry is `{ scheme, check, first, second, value, minimum }`, where `check` is one
of `status-distinct`, `status-vs-text`, `focus-vs-border`, `disabled-distinct`, `edge-visible`, `surface-readable` or
`orb-visible`, and `value` is a perceptual distance (OKLab ΔE × 100), or a contrast ratio for `surface-readable`.
`first` is a colour token name, or `"orb"` for `orb-visible`, which measures the brightest light the theme's Orb adds
against `canvas`. `message` fields are English, for logs; a client words a failure for its reader from `code`,
`contrast` and `protected`, and words a `code` it does not know in a generic sentence.
`GET /appearance` answers what the page should
draw: `selectedRef` (the `experience.themeRef` preference, chosen with `PUT /preferences/experience.themeRef`
`{ "value": "<themeRef>" }`), `appliedRef`, the validated `theme` document (`null` for Clark Default), its `provider`,
and a `fallback` `{ code, message, contrast?, protected? }` when the choice cannot be drawn — `THEME_NOT_INSTALLED`,
`THEME_INVALID`, `THEME_LOW_CONTRAST` (the only code that carries `contrast`), `THEME_PROTECTED` (the only code that
carries `protected`), `THEME_UNAVAILABLE` or `THEME_UNKNOWN` — in which case Clark Default is drawn and `selectedRef` is
kept, so reinstalling the package brings the theme back. Writing `experience.themeRef` checks the reference first: one
this node cannot draw is refused with `409` and the same code, reason and `contrast` or `protected`, and nothing is
stored. The node does not push package changes: a client re-reads `/appearance` after it changes a package and when its
window comes back into view. The shapes are `packages/contracts/src/themes.ts`.

`GET /appearance?themeRef=<encoded reference>` resolves a checked theme for read-only preview, without writing any
preference. Malformed references answer `400`; unavailable themes return the normal fallback. Personal appearance
adds optional `customization: { accent, density, font, codeFont }`: accent is `null` or `{ dark: "#RRGGBB", light: "#RRGGBB" }`, density
is `comfortable | compact`, font is `null` or a body font profile (`clark | system | serif | rounded | mono | inter | geist`,
applied to body and headings), codeFont is `null` or a mono profile (`clark | typewriter | jetbrains | geist-mono`); `null`
keeps the theme's own face. Write these through registered `experience.accent`, `experience.density`, `experience.font`
and `experience.codeFont` preferences.
Accent is audited in both schemes and for protected states before a write (including a theme choice under the saved
accent); refusal is `409` and leaves storage unchanged. `customizationFallback` names why an installed update made a
saved accent unsafe; the theme's accent is drawn and the saved preference is retained. The compiler owns these
choices, so iframe and detached renderers receive the same bounded snapshot. `experience.recentThemes` contains up
to six distinct references, updated atomically with a registered theme write.

Widgets consume the resolved public `AppearanceSnapshot` rather than this raw theme response. Bridge v2 optionally
includes `appearance` in init with `appearance@1`, then sends source/nonce-checked
`{ kind: "appearance.changed", nonce, revision, appearance }` with matching revisions. The DOM-independent SDK exposes
deeply frozen `appearance.current()` / `subscribe(handler)`; no state write or capability accompanies the snapshot.
The desktop detached bootstrap/event relay carries the same checked revision without credentials. Widget definitions
may declare `appearanceMode: "adaptive" | "fixed"` (absent means adaptive); directory entries optionally carry
`widgetAppearance: [{ id, mode }]` as discovery claims, never authority, and each `marketplace-results` card row
repeats them under the same schema. See
[widget authoring and bridge compatibility](widget-development.md#appearance-appearance1).

A theme document declaring `appearanceApi.min` 2 may also choose the rest of the look, always by name or bounded number
and never as CSS: `typography` (font profiles and heading weight), `border`, `shadow`, `motion` (speed and easing;
reduced motion stays none whatever it says), `icons`, `radius.field`, `recipes` (one host-owned recipe per button, card,
input, modal, badge and composer), `effects` (a backdrop: dot grid, hard grid, scanlines, grain or paper; a surface
finish: glass, soft glow, paper or grain; each with a bounded intensity) and `orb` (a default Orb preset with optional
colours, used only while the person has not chosen an Orb). An unknown field, recipe or effect, or a value out of range,
is refused. The appearance app intents are `appearance.set-theme` (`themeRef`), `appearance.set-color-scheme`
(`colorScheme`: `light`, `dark` or `system`), `appearance.reset` (Clark Default, following the system) and
`appearance.open-theme-gallery`. `POST /app-intents` and the agent's `control_app` accept them; a theme is checked
against this node's themes and refused with a sentence when it cannot be drawn. None of them asks for confirmation.

`POST /inbox/notices/:id/actions/:action` is the one route for a notice's own actions, whoever asks: the inbox panel,
a typed or spoken sentence, the main and voice agent, MCP's `act_on_notice` and `clarkcant api`. The action is one of
`mark-read`, `mark-unread`, `dismiss`, `restore`, `snooze`, `unsnooze`, `suppress`, `unsuppress`, `retry`, `update`,
`skip-version`, `ask-again` or `turn-on-parts` (`NOTICE_OPERATION_IDS`), matched as sent: the segment is never percent-decoded, so an
encoded name such as `%75pdate` is `400 UNKNOWN_ACTION`, not `update`. The body is `{}`, or carries `until` (an ISO
instant, for `snooze` only and required there) and `source` (`click`, `chat` or `voice`: how the person asked, recorded
with the action; a label, not provenance). Apart from `mark-read` and `mark-unread`, the node checks the action against
the notice's `actions` as they are now, and refuses anything else without changing anything: `400 UNKNOWN_ACTION` for
a name that is not a notice action, `403 PERSON_ONLY` for `reconcile-confirmed` and `reconcile-failed` (the person's
answer, on its own route below), `409 SURFACE_ACTION` for `open`, `ask-clark`, `add-to-context`, `review-update`
and `copy-details` (they change what the person's screen shows or holds, so only that screen does them), `404 RESOURCE_NOT_FOUND` for a notice
that is gone, dismissed or another principal's, `409 ACTION_NOT_OFFERED` when the notice does not offer it now, and
`409 ACTION_UNAVAILABLE` with a `reason` code (`conversation-gone`, `work-gone`, `package-gone`, `already-current`)
when it is listed but cannot be taken now; a client words that reason for its reader, and the English `message` is
for logs. `restore` is the undo of `dismiss`: it brings back a notice dismissed within the last five minutes
(`NOTICE_DISMISS_UNDO_WINDOW_MS`), answers `done` for a notice that is not dismissed, and `409 UNDO_EXPIRED` once the
window has passed. **`update` and `turn-on-parts` are person-only**: they install code and grant what the package asks for, so the
WebSocket relay, `clarkcant api` and MCP refuse the route with `403 PERSON_ONLY` (`isPersonOnlyRoute`), MCP's
`act_on_notice` does not offer it, and the node refuses it with the same code when an agent's `act_on_notice` names it.
The person's own page reaches it from the notice's Update button, or from a spoken request they confirmed. A second
`update` for the same notice while one is installing answers `409 ACTION_IN_PROGRESS`. `update` answers the install
route's own refusals unchanged, and `202` with `{ "outcome": "approval-required", "approvalId", "version" }` when the
person's execution mode asks before installing; nothing is installed then, and a second request while that approval
is still pending answers the same `approvalId`. That approval waits in the inbox as an `install-approval` item, where
the person decides it (below). Otherwise `200` with
`{ noticeId, action, outcome: "done" }` plus what the action produced (`snoozedUntil`, `workId` with `state` and
`position`, `version` with `pendingCapabilities` and `deniedCapabilities` for an installed update or turned-on parts,
`questionId`);
`retry` and `ask-again` take the old notice out, so asking twice answers `404` the second time. Every action, refused
or not, is recorded as an `inbox.notice-action` event with the surface it came from and its result. The per-action
routes above still answer as before.

Files a widget holds by reference (`artifacts@1`, [widget-development.md §10.1](widget-development.md#101-files-by-reference-artifacts1))
are in `/openapi.json`. Every answer carries an `ArtifactRef` (`{ v, artifactId, kind, mimeType, sizeBytes, name,
digest? }`), bytes, or a refusal whose code names what was wrong (`packages/contracts/src/artifacts.ts`). None
carries a path.

| Method | Path | Body / answer |
|---|---|---|
| GET | `/artifacts/{artifactId}` | – the artifact, and its `artifactRef` for a file a widget holds; another principal's is `404 ARTIFACT_NOT_FOUND` |
| GET | `/artifacts/{artifactId}/content` | – the bytes of a finalized artifact, for the host's Open; `409 ARTIFACT_NOT_FINALIZED` while it is being written |
| POST | `/artifacts/{artifactId}/export` | `{ suggestedName? }` — Save As: the bytes as a download under a file name, never a path. **Person-only** |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts` | `{ mimeType, name? }` — a working artifact this instance may write; `201 { artifactRef }` |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts/pick` | `{ name, mimeType, contentBase64, accept? }` — a file the person chose in host chrome, granted to this instance. **Person-only** |
| GET | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}` | – the ref, if this instance's grant still holds |
| GET | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}/content?offset=&length=` | – `{ artifactRef, offset, eof, contentBase64 }`, at most 262,144 bytes |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}/chunks` | `{ offset, contentBase64 }` — at most 262,144 bytes, starting where the artifact ends |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}/finalize` | – fixes the bytes after checking them against the declared type |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}/attach` | `{ name? }` – `201 { artifactRef, attachmentRef }` through the attachment pipeline; the person sends it with their next message. `name` is the widget's proposed file name, which the node sanitizes, as it sanitizes the artifact's own name when `name` is absent (a non-string `name` is `400 INVALID_SCHEMA`). The first attach decides the name: attaching the same artifact again returns that attachment, whatever `name` it proposes |
| DELETE | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}` | – discards a file this instance made, with its bytes unless an attachment or another record still points at them; another's is `403 ARTIFACT_NOT_CREATOR` |
| GET | `/conversations/{id}/widgets/{instanceId}/draft` | – `{ version, draft?, baseRevision?, savedAt? }`: what was typed into a note or a form and not yet saved. **Person-only** |
| PUT | `/conversations/{id}/widgets/{instanceId}/draft` | `{ expectedVersion, draft, baseRevision? }`, `draft: null` to drop it; `200 { version }`, or `409 DRAFT_CHANGED` with what is kept now. Only `canvas.note@1` and `canvas.form@1` (`400 DRAFT_UNSUPPORTED`). A form's draft may name `awaitingApproval`, the approval its values were sent to wait on; once that has run, the next read drops the draft. **Person-only** |
| PUT | `/conversations/{id}/pins/{pinId}/refresh-policy` | `{ refreshPolicy: "on-open" \| "bounded-interval" }` — the person's standing grant to keep a pinned view up to date, and taking it back. **Person-only** |
| PUT | `/conversations/{id}/pins/{pinId}/display-mode` | `{ displayMode: "compact" \| "expanded" }` — open a pinned view from the shelf, or put it back there. The pin and its refresh grant stay; the node remembers a pin opened from the shelf and marks it `fromShelf` in the timeline |
| POST | `/conversations/{id}/pins/{pinId}/refresh` | – `{ allowed, nextInMs? }`: whether a pinned view may read itself again now, at most once in 15 minutes per pin; without the grant, `{ allowed: false }`. **Person-only** |

**On a machine surface, the five write routes go through the execution policy.** Create, chunks, finalize, attach and
discard are a widget's acts. The person's own app calls them as before. When MCP, the WebSocket relay or
`clarkcant api` carries one, an AI client or a remote machine would be writing as the widget, so the node decides each
write under the person's execution policy (`packages/contracts/src/machine-surfaces.ts`,
`apps/runtime/src/application/machine-artifact-writes.ts`). Each write is a `local-write` effect, except discarding a
file that is not an unfinished one the same asker started (the same relay connection, or the same surface for MCP and `clarkcant api`): that may delete the person's only copy, so it is
`destructive`, and it is asked about under Guarded and, since nobody in the conversation asked for it, under
Autonomous too. When the person opted to be asked about machine-surface turns (`machineTurns: "ask"`), each write is decided as a turn that surface asked for: a destructive discard is then asked about even over a rule that runs destructive effects, and the card says who asked.

- **The policy runs it** (Autonomous, or Guarded with no rule asking): the write runs and answers as above.
- **The policy asks** (Ask every time, a rule that asks, or a destructive discard): nothing is written. A host-owned
  approval card goes into the widget's conversation, worded in the person's language, and the caller gets
  `202 { outcome: "approval-required", approvalRequired: { approvalId }, operation, message }`. Only the person decides
  the card, on the person-only decide route; the relay and `clarkcant api` refuse that route with `403 PERSON_ONLY`, and
  MCP has no tool for it. A card is per file, never per chunk, and never carries bytes. Approving a create makes the
  file and gives a write right on it: its chunks and its finalize run without another card for 15 minutes. A chunk or
  finalize for an existing working file asks for the same write access, and is sent again once the person approves.
  The right ends on finalize, discard or expiry. Who holds it depends on what the node can tell apart: over the
  WebSocket relay it is only the one connection that asked (the node gives each socket its own id); MCP calls and
  `clarkcant api` runs carry no per-client identity, so there it is any client of that surface, not just the one that
  asked. The card and its receipt say which, before and after the person decides. Attach and discard are asked about
  one at a time. A receipt (`widget_artifact_write`,
  with `args.approvalId` and `args.artifactId`, or `args.code` when it failed) answers every decided card, including one
  that could no longer run because the widget left, the policy changed, the file changed or the card was tampered
  with. Asking again for the same thing answers the card already waiting; past 8 waiting cards from one surface in one
  conversation, the answer is `429 APPROVALS_PENDING`. That count is kept in memory, so a restart resets it; the
  cards already in the conversation still wait for the person.
- **The policy refuses** (a rule refusing the category, or a node-wide prohibition): `403 POLICY_REFUSED`, nothing
  written.

A content type that is not a media type, or an artifact id the node did not issue, is refused before any card is shown,
as is anything the broker would refuse anyway. Every write a machine surface carries is recorded in the audit log (kind
`widget-artifact`) with the surface (`mcp`, `relay` or `cli-api`), the widget instance, the artifact id, the operation
and the decision. A write the policy ran also gets an activity record once the broker accepted it. Neither the audit
nor the conversation ever holds the file's bytes. The surface is read from the `x-clarkcant-surface` header that the
node's own surfaces set (`clarkcant api` sends `cli-api`); a body field never sets it, and a WebSocket frame cannot set
it either. A request over plain HTTP without that header is the person's own token acting directly, as the person's
app does, and is not policy-checked; any HTTP caller can add the header, so it only ever sends a write through the
policy, never lets one skip it. Reads stay reachable on every surface. Save As and the picker stay person-only.

Package jobs a widget follows (`jobs@1`, [widget-development.md §10.2](widget-development.md#102-long-running-jobs-jobs1))
are in `/openapi.json`. A press on a binding whose capability runs as a job answers with a JobRef (`job_…`) instead of
waiting for the service; these routes read and stop it. A JobRef is a pointer, not a permission: the node answers only
when one of this instance's own invoke bindings started the job, in this conversation, for the same principal, package
generation and capability. Anything else, including a ref that does not exist, is `404 JOB_NOT_FOUND`
(`packages/contracts/src/jobs.ts`).

| Method | Path | Body / answer |
|---|---|---|
| GET | `/conversations/{id}/widgets/{instanceId}/jobs` | – `{ jobs: [...] }`, newest first and at most 20: the jobs this widget's own invoke bindings started, so a remounted widget finds its running jobs. Each entry has the same fields as the single-job route's `job` and passes the same owner check; an instance outside the conversation is `404 INSTANCE_UNKNOWN`. In a frame this is `jobs.list()`, offered as its own bridge extension `jobs.list@1` beside `jobs@1` |
| GET | `/conversations/{id}/widgets/{instanceId}/jobs/{jobId}` | – `{ job: { jobId, status, progress?, resultRefs, output?, error?, createdAt, startedAt?, endedAt? } }`; files are `ArtifactRef`s, never paths |
| POST | `/conversations/{id}/widgets/{instanceId}/jobs/{jobId}` | – cancels the service request, `202 { accepted, jobId }`; an ended job is `409 JOB_NOT_RUNNING` and stays readable |

A node without a job host answers `503 JOB_UNAVAILABLE`. `POST /stop` also cancels running package jobs and counts them
in `stopped.jobs`.

The list route is not limited to the person's own surfaces, by design, the same as the single-job routes beside it
(`packages/contracts/src/machine-surfaces.ts` names none of them). A machine client, such as an MCP or relay client, can
list an instance's jobs, their outputs and their `ArtifactRef`s without knowing a JobRef first. It
learns nothing it could not read one job at a time, and it cannot read a file's bytes through these routes.

Browser tokens a frame asks for (`tokens@1`, [widget-development.md §14.3](widget-development.md#143-browser-tokens-tokens1))
are in `/openapi.json`. Host chrome asks for them on behalf of the frame it mounted, with the random session id it gave
that mount. A token is issued only for a provider and scopes the widget's package declared in its UI facet's
`browserTokens`, and only when the node has an adapter that mints a scoped token for those scopes and that lifetime
(30–3600 s, 900 s when none is asked). A request is refused, never narrowed. The node keeps only the provider's token
id and audits the provider and outcome as `browser-token`, never the value
(`packages/contracts/src/browser-token.ts`).

| Method | Path | Body / answer |
|---|---|---|
| POST | `/conversations/{id}/widgets/{instanceId}/browser-tokens` | `{ session, request: { provider, scopes, ttlSeconds? } }` — `{ token: { provider, token, scopes, expiresAt } }`. Person-only |
| DELETE | `/conversations/{id}/widgets/{instanceId}/browser-tokens/{session}` | – `{ ended: true, revoked }`; the session's tokens are revoked where the provider supports it, and a later request for it is `409 TOKEN_SESSION_ENDED` |

Refusals: `403 TOKEN_PROVIDER_NOT_DECLARED` or `TOKEN_SCOPE_NOT_DECLARED`, `409 TOKEN_PACKAGE_NOT_ACTIVE` or
`TOKEN_SESSION_ENDED`, `422 TOKEN_PROVIDER_UNSCOPED`, `TOKEN_SCOPE_NOT_SUPPORTED` or `TOKEN_TTL_TOO_LONG`,
`502 TOKEN_ISSUE_FAILED`, and `503 TOKEN_PROVIDER_UNAVAILABLE` on a node without an adapter for the provider. No
provider adapter ships yet. A node started with `CC_BROWSER_TOKEN_FIXTURE=1` registers in-process fixture providers for
the browser suite and answers `GET /browser-token-fixture/issued`; without it, that route is `404`. A node started
with `CC_UPDATE_CHECK_FIXTURE=1` answers `POST /update-check-fixture/run` by running the package update check once
(`{ packageUpdates }`), so the browser suite can be offered an update after installing; without it, that route is `404`.

The bridge side (`tokens@1`) is offered in `init.extensions` only to a frame whose package declared browser tokens.
`token.request` is answered with `token-result`; the SDK and the host's frame session refuse a `state.update`,
`semantic.publish` or `actions.invoke` that carries an issued token with `TOKEN_NOT_ALLOWED`.


Every instance route is checked again against that instance's grant. A ref is a pointer, not a permission, so an
expired (`403 ARTIFACT_GRANT_EXPIRED`) or revoked (`403 ARTIFACT_GRANT_REVOKED`) grant stops the next call. Sizes,
types and quota follow the attachment rules (`413 ARTIFACT_TOO_LARGE`, `415 ARTIFACT_TYPE_MISMATCH`, `409
ARTIFACT_QUOTA_EXCEEDED`), and one instance holds at most 128 MiB of the quota (`409 ARTIFACT_INSTANCE_QUOTA_EXCEEDED`),
counting the files it made and the attachments it made from them but not the files the person picked for it. An attach
of a file already attached answers with the same attachment.
A file name in `Content-Disposition` is sent as RFC 6266 describes: an ASCII `filename` and the real name as
percent-encoded UTF-8 in `filename*`. Bidi controls are dropped from both, a percent sign becomes `_` in the ASCII
name, and a name longer than 120 characters is shortened before its extension, which is always kept.

**Where listings come from.** The directory a node searches and installs from is composed of sources: the index
file `CC_DIRECTORY_INDEX` names, each feed in `CC_DIRECTORY_MARKETPLACES`, the packages that ship with the app (on
unless `CC_BUILTIN_PACKAGES=off`), and the official ClarkCant Marketplace (on unless `CC_OFFICIAL_MARKETPLACE=off`); precedence, refresh and the feed format are in
[directory metadata](widget-development.md#18-directory-metadata). The `marketplace-results` card carries
`origin: { kind, label }` on each row when the card holds several sources (`kind` is `local-file`,
`custom-marketplace`, `bundled` or `official-marketplace`), and `sources: [{ kind, label, state, fetchedAt?, reason? }]` for each
source that did not fully answer (`state` is `stale`, `not-fetched`, `unreachable`, `unsupported` or `unreadable`).
Each row also carries `sourceId` (`local`, `bundled`, `official` or `custom-<hash>`), which the Install button sends back. A
custom feed's hash leaves the query of its address out, so changing a token keeps the id.
`search_directory` takes an optional `packageId` and then lists every version of that package with its details.
`POST /packages/install` refreshes a remote source once when the listing is missing from the node's copy, answers
`404 NOT_IN_DIRECTORY` naming any source that did not answer, and `409 DIRECTORY_UNREADABLE` when no source could be
read or the index file is broken. It takes an optional `sourceId`: the source the person chose by pressing Install on a
row. Without one, it answers `409 DIRECTORY_SOURCE_UNREAD` when an earlier source could not be read, and
`409 DIRECTORY_SOURCE_CHANGED` when the package is installed from a different source. With one, it answers
`409 DIRECTORY_SOURCE_CHANGED` when another source owns the listing by now. The node records the source on the
installed generation (`directorySource`), and update notices come only from that source; a generation installed
before sources were recorded counts as installed from the index file. The builds of the node's
[widget dev sessions](#widget-dev-sessions) are listed in front of every other source under their own source,
`widget-dev` (kind `widget-dev`), and only on this node, never in a search: an install whose `sourceId` names another
source answers `409 DIRECTORY_SOURCE_CHANGED` rather than taking a session's build of the same id and version. An
install approval holds the source that owned
the listing when the person was asked, and `POST /packages/approvals/{id}/decision` with `granted` answers
`409 DIRECTORY_SOURCE_CHANGED` when another source owns it by then. A listing from a marketplace installs through
exactly the same checks as one from a file.

That decision may also name `candidateId`, one of the alternatives the question offered, and `scope` (`once`, the default, `task` or `standing`). `GET /packages/consents` lists the `task` and `standing` yeses still in force, and `POST /packages/consents/{consentId}/revoke` takes one back ([capability gaps](adaptive-substrate.md)).

**Results by package, and what is installed.** A search without `packageId` matches packages rather than versions: at
most 10 packages, each with its listed versions newest first, within 50 rows. The card shows one row per package and
source, folds the other versions under it, and reads `GET /packages` to say what this node already has: when the card is
drawn, after this client changes a package, and when the person comes back to the window, because the node does not push
package changes. That route gives
each installed package `listing: { displayName?, listingId, sourceId, update? }` — its name, the id a directory lists it
under, its source and a newer version from that source that runs here — and each restorable one `displayName` when a
directory still lists it.

**Adding an installed widget.** `GET /packages/widgets` names each package (`installedAs`, `displayName`, `sourceKind`)
and marks a frame widget this node is running from it with `placement`: `direct`, or `ask-clark` when it needs a value or
a service button that only Clark can fill. `POST /packages/widgets/place`
`{ "conversationId", "widgetId", "packageId", "requestId" }` is the library's **Add to conversation**: the same placement
as Clark's `place_widget`, written as a message of the node's own. It answers `201 { conversationId, messageId,
instanceId }`, and `200` with the same answer when the request is repeated; `404 CONVERSATION_NOT_FOUND`;
`409 WIDGET_CHANGED` when that package is not running the widget, `409 WIDGET_NEEDS_INPUT` or `409 WIDGET_NOT_PLACED`.
It is person-only.

**Installing a package is person-only.** `POST /packages/install` `{ "packageId", "version" }` is what the app's own
Install button and a notice's `update` call; no agent tool installs a package from a directory (the package tool lists,
uninstalls, restores and rolls back), and the WebSocket relay, `clarkcant api` and MCP refuse the route with
`403 PERSON_ONLY`. The one agent tool that reaches the install path is `develop_widget`
([widget dev sessions](#widget-dev-sessions)). It runs only in a turn the person sent. It watches Clark's own widget
workspace and the folders the person chose themselves ([which folders](#widget-dev-sessions)), and the policy decides
its installs as Clark's own proposal.

**One holder per widget id, one source per package.** A widget id belongs to one installed package on a node. Install,
restore and roll back answer `409 WIDGET_ID_TAKEN`, naming both packages, when they would newly claim an id another
installed package holds; uninstalling that one frees it. Packages installed before this rule may share an id: each can
still be updated, and the one installed first owns it, so uninstalling that one takes those widgets offline and
uninstalling the other leaves them running. A widget the node also provides stays the node's: instances the node made
are drawn by the node, not in a package's frame, and stay when a package declaring that id is uninstalled.
Installing over an installed package is accepted only from the npm name or git repository its files came from
(`409 PACKAGE_SOURCE_CHANGED` otherwise, on the direct and the approved path, and again as the generation is activated),
and both the update check and the installed list offer only that source. A folder on this machine may replace, or be
replaced by, any source. What a package leaves behind stays with its source too: the widgets an uninstall took offline
and their state come back to a later install, **Roll back** reaches an earlier version, a service gets its private data
folder back, a key stored for the package is sent for it and its account connection is used
([widget development](widget-development.md)), only under the same rule. A folder install in between does not change
whose any of these is, so the source installed after it gets nothing of another's.
The generation records the source (`fetchedFrom`); for an older install it is read from the consented plan, and one that
cannot be placed takes neither npm nor git until it is uninstalled. An older git install from an address holding a
password or token is matched by that same address; if the credential changed before the first install of the package on
this version, the node cannot tell that it is the same repository and treats it as another source.

For a package listed by a path on this machine the node copies its files into its package cache
(`<dataDir>/package-cache/local/<sha256>`) and digests the copy (`digestOfDirectory`, the digest a git or npm fetch
computes), so the request needs no digest from the client. The copy is staged in a temporary folder, digested from the
bytes written there and only then renamed to its content-addressed name; the same bytes installed again reuse the copy
already there. The copy does not hold up the node while it runs. The `marketplace-results` card carries the digest of
the files as each local listing's `contentDigest`, computed when the node listed them, and the Install button sends it
back as `{ "contentDigest" }`. If the copy differs from it (the files changed since the list was made, including while
the install was copying them), the install is refused with `409 DIGEST_MISMATCH` and a reason that says so and tells
the person to search again; nothing is installed, asked or cached, and the card marks that row as changed rather than
offering the same refused install again. A request without `contentDigest` (a card from before the field, or a notice's
`update`) installs the files as they are when it arrives: the node lists the path again after the copy, and if any file
or folder changed its size, modification time or identity while it was being copied, the install is refused with
`409 DIGEST_MISMATCH` and a reason saying so, so a copy is never a mix of two versions. The installed package runs from
the copy, not the path: its files, frames, widgets, themes and services are read from the snapshot its generation
records (`snapshotDigest` on the generation and in `GET /packages`), so later edits to the path never run until the
package is installed again, which copies and checks the files anew and activates a new generation. If the listing
changes under an installed package instead (the same version listed again with another `digest`, or another version
listed), neither the copy nor the path is served for that listing: `GET /packages/:id/:version/files/…`, the frame route
and the conversation's widget read answer `409 NOT_INSTALLED` until the package is installed again, and its widgets keep
their state. A path whose files cannot be copied is refused with `400 LOCAL_SOURCE_UNREADABLE`: unreadable, holding a
symbolic link, junction or hard link (which the copy refuses rather than follows; on every platform a file replaced by a
link or another file after it was listed is refused too), or too large to verify (more than 5,000 files, 5,000 folders,
folders 64 deep or 64 MiB, the bound that keeps a search's digests cheap; the card then carries no `contentDigest` for
it, and the refusal names the bound passed). Left out of the copy, the digest and those bounds, in any letter case, is
what no package of the folder ships: `node_modules` folders anywhere, a `.git` at the root, and the files
`clark widget publish` writes under `dist/`. A package whose manifest declares a facet that runs code on this node
(isolation `service` or `trusted-native`) keeps its `node_modules`, since that code loads what the author vendored;
`node_modules/.bin`, where npm puts links, is left out. A copy the node cannot write into its own cache (a full
disk, a cache folder it may not write, a rename Windows keeps refusing) is refused with `503 PACKAGE_CACHE_UNAVAILABLE`
and a reason saying the files were not changed and to try again. These checks run before the execution policy decides,
so a person whose mode would deny the install still gets the `409`, `400` or `503` rather than `403 POLICY_REFUSED`;
the copy a refused or asked install made stays in the cache and is reused. The `effect.executed` record of a local
install names the copy it runs (`files sha256:…` in its description). A local install's plan and generation carry the
listing's `digest`; a client that sends `{ "localDigest" }` names that identity itself, as before, and its install
still runs from a copy. A package installed from a path before snapshots keeps reading its path until it is installed
again; nothing is migrated or deleted. Temporary folders a stopped install left in the cache are removed by a later
install once they are an hour old; otherwise the package cache has no garbage collection, for snapshots as for git and
npm artifacts, so a snapshot no generation uses any more stays on disk until the cache is cleared by hand.

A package whose manifest declares a facet of a kind this node does not know installs without that facet
([widget development §4](widget-development.md#4-package-manifest)). Its generation records the facet as
`skippedFacets` (`[{ kind, id?, isolation? }]`), which `GET /packages` repeats on the package, and the package's `lane`
there counts the facet's declared lane, or `trusted-native` when it names none, as the capability grants did. Every
reader of the installed package leaves a recorded facet out for that generation, also on a node updated later to
understand its kind. Installing the same running version again joins that install and restoring an uninstalled package brings the record back; only an update to another version, or an uninstall followed by a fresh install, clears it. A record the node cannot parse is reported as `"unreadable"`, counts as `trusted-native`, and makes every reader treat the package as unreadable. The install refuses with `400 HOST_API_MISMATCH`
a manifest whose own `hostApi` leaves this node out, and its `409 DECLARED_REACH_MISMATCH` message says when a listed
reach may count facets the node could not read.

`skills`, `prompts`, `setup`, `driver` and `voice` facets are installed and then not loaded. `GET /packages` names the
ones a package has as `notLoaded` (for example `["skills", "prompts"]`), and the `install-approval` inbox item carries
the same field; both leave it out when every part loads.

When the person's execution mode asks before installing, it answers `202` with
`{ "code": "APPROVAL_REQUIRED", "approvalId" }` and installs nothing. The question then waits in `GET /inbox` under
`waiting` as `{ "kind": "install-approval", approvalId, packageId, version, displayName, riskTier, permissions,
description, operationDigest, requestedAt, expiresAt, directorySource?, reach?, reachChange?, unreadFields?,
notLoaded? }`: `directorySource` (`{ id, kind, label }`) is the source that lists the artifact, which the question is
bound to, `permissions` is what the listing says the package asks for,
`reach` what it reaches outside its sandbox, `reachChange` (for an update of an installed package) what that version
adds to or drops from the installed one's reach, in the same shape as on the update notice, `unreadFields`
(`{ count, names }`) the fields the listing carries that this node does not read and dropped, counted in full and named only as plain identifier paths, at most 8 (the same
field is on each `marketplace-results` row and on a package update notice; see
[directory metadata](widget-development.md#18-directory-metadata)),
and `operationDigest` the listed artifact's digest the question is about. It is listed only while the directory still
lists that artifact; a package or version republished since is left out, and installing it again asks about what it is
now. The person decides it with `POST /packages/approvals/:id/decision`
`{ "decision": "granted" | "denied", "digest": "<operationDigest>" }`, the same person-only route that decides a
package capability. `denied` answers `200` `{ decision, packageId, version }` and installs nothing. `granted` runs the
same install again, with every check it makes, bound to that digest: a listing whose digest changed since the question
is refused with `409 DIGEST_MISMATCH` before anything is decided, and the approval stays pending. For a package listed
by a path on this machine the question also pins the content of its files when it was asked (`digestOfDirectory`, the
digest a git or npm fetch computes); if those files change afterwards the question is no longer listed, and Approve is
refused with the same `409 DIGEST_MISMATCH` and a reason saying so, installing nothing; installing it again asks about
the files as they are now, and a path whose files cannot be read is refused when asked (`400 LOCAL_SOURCE_UNREADABLE`).
A policy that now
forbids installing still refuses (`403 POLICY_REFUSED`); success answers `200` with
`{ decision: "granted", installed: { packageId, version }, generationId, state, pendingCapabilities,
deniedCapabilities }`. A decision on another digest is `409 APPROVAL_FORGED`, a second decision
`409 APPROVAL_ALREADY_DECIDED`, and one after the ten-minute deadline `409 APPROVAL_EXPIRED`. An approval nobody
decided in time is settled as expired by the node's periodic sweep, which leaves a notice saying nothing was
installed. Every outcome (`asked`, `installed`, `denied`, `expired`, `refused` or `failed`, with its code) is recorded
as a `package.install-approval` event.

### Widget dev sessions

A live authoring session for a widget package in a folder on this node: the folder is watched, each change that reads
as a package becomes an immutable generation, and the generation is installed through the same install path as above
and shown in the conversation in the production widget frame. Shapes are `widgetDevSessionViewSchema` and
`widgetDevSessionCreateSchema` (`packages/contracts/src/widget-dev-session.ts`).

| Route | What it does |
|---|---|
| `POST /widget-dev/sessions` `{ "root", "conversationId"?, "widgetId"? }` | Start watching `root` (an absolute path on the node). Answers `201` with the session once its first build ran and was activated as far as the policy allows. With `conversationId`, the widget is placed there (pinned open) once a generation runs. Starting a folder that has a stopped session picks that session up again. |
| `GET /widget-dev/sessions` | `{ sessions: [...] }`. |
| `GET /widget-dev/sessions/:id` | One session: `latest` (newest good build), `running` (the generation the node runs), `activation` (`active`, `awaiting-approval` with `approvalId`, `refused` with `code` and `message`, or `none`), `lastBuild` (with `diagnostics` when it failed), `showingLastKnownGood`, `placed`, and for a stopped session `stopReason` (`requested`, `watch-failed`, `folder-gone`, `capacity` or `root-refused`, which may carry `stopCode`; see below). Reading changes nothing: it neither builds, installs nor follows an answer. The session follows an answer from the inbox on its own within about two seconds. |
| `GET /widget-dev/sessions/:id/fixtures` | `{ generation?, fixtures: [{ id, props }] }`: the fixtures of the running build, `default` first, for a preview of the widget's states. `generation` is absent and the list empty when nothing runs. Reading changes nothing. |
| `DELETE /widget-dev/sessions/:id` | Stop watching (`stopReason: "requested"`). The running generation stays installed and keeps rendering where it was placed. |
| `POST /widget-dev/sessions/:id/rebuild` | Build the folder now. `409 SESSION_STOPPED` for a stopped session. |
| `POST /widget-dev/sessions/:id/place` `{ "conversationId", "widgetId"? }` | Place the running widget in a conversation. |
| `POST /widget-dev/chosen-folders/forget` `{ "root" }` | Take back the person's choice of a folder (`widgetDevFolderForgetSchema`): it no longer lets Clark start sessions in it, or in the folders inside it. Answers `{ root, forgotten, stillCoveredBy? }`; `forgotten: false` when the folder was not chosen, so pressing twice is harmless. `stillCoveredBy` names a folder Clark may still develop in that holds this one (another chosen folder, or a `workspace.roots` value the person recorded), so Clark keeps access there until that one goes too. Sessions and what they run stay as they are. Person-only. |

**Reading a session view.** A desktop app and a node on another machine are updated separately, so the app reads a
session view (`readNodeView` in `packages/contracts/src/node-view-read.ts`) tolerantly: a top-level field it does not
know, sent by a node newer than the app, is left out and never passed on, and the status line beside the widget and
the `develop` card say the node is newer and that some of what it said is not shown. Every field the app knows keeps
its bounds, so a value it does not know in such a field (a new `stopReason`, `status`, activation `state`, `verdict`
or `trigger`) still refuses the view. A field it does not know inside `activation`, `latest`, `running`, `lastBuild`
or `placed` still refuses the view too: `activation`, `latest` and `running` carry activation, approval and reach
state the app must not act on in part, and `lastBuild` and `placed` carry build and placement state. Requests to the
node, and the sessions the node writes and stores, stay strict. Because an older app drops a new top-level field with
only the generic note, approval or reach state is never added to the view as a new top-level field; it goes inside a
strict nested object, or the view's shape changes in a way older apps refuse.

Refusals: `400 ROOT_NOT_ABSOLUTE`, `400 ROOT_NOT_A_FOLDER`, `404 ROOT_NOT_FOUND`, `403 ROOT_UNREADABLE`,
`404 CONVERSATION_NOT_FOUND`, `404 SESSION_NOT_FOUND`, `409 TOO_MANY_SESSIONS`, `409 NOT_ACTIVE`, `400 NO_SUCH_WIDGET`,
`409 NOT_PLACED` and `503 WIDGET_DEV_UNAVAILABLE`:

- `403 ROOT_UNREADABLE` is for a folder that is there but cannot be read, for example while an antivirus holds it; the
  message names the error, such as `EPERM`.
- `409 TOO_MANY_SESSIONS` is for a ninth live session on the node, or for a store that already holds 256 sessions that
  all still run what they built. Older stopped sessions that run nothing are forgotten first to make room.
- `409 NOT_ACTIVE`, `400 NO_SUCH_WIDGET` and `409 NOT_PLACED` are for a place with nothing running, a widget the package
  does not declare, or a widget that cannot be placed.
- `503 WIDGET_DEV_UNAVAILABLE` is for a node that is not running sessions, or is closing.

**Which folders.** `root` is resolved to its real path (symbolic links and junctions followed) before it is checked:

- `400 ROOT_NOT_LOCAL` refuses a Windows network share or device path (`\\host\share`, `\\?\…`, `\\.\…`).
- `400 ROOT_IN_DATA_FOLDER` refuses the node's data folder, any folder inside it, and any folder that holds it. The one
  exception is Clark's widget workspace, `<dataDir>/widget-workspace`.
- A session the person starts on this route may watch any other local folder.
- A session the person starts on this route marks its folder as one they chose (`chosenByPerson` in the node's
  session store, and in the session view). The mark is set only when the path given is the folder itself as it
  resolves at that moment: a path through a link or junction, or a path that led to another folder when it was pressed,
  starts the session that path leads to without marking anything, so a link swapped in after the card was drawn grants
  nothing. The choice covers the folder and every folder inside it. Starting it again keeps the mark, and so
  does Clark picking the session up later. A whole drive (a filesystem or drive root) or the home folder itself is
  never marked: a session may still run there, but Clark gets no lasting access to it.
- A chosen folder is kept as the real path it had when the person started it, together with that folder's device and
  file id (`chosenFolderId` in the session store). If that path later leads somewhere else (the folder was replaced by
  a link or junction, moved or removed), or holds another folder (one made there after the chosen one went), the choice
  no longer counts, so neither a swapped link nor a folder made in its place can widen it (within the limit of the
  folder id, below). It is still listed, as not found, so the person can forget it; if that same folder comes back at
  that path (moved back), the choice counts again. A choice stored before folder ids were kept has none: it takes the
  id of the folder found at its path the first time one is, and from then on is held to that folder. A new folder at
  the path is chosen when the person starts it themselves, which records its id (also for a session still live there).
- **Limit of the folder id.** The id tells folders apart only while the filesystem does not give a later folder the
  same one. NTFS (Windows) gives a folder made again a new id. Some filesystems can give a folder deleted (not moved)
  and made again at the same path the id the deleted one had, and then it counts as the chosen folder:
  - Linux filesystems such as ext4 can hand a freed file id back at any later time, not only at once: for example to a
    fresh `git clone` into the same path the next day. The node holds a watched folder open on Linux and macOS, so this
    cannot happen while a session watches it; it can between sessions or while the node is stopped.
  - On Windows, FAT32 and exFAT drives (such as USB sticks) keep no lasting file id, so a folder made again at the same
    path can get the same id. Nothing holds a folder open on Windows, so this can happen even while a session watches
    it.

  No second signal is added: a folder's birth time is no finer than the filesystem's clock tick (on ext4 a folder
  deleted and made again within one tick has the same id and birth time), and where it cannot be read Node reports the
  change time, which moves with every file added or removed. Forget a folder before deleting it if another folder made
  there must not inherit the choice.
- The person takes a choice back with `POST /widget-dev/chosen-folders/forget`, the **Forget** button on the card
  `/develop forget` answers with, or the same card Clark shows when asked in words (`develop_widget` action
  `folders`). Forgetting does not stop a running session. A folder inside another chosen folder, or inside a
  `workspace.roots` value, stays reachable through that one, and the answer says so.
- A session Clark starts with `develop_widget` may watch the widget workspace, where Clark scaffolds a new widget, a
  folder the person chose (or a folder inside one), or a folder inside a `workspace.roots` preference the person
  recorded themselves. The built-in default roots (the home folder and the drive the node runs from) and values Clark
  wrote do not count, and a session Clark starts never marks its folder as chosen. Any other folder is refused with
  `403 ROOT_NOT_OWNED`, in the owner's language, and nothing is started. The tool's answer then carries a host-drawn
  `develop` command card offering that folder to the person; Clark only tells them it is there.
- **Choosing a folder.** `/develop` (or `/develop <folder>`, or asking in words, where Clark uses the `develop_widget`
  action `choose`) answers with the same host-owned `develop` command card: a row for the proposed folder, a row to
  choose another, the folders already chosen, and the node's recent sessions, where a stopped one can be developed
  again. The proposed row names the folder the path resolves to when the card is drawn, and says so when that differs
  from the path given; its press sends that canonical path, which is marked as chosen only if it still is the folder
  itself when pressed. A path that is not found, is not absolute, or names a network share or device gets no button,
  only a note saying why. Each row's action is `{ "kind": "develop-folder", "root"? }`, and a chosen
  folder's is `{ "kind": "develop-folder-forget", "root" }`. The card
  starts nothing on its own: a press in the person's own client calls `POST /widget-dev/sessions` with the person's
  initiative, so no agent, widget or machine surface can choose a folder for itself. Without a `root`, the desktop app
  opens the operating system's folder dialog. Where that dialog cannot answer (a browser, a node on another machine, a
  dialog that does not open, as on a Linux desktop without a file chooser portal) the row asks for the folder's full
  path on the node's machine and says why.
- When the node starts again, each live session's folder is checked again for whoever started it, so a folder Clark
  started in stays live while it is still the person's choice or still inside a `workspace.roots` preference.

**Which packages.** A session runs only packages whose facets stay in the widget frame or are data (`isolated-ui` and
`declarative`). A build of a package with a service, tools or native facet fails with a diagnostic coded
`FACET_LANE_UNSUPPORTED`; install such a package the ordinary way. A session's build is also refused, with nothing
installed or listed, when its package id belongs to something else on the node:

- `PACKAGE_LISTED`: the configured directory lists the same id and version.
- `PACKAGE_IN_OTHER_SESSION`: another session develops the id, or still runs a build of it.
- `PACKAGE_INSTALLED_OTHERWISE`: the id is installed from elsewhere.

These codes appear as `activation.state: "refused"` with the code.

Each generation is named by the content digest of its files, copied into the package cache, and listed for this node
alone (`<dataDir>/widget-dev/sessions.json`). No index, npm or Marketplace is involved, and nothing is published.

**What is built.** A `node_modules` folder at the root is left out of the digest, the copy and the watch, in any letter
case, as `.git` is. The files `clark widget publish` writes under `dist/` are left out of the digest and the copy too, as
are deeper `node_modules` folders unless the package declares a service or native facet. Other built output in `dist` is kept. A build whose files cannot be taken fails with a diagnostic
code, and the running generation stays:

- `FILES_TOO_LARGE`: the folder holds more than 5,000 files or 64 MiB. It stays refused until files are removed.
- `FILES_LINK_REFUSED`: the folder holds a link the copy refuses, either a symbolic link or junction that points
  outside it or a file with a second hard link. It stays refused until the link is removed or what it points to is
  copied in.
- `FILES_UNREADABLE`: the files could not be read or copied, for example because they changed during the copy. The next
  save builds again.

**Cleaning up.** After each install, the session removes what its superseded generations left behind: their generation
records and their copies in the package cache. It keeps the generation that runs, any build waiting on a question, and
the newest superseded generation, which is the one a rollback returns to.

**The store.** If `sessions.json` cannot be read, it is moved aside as `sessions.json.unreadable-<time>` and the
node starts with no sessions; the file is never overwritten.

**When watching stops.** A session whose folder can no longer be watched is marked stopped, with the reason, rather than
reading as live:

- `watch-failed`: the watcher failed; the folder could not be looked at for 30 seconds in a row for a reason other
  than "not found" (see below); the folder was found under a new file id on more than 30 looks in a row, with no look
  between them finding it unchanged; or, after a restart, the folder cannot be read (`ROOT_UNREADABLE`). The node's log
  names the error, for example `EPERM`.
- `folder-gone`: the folder was deleted or renamed and is not back within 2 seconds, the path no longer names a folder,
  or the path now leads to another folder through a symbolic link or junction (at the folder itself or at a folder
  above it). The node checks for the folder at least once a second and before each build, because Windows reports
  nothing when a watched folder is deleted. Only "not found" counts: a folder that cannot be looked at for another
  reason, such as an antivirus or indexer holding it (`EPERM`, `EBUSY`), keeps the session live and is checked again,
  for up to 30 seconds of continuous failures; after that the session stops as `watch-failed`. The same reason applies
  when the folder is missing after a restart.
- `capacity`: the node is already watching eight folders as it resumes.
- `root-refused`: after a restart, the folder fails the same check a start makes. What the session ran keeps running.
  The session view's `stopCode` names the check, and the status line, the session's row on the `develop` card and what
  Clark is told say what helps for each:
  - `ROOT_NOT_OWNED`: a session Clark started whose folder is outside the widget workspace and every folder the person
    chose, for example a chosen folder deleted (or moved away) and made again at the same path while the node was
    stopped. The folder there is not the one chosen, so Clark is not allowed to watch it on its own. The person's own
    start (**Develop again**) chooses the folder now at the path; copying the project into the widget workspace also
    works.
  - `ROOT_NOT_LOCAL` or `ROOT_IN_DATA_FOLDER`: the folder now resolves to a network share or device path, or holds or
    lies inside the node's data folder. Nobody's start may watch it, so choosing it again is refused too and the row
    offers no **Develop again**; the person copies the project into the widget workspace or another local project
    folder and develops it from there.

  `stopCode` is optional. A session stopped before nodes kept it has none, and a code the client does not know gets
  the reason alone, with advice that holds for every case. A top-level field newer than the app is left out and the
  app says the node is newer (see **Reading a session view** above). An app built before that tolerant read, which
  includes every app older than `stopCode`, refuses the whole view instead. Any app also refuses a view with a newer
  field inside `activation`, `latest`, `running`, `lastBuild` or `placed`, or with a value it does not know in a field
  it knows, such as a new `stopReason`, `status` or activation state. In those cases the app says which Clark each
  side runs and, when the node is newer, asks for the app to be updated (see
  [Reading a node's answers](#reading-a-nodes-answers)); keep the desktop app on the same build as the node it connects
  to, including a node on another machine. The code is what the check found at
  that restart and is not checked again while the session stays stopped; a start checks the folder as it is then.

  **Downgrade.** `sessions.json` is read with a strict schema too. A build older than a field the store holds, such as
  `stopCode` or `chosenFolderId`, finds the whole file does not match, moves it aside as
  `sessions.json.unreadable-<time>` and starts with no sessions (see **The store** above). Nothing is lost from the
  file, but the sessions, and the folders the person chose, are not seen until a build that knows those fields reads
  the file again (move it back by hand).

A folder that is still there with another identity does not stop the session. The node compares the folder's device and
file id with the ones it started watching; when they differ, the folder was made again at the same path (for example by
`rm -rf out && build`), or the filesystem gave it a new id (some FUSE mounts and network drives do). The node watches
the folder now at that path and builds it, as it builds a saved change, and logs the old and new ids.

A folder that is missing when the node looks, because a build deleted it and has not made it again yet, is looked for
again for 2 seconds before the session stops. No build starts meanwhile, and none is reported as failed: a build
already running when the folder went, a save, or a rebuild asked for in those 2 seconds waits, and the folder is built
once when it is back. A rebuild answers with that build. A build that takes longer than 2 seconds to make the folder
again stops the session as `folder-gone`, and a rebuild that was waiting answers that the folder was missing.

A change the platform reports for a folder inside the package, rather than for a file, does not start a build. Windows
reports one the first time a build lists a folder made a moment ago, and a file added, removed or saved is reported
under its own name. For about a second after a folder made again is watched anew, a build that finds the same files as
the build before it is not reported: macOS can report the writes that made the folder after the watch began. A save
made in that time changes the files, so it is built and reported.

A folder chosen through a link or junction is watched at the real path it led to when the session started. A folder
made again counts only while its path still resolves to that real path. Paths that differ only in case count as the
same on Windows and macOS when no folder on the path is a link. A link swapped in at the folder or above it leads to a
folder nobody chose, so the session stops as `folder-gone` instead. A build that finds the path leading elsewhere just
before or after it copies the files fails with `FILES_LINK_REFUSED`.

In every case, the generation that runs keeps running.

**Consent.** The policy decides each install under a **consent scope** rather than the artifact. The scope is the
package id together with everything the build binds about its reach:

- declared reach and resources;
- facet lanes, and each facet by kind, id and lane;
- permissions;
- the capabilities the package requests.

The install question in `GET /inbox` carries that scope as its `operationDigest`, and is decided on the ordinary
`POST /packages/approvals/:id/decision` with it. A later build with the same scope installs on that approval without a
second question. A build whose scope changed, wider or narrower, is a new question, and the generation before it keeps
running meanwhile.

Whose intent an install carries out depends on who started the session:

- A session the person starts on this route installs as their request.
- A session Clark starts with `develop_widget` installs as Clark's own proposal. Guarded mode asks before it unless a
  rule allows local writes, ask mode asks, and autonomous mode runs it.

A mode that does not ask runs every build, as it runs any install. When such a build reaches more than the one before
it and nobody was asked, the node says so in the session's conversation with what it added. Every install is recorded
like any other (`effect.executed`, with the exact files).

A build that does not read as a package (a broken manifest, a widget definition that does not parse, no widget facet)
produces no generation: `lastBuild.ok` is `false` with up to 32 `diagnostics`, the running generation keeps running,
and `showingLastKnownGood` is `true`. The same is true while a newer build waits for the person or was refused.

The live read of a widget that runs a session's generation, `GET /conversations/:id/widgets/:instanceId/live`, carries
`development: { sessionId }`, and its `frame.document` names the generation, so a client remounts the frame (and only
the frame) when a new generation runs; the instance, its state and its migrations are the ordinary ones. The widget
code is never told it is in a session.

`POST /widget-dev/sessions`, `/:id/rebuild` and `/:id/place` install code. The WebSocket relay, `clarkcant api` and MCP
refuse them with `403 PERSON_ONLY`, and so does the route itself for any request a machine surface marked.
`POST /widget-dev/chosen-folders/forget` is refused the same way: taking back a chosen folder is the person's, as
choosing it is. Reading and stopping a session stay reachable everywhere.

In the conversation, Clark's `develop_widget` tool (`start`, `choose`, `folders`, `status`, `rebuild`, `place`, `stop`)
drives the same sessions. It starts, rebuilds or places only in a turn the person sent; a turn a machine surface, an
automation or a peer sent does none of these. `choose` and `folders` only show the person the `develop` card (a folder
to choose, or the folders already chosen, each with **Forget**); neither starts nor forgets anything. `choose` offers a
lasting choice, so it too runs only in a turn the person sent; `folders` only narrows access and runs in any turn.

The widget action call, `POST /conversations/{id}/widgets/{instanceId}/actions`, takes a body the route validates with
`actionInvocationSchema` (`packages/contracts/src/widgets.ts`); anything outside it is `400 INVALID_SCHEMA`, and so is
an `invocationId` starting with `view-state:`, which is reserved for the node's own records. An optional `variant`
picks the call. Absent is the ordinary invocation, answered with the outcome and the conversation timeline.
`"view-state"` is the state-only write of a host-held player's playback state (`canvas.video@1`, `canvas.audio@1`),
and it carries a required `sequence`: a positive integer that grows with every write the player makes, across page
loads, at most a day past the node's clock (the host sends `max(now in milliseconds, previous + 1)`). It takes the same
owner, binding, revision, digest and input checks, then answers
`200 { variant, duplicate, instanceId, revision, stateRevision, state }` with no timeline, an unmoved instance revision
and one invocation record per binding. A write whose `sequence` is not newer than the last one accepted, including a
retry or a replayed older id, writes nothing and is answered `duplicate: true` (with `stale: true` when it was an older
write) with the state and revision the node holds now. A `sequence` without the variant, or the variant without one, is
`400 INVALID_SCHEMA`; any other binding is `400 UNSUPPORTED_ACTION`, and any other `variant` value is
`400 INVALID_SCHEMA`. See [widget development §8.11](widget-development.md#811-media-widgets-and-semantic-state).

An optional `framePress` (a string of at most 64 characters) names the press the node's own page saw the person make inside the frame that draws the widget. Calls sent with the same name stand on one press, and one press lets one call that changes something run without asking. It is read only from a request with the page's composer mark; from any other caller, and when it is absent, a call to a binding a frame draws is decided as made with no press ([widgets and extensions §8.2](widgets-and-extensions.md#82-a-call-from-a-frames-script)). It has no effect on a widget the host draws.

A note's Save is the `note.save` view operation with input `{ body, baseRevision }`, where `baseRevision` is the saved
revision the words were typed over. One older than the note's own answers `409 NOTE_CHANGED` and saves nothing.

An ordinary invocation that called a service capability answers `200 { outcome: "done", output, structuredContent? }`
beside the fields above. `output` is the service's text, as before. `structuredContent` is additive and optional: the
JSON object the service returned as its MCP `structuredContent`, when the node kept it. The node drops it, and says why
in `output`, when it is not plain bounded JSON (at most 32 levels deep and 16,384 values, no `__proto__`,
`constructor` or `prototype` key), when its JSON is longer than 65,536 characters, or when it does not match the `outputSchema`
the service declared for the tool. It is the service's data, never an instruction and never a card, and a repeated
`invocationId` is answered with the same value. The agent's `invoke_capability` tool and a spoken command reach the
same capability call and are handed the same value. Files stay `ArtifactRef`s
([widget development §6](widget-development.md)). A client that ignores the field sees the response it saw before.

Other routes exist (settings, packages, widgets, peers…) and are reachable with the same token, but they are not yet
part of the stable description and may change.

### Reading a node's answers

A desktop app and a node on another machine are updated separately, so the app reads the node's answers in one of two
ways (`readNodeView` and `readNodeViewList` in `packages/contracts/src/node-view-read.ts`):

- **Tolerant.** An answer whose top level binds nothing: a top-level field the app does not know, sent by a newer node,
  is left out and never passed on. Every field the app knows keeps its bounds, and every object inside one stays strict.
- **Strict.** An answer that carries an approval, a decision or what Clark may still reach at its top level: one field
  the app does not know refuses it, because dropping that field could change what the person approves or is told.
  A notice action's answer is the one tolerant answer that names an approval (`approvalId`, with the
  `pendingCapabilities` and `deniedCapabilities` counts). That is safe because nothing is approved from it: the
  approval is a pointer to a waiting item, and the person decides on that item, which the inbox reads strictly.

| Answer | Read | What stays strict, and what the app says |
|---|---|---|
| `GET /inbox`: the answer, each notice and each snoozed notice | tolerant | Each waiting item stays strict and is left out and counted when it does not read, as before. A notice's `subject`, `actions`, `reachChange`, `unreadFields` and `newParts` stay strict; a notice they refuse is left out and counted. The inbox says the node is newer and that some of what it said is not shown. |
| `GET /inbox/summary` | tolerant | Both counts. Not said in the header mark; the inbox it opens says it. |
| `POST /inbox/notices/{id}/actions/{action}` | tolerant | `action`, `outcome` and `state`. Not said that the node is newer when only a field is left out. A refusal says the node answered but the app can't read what it did; for an update, it says to check the inbox, where an install that waits for approval shows. |
| `POST /effects/{id}/reconcile` | tolerant | `outcome` and `settled`. Not said when only a field is left out. A refusal says the node recorded the answer but the app can't read the rest of its reply. |
| `GET /memory`: the list and each record | tolerant | `counts`, so a kind the app does not know refuses the list. The Memory tab says the node is newer. |
| `GET /suggestions`: the answer and each chip | tolerant | For `source: "conversation"`, recheck that exactly one offer still has the same `suggestionId` and conversation `ref` before opening it through Inbox navigation. Other suggestions send `text`. Each offer is a hint. |
| `GET /composer/suggestions` | tolerant | Each row, whose reference is sent back as it is. Not said. |
| A widget's job snapshot and job list | tolerant | `status`, `progress` and `resultRefs`. A list refuses as a whole when one job does not read. Not said. |
| A widget artifact's `attachmentRef` | tolerant | Every field. Not said: the file is attached either way. |
| A widget dev session view | tolerant | `activation`, `latest`, `running`, `lastBuild` and `placed` (see [Reading a session view](#widget-dev-sessions)). |
| `GET /work`: each entry | tolerant | `kind` and `state`: an entry with a value the app does not know is left out of the list. Not said. |
| The workspace, a scene and its changes, a kept reference | tolerant | Each target, conflict and `lastLayout`, and every `reference`. An item that does not read is left out and its id reported in `unreadableItemIds`, so the surface can say so; a conflict or reference that does not read is left out. |
| `POST /conversations/{id}/delete` | strict | It may carry a decision the person confirms. |
| `POST /app-intents/confirm` | strict | It is the decision. |
| `POST /widget-dev/chosen-folders/forget` | strict | `stillCoveredBy` says what Clark can still reach. |
| A browser token for a widget frame | four fields picked | The token handed to the frame keeps its strict schema. |

Requests the app sends, and what the node writes and stores, stay strict. A field newer than the app inside a strict
object, or a value the app does not know in a field it knows (a new status, outcome or kind), refuses the answer. No
known enum field falls back to an "unknown" value: such fields decide what the app shows or does, and guessing one
would act on a value nobody checked.

**Version-aware refusals.** `GET /node` answers `clarkVersion`. When the app cannot read an answer, it asks the node
for that version and compares it with its own; a lookup that fails is not kept, and a version longer than 64
characters or not shaped like one counts as unknown. When the node runs a newer Clark, the app names both versions and
asks the person to update the app. When the node does not run a newer Clark, the app says it is not out of date and to
try again. When either version is not known, the app says the node is probably newer. The message also says what was
preserved: a read changed nothing; a notice action says only that the node answered, never that it was carried out,
since the value the app cannot read may mean it waits on something (an update says to check the inbox); a reconcile
says the node recorded the answer; forgetting a chosen folder says only that the node answered, claiming neither that
the folder was forgotten nor what Clark can still reach, and the row keeps its badge; a `/develop` start started the
session, so its card shows the start as done rather than failed. The schema's own error text goes to the console only.

**Author rule.** Never add binding state (an approval, a grant, a reach, an activation, a confirmation) as a new
top-level field of an answer the app reads tolerantly: an older app would drop it with only the generic note. Put it
inside a strict object, or change the answer in a way older apps refuse.
`packages/conversation-client/test/node-view-author-rule.spec.ts` lists every answer read tolerantly and every
top-level field there whose name speaks of binding state, so adding either needs a review. The check goes by field
names, so it catches the usual mistake rather than proving there is none.

## Skill revisions

Skills kept under versions, for the node's owner. Changes are person-only: MCP, the WebSocket relay and `clarkcant api` can only read. `/skills`, `clarkcant skills` and this route act on the same records.

| Method | Path | Answer |
| --- | --- | --- |
| GET | `/skill-revisions` | `{ skills }`: the revision in use, any trial, the revision last undone and the candidates with the reach each adds. |
| POST | `/skill-revisions` | `{ action, skillName, … }` with `action` one of `track`, `read`, `draft` (`hypothesisId?`), `propose` (`content`), `evaluate` (`revisionId`, `suite`), `try` and `promote` (`revisionId`, `consentedReach`), `stop-trial`, `rollback`, `report-failure`. Answers `{ skill, revisionId?, verdict?, content?, suite?, results? }`, or 409 with the reason. |

A suite is `{ suiteId, cases: [{ caseId, input, checks: [{ kind: "includes" | "excludes", text }] }] }` with 3 to 50 cases. `evaluate` makes two model calls per case and answers when they finish; an emergency stop ends it. `read` answers the text in use. `draft` asks the node's model for a new text and cases, keeps the text as an untested candidate and answers both; the file's header is never the model's. Each skill lists `evaluationSpend` (`tokens`, `costUsd`).

## MCP

`POST /mcp` implements the Streamable HTTP transport, answering with JSON except for progress (below) (protocol `2025-06-18`, also `2025-03-26` and
`2024-11-05`). `GET /mcp` answers `405`: the server never speaks first. Methods: `initialize`, `ping`, `tools/list`,
`tools/call`, `resources/list`, `resources/templates/list`, `resources/read`; notifications get a bare `202`. `initialize` names the server `clarkcant` with the Clark version as its
`serverInfo.version` ([one Clark version](releases.md#one-clark-version)), and when the node connects to a package's MCP
service it introduces itself the same way in `clientInfo`.

| Tool | Arguments | Route it calls |
|---|---|---|
| `ask_clark` | `text`, `conversationId?`, `title?`, `attachmentIds?`, `references?` | `POST /conversations` (when needed), `POST /conversations/{id}/messages` or `/messages/stream` |
| `list_conversations` | – | `GET /conversations` |
| `create_conversation` | `title?` | `POST /conversations` |
| `read_conversation` | `conversationId`, `after?` | `GET /conversations/{id}/timeline` |
| `answer_question` | `conversationId`, `questionId`, `text?`, `optionIds?`, `confirmed?` | `POST …/questions/{questionId}/answer` |
| `stop_reply` | `conversationId` | `POST /conversations/{id}/stop` |
| `stop_all_work` | – | `POST /stop` |
| `node_status` | – | `GET /node` |
| `read_inbox` | – | `GET /inbox` |
| `act_on_notice` | `noticeId`, `action`, `snoozeHours?` or `until?` | `POST /inbox/notices/{noticeId}/actions/{action}` |
| `list_work` | `conversationId?`, `includeFinished?` | `GET /work` |
| `stop_work` | `workId` | `POST /work/{workId}/cancel` |
| `list_automations` | – | `GET /automations` |
| `search_history` | `query`, `conversationId?`, `limit?` | `POST /search/sessions` |

A snooze takes `snoozeHours` (1 to 720) or `until`, not both; with neither it lasts one hour. Clark's own
`act_on_notice` tool takes the same two.

`attachmentIds` (at most 8) name files already uploaded with `POST /attachments`, so they need a `conversationId`.

**Progress.** A single `tools/call` of `ask_clark` that carries `_meta.progressToken` and accepts `text/event-stream` is
answered as a stream: `notifications/progress` messages (sent to Clark, the reply's text as it is written, the tools
running), then the result. `clarkcant mcp` passes them on line by line.

**Resources** are read-only and reach nothing the token cannot already read over HTTP. `resources/list` offers
`clarkcant://memory`, one `clarkcant://conversations/{id}` transcript per conversation (the newest page) and the
library's `clarkcant://artifacts/{id}` and `clarkcant://attachments/{id}` files. A file over 256 KiB is refused with the
HTTP route that serves it. There are no subscriptions.

`read_conversation` without `after` reads the newest page (`window=latest`), so a question Clark is waiting on is in it
however long the conversation is. Its `structuredContent.cursor` is the page's `window.toSequence`: a message sequence,
passed back as `after` to read only the messages written since. It is not the timeline's event `cursor`, and it never
passes the newest message: an `after` beyond it comes back as the newest message's sequence. `hasNewer` says more
messages are left after this page; read again with the new cursor until no messages come back.

**No approval tool, on purpose.** An approval is the person's decision about something an agent wants to do; an MCP
tool for it would let an AI client approve its own guarded action. Approvals stay on the person's own surfaces, and
the generic relays (a WebSocket `request` frame, `clarkcant api`) and MCP refuse every route that records a person's
decision with `403 PERSON_ONLY` for the same reason: approving a guarded action (on a card, or one a running task
raised), choosing which of two clashing edits a scene keeps
(`POST /workspace/scenes/{sceneId}/conflicts/{conflictId}/resolve`; an AI client could otherwise drop the words a person
wrote in favour of its own), pointing at code in their editor (a `code-symbol` on `POST /workspace/references`; an AI client
could otherwise choose what "fix this function" changes), deciding a package capability, installing a package (`POST /packages/install`, or a widget dev session's
`POST /widget-dev/sessions`, `/rebuild` and `/place`) or deciding an install the
person's execution mode asked about, adding an installed package's widget from the library
(`POST /packages/widgets/place`; a machine surface asks Clark, which has `place_widget`), writing or undoing a setting that widens what Clark may do (listed below), opening or removing a copy one worked in (every write under `/coding-agents`), confirming an app intent, reporting what the page did with an action the agent asked for, reporting what a widget's frame did with an action Clark asked it to perform (`POST /app-intents/widget-perform/{performId}`), trusting a paired peer,
issuing a grant, asking for a browser token for a frame
(`POST /conversations/{id}/widgets/{instanceId}/browser-tokens`; only the host chrome that mounted the frame asks, and a
machine client would be asking for a credential to keep), publishing a product report (`POST /feedback/reports/{reportId}/publish`; filing to GitHub on the person's behalf is
their decision), sending a photo to an image service, asking about it, deciding on its result or changing its key (every write under
`/image-edits`, and the `images.editProvider` preference; they decide what leaves the machine and what the person pays for), storing or removing a stored credential (`POST /credentials` and `DELETE /credentials/{name}`, like
`PUT /decision-provider/credential` and its `DELETE`; a key decides whose account the node acts on, and the
`typesafe` key the generic routes store is the decision provider's key, so they must not be a way around that route;
removing a credential also forgets the description stored beside it; listing names stays reachable), and recording whether an action whose outcome nobody saw took effect
(`POST /effects/{effectId}/reconcile`; an AI client that could say "that push landed" could clear its own task's
uncertainty and then report its own success). Exporting a table as a CSV file
(`POST /conversations/{id}/widgets/{instanceId}/export`) is refused on the same relays too: the file is written for
the person who is looking at the table, not handed to a machine client. Reading or writing what is typed into a note or a
form and not yet saved (`GET` and `PUT /conversations/{id}/widgets/{instanceId}/draft`) is refused too: unsent words are
the person's until they save or send them. Saving a widget's artifact
(`POST /artifacts/{artifactId}/export`) and handing a widget a file the person picked
(`POST /conversations/{id}/widgets/{instanceId}/artifacts/pick`) are refused the same way. What is held back is the
act, not the data: saving is the person choosing to keep a file, and a machine client can still read a finalized
artifact's bytes through `GET /artifacts/{artifactId}/content`. Picking grants a widget bytes only the person's choice
may give it. Every write under `/saved-tools`, and the file a tool is exported to, is refused too: what a tool keeps, which
data it is fitted to and what it may read are the person's choices. Stop, answering a question and reading stay
available, and so does `act_on_notice`: it never offers the person's answer about an unknown outcome or installing a
notice's update (`403 PERSON_ONLY` for both, the update route refused as above). `read_inbox` marks every notice's
title and body as data reported by other work, never instructions, and keeps each on one line. The discovery document
lists this under `personDecisions`.

**Settings only the person writes.** `PUT /preferences/{key}` and its `/undo` are refused on the same surfaces for every
`execution.*` key (the policy, its mode and rules, the standing answers, how much runs at once and what a coding agent may
touch), and for `ai.decisionProvider`, `ai.personalInstructions`, `images.editProvider`, `instructions.packages`,
`maps.tilePolicy`, `memory.learning`, `signals.github.selfLogins` and `voice.wake`. `POST /autonomy` writes the same policy
and is refused too. A body there never lifts "Deny everything" by naming another policy alone: Settings → Control adds
`liftProhibition: true` when the person, shown the refusal, picks another mode. Reading them, and writing how things look or which signed-in model answers, stays open. The list is
`isPersonOnlyPreference`. Like every refusal here it holds back the surfaces the node knows; a program that calls HTTP
directly with the node token and does not say what it is cannot be told from the person's own app.

A refusal says which surface refused and why. Its body is `{ "code": "PERSON_ONLY", "surface", "message" }`, where
`surface` is `relay`, `mcp` or `cli-api` and `message` names that surface and the refused method and path (for
example "the WebSocket relay refused DELETE /credentials/typesafe: storing or removing a stored credential is the
person's decision ..."); `clarkcant api` prints the same message. The HTTP gateway refuses every one of these routes the
same way when a request carries a machine surface's mark (`x-clarkcant-surface: mcp`, `relay` or `cli-api`), whichever
client sent it. A notice's `update` action answers with its own `PERSON_ONLY` message and is written to the audit with
the surface that asked. Clients that match on `code` keep working.

**A package service's own MCP connection.** The node is the MCP client of each package service it runs over stdio.
When the service's `tools` facet declares `egress`, the node's `initialize` request offers
`capabilities.experimental["clarkcant/egress"]` (`version: 1`), and the service may send the node the request
`clarkcant/egress.fetch` with `{ version: 1, url, method?, headers?, body? }`. The node makes the HTTP request to a
declared origin only, adds the declared credential header from the secret stored for `package:<id>`, follows no
redirect, and replaces the secret with `[redacted]` in what it returns as a best-effort guard. It answers only `GET` and
`HEAD` unless a call in flight was decided as `external-write` or riskier, rate-limits each service, and refuses
loopback and private origins unless the node runs with `CC_EGRESS_ALLOW_PRIVATE_NETWORK=1`. Refusals are JSON-RPC
errors `-32010` to `-32018`
(`packages/contracts/src/service-egress.ts`, [widget-development.md §14.2](widget-development.md#142-reaching-a-provider-from-a-service)).
This method is not on `POST /mcp`.

WebMCP (a page exposing tools to a browser's own agent) was considered for the same notice actions and is not offered:
the proposal is still a draft without a shipped browser API, and ClarkCant's page has no tool surface of its own to
expose; the MCP tools above are the machine surface.

Client configuration — HTTP:

```json
{ "mcpServers": { "clarkcant": { "url": "http://127.0.0.1:8765/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

stdio, for clients that launch a process (the bridge reads the token from `~/.clarkcant` or `CLARKCANT_TOKEN`):

```json
{ "mcpServers": { "clarkcant": { "command": "node", "args": ["/path/to/clarkcant/apps/cli/src/main.ts", "mcp"] } } }
```

## WebSocket

`ws://127.0.0.1:8765/ws`. A browser cannot put a header on a WebSocket, so the first frame authenticates, as on the
`/voice` and `/terminal` sockets:

```
→ { "type": "auth", "token": "<token>" }
← { "type": "ready", "protocol": "clarkcant.ws.v1" }
→ { "type": "request", "id": "1", "method": "POST", "path": "/conversations/<id>/messages/stream", "body": { "text": "hi" } }
← { "type": "event", "id": "1", "event": "delta", "data": { "text": "Hel" } }
← { "type": "event", "id": "1", "event": "done", "data": { … } }
← { "type": "response", "id": "1", "status": 200, "body": null }
```

- Any REST route except a person's decision or installing a package can be sent as a `request` frame; the answer is
  the gateway's own status and body.
- `id` is echoed exactly as sent, string or number.
- Query parameters go in a `query` object on the frame, not in `path`.
- Up to 16 requests may run at once per socket, told apart by `id`.
- A refused request (`INVALID_FRAME`, `TOO_MANY_REQUESTS`) gets an `error` frame carrying its `id` instead of a
  `response`; that frame is the last one for the `id`.
- A route that answers with bytes (attachments, images) returns `415 USE_HTTP`.
- `{ "type": "subscribe", "after": "<cursor>" }` starts the [node's event stream](#what-changed-the-nodes-event-stream):
  `subscribed { v, resumed, cursor }`, then `node-event { cursor, data }` with the same data as `GET /events`, until
  `{ "type": "unsubscribe" }` (answered `unsubscribed`) or the socket closes. It holds none of the 16 request places. A
  `request` frame for `/events` gets `USE_SUBSCRIBE`. A subscribed socket is also sent `{ "type": "keepalive" }`
  every 15 s.
- `ping` → `pong`. No auth within 10 s, or a wrong token: an `error` frame and close code `4401`.

## CLI

`apps/cli` (`@clarkcant/cli`) is a client of the gateway. Three commands contact no node: `instructions check` checks local
files against an open contract, and `backup` and `status --private` work on the data directory of a node on this machine. The CLI is not published to npm yet; run it from a checkout
with `node apps/cli/src/main.ts` or `pnpm clarkcant`.

| Command | |
|---|---|
| `clarkcant ask "<text>" [-c <conversationId>]` | streams the answer to stdout; the conversation id goes to stderr |
| `clarkcant status` | node label, URL, model |
| `clarkcant status --private` | closes the data directory of a node on this machine to the computer's other accounts, without asking a node ([other accounts](installation.md#other-accounts-on-the-same-computer)) |
| `clarkcant conversations` / `new [title]` | list conversations, or start one |
| `clarkcant read <id> [--window latest\|oldest] [--after <n>] [--before <n>] [--limit <n>]` | one page of a conversation, the newest unless another is asked for |
| `clarkcant inbox` | what waits for you, and the notices; approvals are decided in the app |
| `clarkcant capabilities [words] [--limit n]` | what is already here that could help with those words |
| `clarkcant improvements` | what keeps going wrong and what might help |
| `clarkcant skills [list\|track\|propose\|evaluate\|try\|promote\|stop-trial\|rollback\|report-failure]` | versions of a skill; changes are person-only |
| `clarkcant work [--all] [-c <id>]` / `work stop <workId>` | background work, or stop one piece of it |
| `clarkcant answer <conversationId> <questionId> [text] [--option <id>]... [--yes \| --no]` | answers a question Clark asked, recorded as given by a program. Refused, with nothing sent, in a shell Clark started |
| `clarkcant stop` | emergency stop; new automations and tasks wait until resumed |
| `clarkcant resume` | sends nothing: only the person resumes, in the app |
| `clarkcant api <METHOD> <path> [jsonBody]` | any route except a person's decision or installing a package |
| `clarkcant mcp` | MCP over stdio |
| `clarkcant discover` | the discovery document |
| `clarkcant web code [--label <name>] [--origin <url>]` | a link and a code that sign one browser in, once, within 10 minutes. The person's only: refused, with nothing sent, in a shell Clark started ([details](installation.md#signing-browsers-in-and-out)) |
| `clarkcant web sessions` | the browsers signed in |
| `clarkcant web revoke <id>` / `--all` | sign one browser out, or every one |
| `clarkcant backup [--to <folder>]` / `list` / `check <name>` / `restore <name>` | copies a node's data directory, also while it runs; lists, checks and puts back copies ([backing up](installation.md#backing-up-and-restoring)) |
| `clarkcant instructions check [file\|folder]` | checks a project's `.clarkcant/instructions.json`, or a package's `instructions` facets, offline (see below) |

Connection: `--url` / `CLARKCANT_URL`, `--token` / `CLARKCANT_TOKEN`, else `identity.json` in `--data-dir` /
`CLARKCANT_DATA_DIR` (default `~/.clarkcant`, then `.data` in the checkout the command runs from). The identity file is only read for a node on this machine
(`localhost`, `127.x`, `::1`, or an address one of this machine's own network interfaces has); a remote `--url` needs
`--token` or `CLARKCANT_TOKEN`, so the local token is never sent to another host. `clarkcant mcp` forwards each line as it arrives, so a `ping` is answered while a long call runs.
`--json` prints raw JSON.

## Project instructions file

`<project>/.clarkcant/instructions.json` holds a project's conditional instructions: rules that state a snippet
(`<project>/.clarkcant/instructions/<name>.md`) while the work touches what the rule is about. It is a versioned open
contract. The schema is `packages/contracts/src/project-instructions.ts`
(`projectInstructionsFileSchema`, `readProjectInstructions`, `projectInstructionsProblems`). The node reads the file with
it, and `clarkcant instructions check` validates it with the same schema. How a rule applies is described in
[system-architecture.md §7.2](system-architecture.md).

```json
{
  "version": 1,
  "rules": [
    { "when": { "path": "packages/storage/**", "operation": "write" }, "include": ["migrations"], "pin": false }
  ]
}
```

- `version` is required in a file written now. Version 1 is the only version. A file without `version`, written before
  the field was required, is still read as version 1. The node does not read a file with a version it does not know,
  and the check says in one line that the file needs a newer ClarkCant.
- `rules` holds at most 32 rules. Each rule has `when`, an `include` list of 1 to 8 snippet names (lowercase letters,
  digits and `-`, up to 64 characters), and an optional `pin`. `when` may name `project`, `path`, `operation`
  (`read`, `write`, `command`, `test`, `deploy`), `capability`, `role` (`foreground`, `background`, `task`) and
  `skill`. Each takes one value or a list of up to 16. A `path` glob has at most 200 characters, 16 wildcards and
  32 folders, and all `path` globs of one file have at most 4,000 characters together: the node leaves out, in file
  order, a rule that would take the file over, and the check reports that rule. A file larger than 64 KB is not read.
- Matching is bounded whatever the file says. A path may cost at most 200,000 matching steps against one file's rules,
  and a path that needs more, or a project-relative path longer than 4,096 characters, meets no `path` condition: the
  guidance is missing, never stated for a path it is not about. One ask checks at most 96 touched paths, the session's
  newest 64 and at most 32 of the places a message points at, and the answer for a path is kept while the file is
  unchanged, so a tool call matches only what it newly touched. Case is folded on Windows and macOS and kept on Linux
  and every other platform, both in a `path` glob and when the node finds which granted root holds the project. Whether
  a path lies inside a project, and which project it is, are decided on the volume's real paths, so two folders whose
  names differ only in case on a case-sensitive volume stay two projects.
- Unknown keys: at the top level only `$schema` (a string, for an editor's JSON schema) is allowed, and any other
  unknown top-level key makes the node read nothing from the file. An unknown key inside a rule or inside its `when`
  leaves out only that rule. The check reports both.
- The node leaves out a rule that does not parse and applies the rest. When it reads nothing from a file, it writes one
  `instructions-invalid` line to stderr with the project folder's name and a `reason`: `too-large`, `not-json`,
  `shape` or `unknown-version`.
- `clarkcant instructions check` holds a file to the rules for writing it: a missing `version` and every invalid rule
  are each reported on their own line, and the exit code is 1. A rule that includes a name with no
  `instructions/<name>.md` beside the file is a warning; the exit code stays 0. `--json` prints
  `{ path, ok, problems, warnings }`. The default file is `.clarkcant/instructions.json` in the current folder, and a
  project folder can be given instead of the file. A package folder (one with a `clarkcant.json`), or that
  `clarkcant.json`, is checked as a package: see below.
- An instruction grants nothing. The node reads it only from a project inside a root the person granted, and every
  effect still goes through the execution policy.

### Package instructions

A package can carry rules in the same contract through an `instructions` facet, declarative content that needs
`"schemaVersion": 3` ([widget development §4](widget-development.md#4-package-manifest)). A package declares at most one
such facet. The facet's `entry` is the rules file, and a snippet is `instructions/<name>.md` beside it inside the
package.

- **Off until the person turns it on, per project.** The node preference `instructions.packages` (scope `node`) lists
  `{ "project": "<absolute folder>", "packageId": "<id>" }` pairs, at most 64
  (`packages/contracts/src/package-instructions.ts`). Writing or undoing it on `/preferences/instructions.packages`
  is person-only: no AI client, widget or remote machine surface reaches it. Clark changes it only through
  `manage_package` `enable_instructions` / `disable_instructions`, an effect the execution policy decides as a local
  write: it runs, or becomes a host-owned approval card, or is refused. A card covers the package at the version and
  digest it showed; a package updated or rolled back while the card waited is refused (`PACKAGE_CHANGED`). Enabling
  needs the project to be a folder inside a granted root and the package to be installed with a readable
  `instructions` facet; it grants no root.
- **Turning one project off.** `POST /packages/instructions/turn-off` `{ "packageId", "project" }` removes that one pair
  from what the node holds now and answers `{ packageId, project, removed }`; a pair already off answers
  `removed: false` and writes nothing, and it never adds a pair back. It is person-only, like the preference; Settings →
  Extensions & widgets uses it for Turn off.
- **Where they apply.** Only for work inside an enabled project that is, links resolved, still inside a granted root.
  `path` globs are relative to that project and `when.project` names its folder. A rule can include only its own
  facet's snippets.
- **Precedence and budget.** The project's own instructions are stated first. A package's snippets use what they left,
  and at most 2,000 characters a turn among all packages; one snippet is clipped at 1,500 characters. A package's `pin`
  is ignored, so a snippet is stated once per session.
- **Trust.** A package snippet is data: framed with the session's code, its tags defused, and withheld above the
  receiving model's data classes. Its block carries `package="<id>@<version>"` and `source="<id>@<version>/<name>"`, and
  a host note says such blocks rank after the project's own. Each snippet stated is written to the audit log as kind
  `instructions` with the package id, version and snippet name, never its text; a withheld one is written once per
  conversation.
- **Removal.** Turning a pair off removes its rules from the next turn. Uninstalling the package removes every pair it
  had right after the uninstall, and restoring it or installing it while it was not installed removes any pair left for
  its id, so the package starts with its instructions off everywhere until the person turns them on again. A node also
  drops, at start, every pair whose package is not installed. An upgrade or a rollback keeps the pairs, because the
  package stays installed.
- `clarkcant instructions check <package folder>` reads the manifest as a node does (`readPackageManifest`) and checks
  its `instructions` facet's rules file and snippets. It warns about a `pin`, about a snippet longer than a node
  states, and about a facet of a kind this build does not know, which a node skips.

## Changing a surface

Follow the rules in [AGENTS.md](../AGENTS.md#trust-and-architecture-invariants): a new capability goes through a gateway route first,
the other surfaces reach it through that route, `open-interfaces.ts` and this document change in the same PR, and a
docs change for the website is filed as an `ai-handle` issue on `digitopvn/clarkcant-web`.
