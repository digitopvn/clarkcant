# Adaptive agent substrate — target architecture

> English (default) · [Tiếng Việt](adaptive-substrate.vi.md)

**Date:** 06/10/2026 · **Status:** target architecture, **mostly not shipped**. Owner: epic [#507](https://github.com/digitopvn/clarkcant/issues/507). What exists today is the typed contracts listed in §9 and one first use of the runtime contracts: a person can hand work to Claude Code or Codex installed on the node ([§4](#4-agent-runtime-fabric)). Nothing else described here is available to a user. [system-architecture.md](system-architecture.md) and its [diagram](system-architecture.png) describe what runs now; when this document and either of them disagree about the present, they win.

## 1. Why

Models, agent runtimes and tools improve faster than ClarkCant can rebuild them. Clark should get better by **finding, connecting, orchestrating and replacing** the best available capabilities, not by growing every capability itself. Epic [#507](https://github.com/digitopvn/clarkcant/issues/507) states this as "own the intent, not the implementation", and PR [#506](https://github.com/digitopvn/clarkcant/pull/506) proposes it for the product philosophy under the heading "Built for stronger models and better tools"; this document turns it into target architecture whether or not that wording lands.

The user-facing model does not change: **one Clark, one conversation.** Runtimes, sessions, providers, discovery sources, signals, schedules and package generations stay implementation details, summonable as progressive detail when someone asks.

## 2. Minimal core, replaceable intelligence

Specialized host code is justified where it owns something a model must not be trusted to guarantee: authority, security, deterministic state, durability, idempotency, isolation, recovery, protocol interoperability, observability, evidence, or critical UX and performance.

| Clark core stays authoritative for | Replaceable behind a contract |
|---|---|
| Principal and node identity | Model and provider |
| User intent, Task and Run identity | Planner and reasoner |
| Grants and resource ownership | Jev / decision provider |
| Secrets and credentials | Context and ranking strategy |
| Execution policy and reach-expansion consent | Model router |
| Effect ledger and reconciliation | Agent runtime |
| Durable state, Signals and persistent intents | Evaluator |
| Package generations and rollback | Capability and discovery providers |
| Artifacts | MCP / API / CLI implementations |
| Stop and cancellation | Browser and computer drivers |
| Audit, provenance and evidence; recovery | Skill implementations |
| The user-facing conversation model | Marketplace and search providers |

A model may decide; the host verifies. A runtime may execute; Clark owns authority and outcome semantics. A Marketplace may recommend; the local runtime verifies artifacts and grants. An agent may claim success; evidence decides whether the Clark Task succeeded.

## 3. Shape

```text
User ─▶ Clark (one conversation) ─▶ intent ─▶ planner (replaceable)
                                                │
                                      capability resolver
                                                │
                              resource & capability graph
                 (granted · local · runtime · peer · package · directory · endpoint · Internet)
                                                │
                                   available within grants?
                                    yes │            │ no
                                        │   discovery → reach-expansion plan → one consent
                                        └──────┬─────┘
                                     Clark Task / Run (one execution owner)
                                               │
                                    agent runtime fabric
                                               │
                                     effects + evidence
                                 ┌─────────────┴─────────────┐
                        conversation / delivery        improvement observer
                                                               │
                                                  hypothesis → skill evolution

Timer · webhook · signal source · channel · peer ─▶ persistent intent ─▶ the same Clark Task / Run
```

There is exactly one scheduler, one effect system and one task lifecycle. Background and standing work enter the same Task/Run path as a person's request.

### Where it sits in the current diagram

Nothing here adds a layer to [system-architecture.png](system-architecture.png). The runtime fabric generalizes "Pi Session" and "Worker Management" in the Core Runtime layer; the capability graph extends the "Capability Registry"; discovery providers feed from the Ecosystem layer (Package Manager, Marketplace); the reach-expansion gate is part of Jev/policy; delivery and the improvement observer sit beside the conversation timeline. When the runtime fabric ships, the diagram's "Pi Session" box should be renamed to a runtime-neutral label.

## 4. Agent runtime fabric

Clark runs work through more than one agent runtime — the bundled one, and coding agents installed on the node — without assuming parity. What runs today for installed agents is described in [system-architecture.md §7.3](system-architecture.md); attaching to or observing a session Clark did not start, runtimes on other nodes and choosing a runtime without the person naming one are still targets.

- Each runtime is described by a `RuntimeDescriptor`: an opaque Clark id, a display name that is only data, the node it is on, how Clark integrates with it, and a `RuntimeFeatures` record. Every trait (spawn, attach, observe, resume, fork, steer, stop, event stream, session history, model catalogue, model switching, usage, provider quota, extension/skill/MCP inventory, host approval bridge) is answered independently as `supported`, `unsupported` or `unknown`. `unknown` is never treated as support.
- Integration preference, most structured first: native SDK, native protocol (RPC / app server), structured CLI, stored-session observer, terminal reading only as a last resort.
- Session authority is explicit: `managed` (Clark started it), `attached` (joined through the runtime's control protocol), `observed` (bounded reading, no control). A recently written session file is history, not evidence the session is alive.
- **One execution backend owns each Clark Run.** The fabric generalizes the backend seam of [#402](https://github.com/digitopvn/clarkcant/issues/402); it does not add a process manager or recovery stack per runtime. Any lifecycle work waits for #402's backend ownership semantics.

## 5. Capabilities: graph, gaps and reach

**Resource & capability graph.** One host-owned model over everything Clark could use: installed capabilities and packages, projects and host resources, runtime-provided plugins, skills and MCP servers, peer capability summaries ([#264](https://github.com/digitopvn/clarkcant/issues/264)), directory and Marketplace listings ([#194](https://github.com/digitopvn/clarkcant/issues/194)), known endpoints and Internet results. "Graph" is a domain model; SQLite plus typed providers is enough. The Main agent asks one question — "what could help with X?" — instead of calling one search tool per provider.

**Reading back an agent's run ([#527](https://github.com/digitopvn/clarkcant/issues/527)):** the `read_agent_runs` tool answers what a coding agent this node ran was asked, did, said and changed, from the node's own recorded runs only. Every line names the run, and the entry where there is one; the text is redacted; a line more sensitive than the reading model may receive is withheld and counted; and it is presented as the agent's report, not verified and not instructions. Transcripts of sessions Clark did not start are not read.

**Shipped so far:** a read-only inventory over registered capabilities, node tools, installed packages and their MCP servers, pi skills and extensions, installed coding agents, projects in approved folders, what those agents report of their own skills, extensions and MCP servers (through the adapter contract; no shipped adapter claims it yet), peer summaries and the listings of configured package directories (the Marketplace and private ones), computed from existing records and probes (`find_capabilities`, `/capabilities`, `GET /capabilities/graph`; [open-interfaces.md](open-interfaces.md)). Other host resources, local CLI discovery, inventories from the shipped coding-agent adapters, endpoints and the Internet are still targets, as are stored relationships and indexes.

**Candidates never grant.** A `CapabilityCandidate` carries provenance (provider, origin, trust: `verified`, `publisher-claimed` or `unverified`) and facts for ranking, but no field that grants, enables or installs. It may be acquired only in a verifiable form: an exact package (absolute normalized local path, git over https at a full commit id, exact registry version), a digested artifact, an exact version of a named package from a known package manager, a known MCP/WebMCP endpoint or an OpenAPI document. Tags, branches and version ranges are resolved to exact forms by the discovery provider before a candidate is offered, so a malformed or moving reference is refused, never followed. There is no form for "run this command", so a web page's `curl … | sudo bash` cannot become an acquisition.

**Capability gaps, bounded curiosity.** A missing capability is a gap to resolve, not a dead end. Resolution walks from least to most new reach — already granted, local, installed runtimes, paired nodes, installed packages, directories, known endpoints, the Internet — and prefers, after fit: already available, no new credential, no install, smaller filesystem/network/data reach, stronger provenance, compatibility, cost, latency. Discovery starts only for a reason (missing capability, failed approach, low confidence, unavailable runtime, insufficient result, user request, recurring gap, standing intent) and is bounded by a budget (time, providers, candidates, tokens, cost, furthest source). Ambient exploration is a standing intent the person set up, never an invisible crawler.

**Reach-expansion gate.** *Autonomous within granted reach; explicit consent before expanding it.* When closing a gap needs new reach — a new host folder, installing or enabling code, connecting a server or account, a new network origin or data recipient, new access for another runtime or node — every step is gathered into one `ReachExpansionPlan`: the goal, the recommended option and real alternatives, each option's steps, filesystem scope (absolute paths, each on a named node), network origins, data recipients (an origin, a target in a connection, or a principal — never free text), credentials (by name, never value), runtime/node grants and trust lane, the capabilities it provides (none when a package listing names none), and the consent scopes on offer (`once`, `task`, `standing`). An option that installs must name its verifiable source. Consent binds to what was shown: the source and where it runs, the capabilities provided, the kinds of step, the trust lane and the reach item by item. A later request that adds a step kind, a capability or reach is a new question; one that stays inside is covered. `once` covers one plan (spending it is the consent store's job), `task` one task, and `standing` the same verifiable source in the same place even when discovery later gives it another candidate id; without a source, it stays bound to the candidate. Folder containment is textual, so enforcement resolves links on the node before comparing. Whether to ask at all stays with Jev/policy. After consent, the host acquires through its existing install/connection paths, verifies the capability, and resumes the original task without the person restating it.

**Shipped part of the gate:** one path, adding a directory package. When a task is missing a capability, the agent's `request_capability` tool names what is already usable and asks nothing. It also asks nothing when something installed on this node matches but lacks a sign-in or a permission: it names that and what is missing, and the agent passes `packageId` if none of it will do. Otherwise the host recommends the listing that reaches least (no new credential, then trust lane, then fewer origins, then the better match) and asks once, as an install question in the inbox, in every execution mode unless policy refuses installs. The question shows the listing's reach and, quoted and attributed to Clark, the goal. The yes is for that one install unless the person chooses otherwise (below); if the listing has since changed what it reaches, scopes and purposes included, the question is closed and can be asked again. A package the person denied is not asked about again in that conversation, and one left unanswered is not until they say something new. The conversation also goes on when the question expires; during an emergency stop the answer is written into it and no turn starts. The host then installs through the existing path, checks that the package is active and its capabilities usable, and continues the conversation; a no or a failure continues it too, stated as such. A conversation waits on one such question at a time, and neither the model nor a widget or machine surface can answer it.

**External discovery: what is checked live is still open (external gates, [#523](https://github.com/digitopvn/clarkcant/issues/523)).** Directory discovery is tested against local fake registries only. These live checks need a service or account outside the repository and have not been run: a hosted directory or registry on the public network, resolving a git tag, branch or version range against a live registry, an Internet search provider, and the Marketplace journey ([#194](https://github.com/digitopvn/clarkcant/issues/194), [#451](https://github.com/digitopvn/clarkcant/issues/451)). A candidate that did not come from this node shows its origin and how far it can be trusted, on the `/capabilities` card as in the model's tool.

The card offers up to three other listings that would also serve, and the person picks one; each is pinned to what was listed when the question was asked. It names the steps the yes covers: installing, letting the package use the capabilities it asks for (shown only where the package's files are already on the node, a local source; granted by the same yes), and the sign-in or key the person still enters themselves. The person may let the yes last for the parked task or as a standing preference (never for code that runs unconfined): a later gap then installs without asking only when it is the same bytes from the same source, reaching and providing nothing more, and the execution policy still asks or refuses where it would. Standing permissions are listed in the inbox and can be taken back (`GET /packages/consents`, `POST /packages/consents/{id}/revoke`); a widget, model or machine surface cannot create one. A background task parked on a capability a listed package would provide raises the same question within a minute and runs once the capability is usable; a task a paired node handed over does not. By voice, a question raised by a spoken turn is read out and a spoken yes or no decides it, for the recommended choice and this once.

**Not shipped:** folder reach enforcement, connecting an account as an automatic step (vendor sign-in stays the person's), capability names for git and npm listings before they are fetched, and gap triggers other than a missing capability. A capability the policy asks about that the question did not name is still its own question.

## 6. Standing work, signals and delivery

- **Standing intents v2** reuse the Signal → Intent → Effect core of [#197](https://github.com/digitopvn/clarkcant/issues/197). Schedules move to a deterministic calendar form (RRULE plus timezone, bounds, explicit misfire handling); natural language compiles to it once.
- **Execution envelope.** A standing intent's work is bounded by an `ExecutionEnvelope`: folders where there are folders, capabilities, account connections, allowed effects, data classes, executor constraints (nodes and required runtime traits, never a runtime name), budget and delivery targets. "Summarise important email every morning" needs no fake folder: a routine can be given installed package capabilities instead of folders (`create_automation` with `capabilities`, at most 8, request/response only, run on this node). Its worker gets one tool per capability and nothing on disk; every call is checked against the envelope and goes through the node's policy gate, unattended, so what the policy would ask about is refused and no card is raised. A call that changes something is written to the task's effect ledger. Accounts are reached through the capabilities that hold them. A run, retry or delegation started from an envelope may narrow it, never widen it.
- **Signal sources** become a package facet that only receives, verifies and normalizes into Signals; dedupe, matching, retries, Task creation and recovery stay in the core.
- **Delivery router.** One canonical notice or result routes to the conversation, Inbox, OS notification, web push or an external channel ([#199](https://github.com/digitopvn/clarkcant/issues/199)). Sending to a channel is a `communication` effect, and a connected channel is usable by a standing intent only when its envelope names it. Shipped so far ([#526](https://github.com/digitopvn/clarkcant/issues/526)): channel targets, carrying a status line (no provider adapter ships yet), and `inbox` targets that narrow which successes and reminders leave an Inbox entry; the conversation always gets the result (see [system-architecture.md](system-architecture.md)).

## 7. Context and orchestration UX

Main Clark carries a bounded `RuntimeSessionSynopsis` per runtime session (authority, state and where it was read from, goal, task, usage, quota, recent outcome, artifacts, data class), never transcripts by default. The context planner of [#433](https://github.com/digitopvn/clarkcant/issues/433) decides when a session matters and loads redacted detail lazily. Parallel work appears as a transient Work Plan mini app that describes work, not runtimes; runtime, model and session identifiers are progressive detail.

## 8. Improvement

- **Improvement observer** reads observable evidence (outcomes, corrections, failures, fallbacks, retries, repeated approvals, unknown effects, context misses, cost/latency outliers), never hidden reasoning, and proposes an `ImprovementHypothesis` only with enough evidence.
  - Shipped so far ([#527](https://github.com/digitopvn/clarkcant/issues/527), Clark's own records only): `/improvements`, the sentence "show me the improvement suggestions", `clarkcant improvements` and `GET /improvements` work hypotheses out from the last 30 days when asked. Five signals: a coding tool's runs ending in failure, or needing something added while they ran; a tool's jobs failing; an outside change whose outcome was unknown; and a tool approval asked and granted again and again although the card offered to remember it. A failure signal needs at least 3 such records out of at least 5 and a 30% share; the approval signal needs 5 and 80%. Each hypothesis carries counts and record ids, never a goal, message, command, output or error. Counts cover every record in the window. The conversation message stores no finding; the card reads the list when drawn. A tool is named by its identifier. Nothing is stored, nothing is changed, and no model is asked. Not shipped: cross-runtime session context, capability gaps, fallbacks, context misses, cost/latency and routing signals, and dismissing a suggestion.
- **Skill evolution** goes through immutable candidate revisions: hypothesis, candidate, eval suite against a control, canary, promotion, monitoring, rollback. A candidate that widens permissions, network or data reach takes the normal package/reach approval path.
  - Shipped so far ([#528](https://github.com/digitopvn/clarkcant/issues/528)): immutable revisions of a pi skill named by their content, one active generation per skill, evaluation, trial, promotion and rollback, through `/skills`, `clarkcant skills` and `/skill-revisions` (see [open-interfaces.md](open-interfaces.md)). A trial or promoted revision is served from a copy wherever the node loads the skill (listing, a referenced skill, a new session); the skill's own file is never written, and if the person changes it, their file is used until they track it again. An evaluation runs every case on both texts with the node's own model, without tools, and the host scores the outputs with deterministic text checks; a case the control passed and the candidate failed blocks the candidate. A finished reply counts as one use of each skill whose words it was given: one referenced in the message and included in the prompt, one typed as `/skill:`, or one the model read the file of. A conversation session is replaced before its next message once the served revision changes. Rolling back by hand means that revision is not offered again. An evaluation stops with the emergency stop, and its tokens and cost are kept and shown per skill. the person's "It went wrong" counts it as failed. A trial needs 5 uses with no more than 20% failed to be promoted; 2 or more failures above that share, over the latest 20, end a trial or put a promoted revision back to the one the person had approved, with a notice. Only the person changes anything, and names every tool, host and path a candidate adds. Not shipped: authoring candidates from a hypothesis (the person supplies the text and the suite), cross-runtime replay, counting uses inside background runs or reads made through a shell command, and the package approval path for widened reach. Reading reach from text is not a sandbox.
- **Core self-improvement** only through branch/worktree, tests, review, PR, CI and the normal release path. Trusted core is never hot-patched.
  - Shipped so far ([#529](https://github.com/digitopvn/clarkcant/issues/529), first slice): the owner's own `/improvements work <id>` turns one finding into a task on the one indexed clone of `digitopvn/clarkcant` in an approved folder. Clark's background worker works in its own worktree and branch. Its commands follow the execution policy, and `git` and `gh` are held to an allowlist: local commits and reads, `git push origin HEAD:refs/heads/<task branch>`, and `gh pr create --draft` whose body has an `Evidence` section naming the finding and a `Verification` section saying what was run. The `/improvements` card has a Start button that sends the same command. After the run the host asks GitHub for the branch's pull request and writes under the report what it found: its address, draft state, automatic checks and whether both sections are there, that there is none, or that it could not ask. Configuration, remote and upstream changes, shell wrappers and giving a secret to any other command are refused. If the policy or the credentials do not allow the push, the run says so and there is no pull request. The guard reads command lines and is not a sandbox (a script the agent writes can run anything), so branch protection on the repository is required to stop a merge or release. Not shipped: handing it to an installed coding agent, checking that the verification the pull request states is true, following CI and review, and release.

## 9. Contracts that exist today

These are pure, runtime-validated contracts in `packages/contracts`, with unit tests. They are versioned (`version: 1`) and carry no runtime, vendor or model names.

| Contract | File | Purpose |
|---|---|---|
| `RuntimeDescriptor`, `RuntimeFeatures`, `RuntimeStatus`, `AgentRuntimeAdapter`, `SessionAuthority`, `RuntimeSessionSynopsis` | [`runtime-fabric.ts`](../packages/contracts/src/runtime-fabric.ts) | Describe runtimes and sessions without faked parity |
| `CapabilityCandidate`, `AcquisitionSource`, `DiscoveryBudget`, `CapabilityQuery`, `CapabilityProvider` | [`capability-discovery.ts`](../packages/contracts/src/capability-discovery.ts) | Provenance-bearing candidates that grant nothing |
| `ReachExpansionPlan`, `AcquisitionPlan`, `ReachConsent`, `reachWidening`, `consentDoesNotCover` | [`reach-expansion.ts`](../packages/contracts/src/reach-expansion.ts) | One coherent question; consent bound to reach |
| `ExecutionEnvelope`, `DeliveryTarget`, `envelopeWidening` | [`execution-envelope.ts`](../packages/contracts/src/execution-envelope.ts) | Standing work's authority boundary. Standing intents record and enforce resources or capabilities (a routine with no folder), effects, executor node, inbox and channel delivery targets and a time limit and a token limit per run (for a paired node they travel in the grant); the other fields are not enforced yet. Its folders reuse task resources, which name no node; binding them to a node belongs to [#209](https://github.com/digitopvn/clarkcant/issues/209) |
| `absoluteHostPathSchema`, `hostPathWithin` | [`host-path.ts`](../packages/contracts/src/host-path.ts) | Absolute, normalized paths and segment-wise containment |
| `IngressMode` | [`ingress-mode.ts`](../packages/contracts/src/ingress-mode.ts) | How a source's events reach the node (`webhook`, `poll`, `long-poll`, `stream`, `gateway`, `relay`, `local-watch`), shared by channels and signal-source facets |
| `ChannelAdapter`, `ChannelCapabilities`, `ChannelEvent`, `ChannelBinding`, `ChannelGrantRef`, `ExternalMessageLink`, `ChannelReplyRoute`, `ChannelDeliveryReceipt` | [`channels.ts`](../packages/contracts/src/channels.ts) | Provider-neutral external messaging channels ([#199](https://github.com/digitopvn/clarkcant/issues/199)); a binding id is the `target` an envelope's channel `DeliveryTarget` names |
| `skill-evolution.ts` | Skill revisions, eval suites and evidence, generations and named reach |

`GET /coding-agents` answers with a `RuntimeDescriptor` for each installed coding agent; see [open-interfaces.md](open-interfaces.md). `GET /capabilities/graph` answers with `CapabilityCandidate` records. None of the others is on a public surface yet.

## 10. Order of work

Contracts and read-only inventory may proceed beside #402. Anything that would create a second execution owner, scheduler, checkpoint/recovery mechanism or a direct conversation-to-runtime lifecycle waits for #402. Cross-project side work ([#495](https://github.com/digitopvn/clarkcant/issues/495)) dispatches through the fabric rather than a runtime-specific path. Multi-node continuity ([#209](https://github.com/digitopvn/clarkcant/issues/209)) stays compatible but does not block local phases. The phases and their dependencies are to be filed as child issues of #507.
