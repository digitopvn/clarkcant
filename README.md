# clarkcant

> English (default) · [Tiếng Việt](README.vi.md)

ClarkCant runs on your own machine or server. Desktop and web clients share one
runtime family. Paired machines can take on work within the permissions you grant.

**Our direction is one Clark, one continuous workspace.** Voice leads, the canvas
lets you edit results directly, and chat stays fully usable whenever you want it.
The goal is to describe a tool, combine data and actions across apps, then save
and remix the result. The same core tasks must be possible without speaking.
[ADR-005](docs/research/adr-005-voice-first-workspace.md) defines this target.

## Status

**This is a bootstrap, not a release.** It is the P1 foundation plus the verifiable parts
of P2–P9: contracts, durability, the core invariants, the security primitives, and the
adapters for everything that needs an external account.

The [conformance ledger](docs/conformance-traceability.md) records tests and limits
for the [foundation plan](docs/implementation-plan.md). The existing chat client
is the baseline. Its tests do not establish that the voice-first workspace has shipped.
See the [browser journeys](apps/web/e2e). A fixture does not prove that a real provider works.

## What actually works

These are exercised by tests in this repository, not described in prose:

- **Durable command handling.** A retried command with the same idempotency key returns
  its original acknowledgement instead of creating a second task. Reusing that key for a
  different payload is refused. (`packages/storage`)
- **Task lifecycle.** A complete, total state machine where success is reachable only
  through verification with recorded evidence, and an unsettled external effect blocks a
  success report. (`packages/contracts/src/tasks.ts`, `packages/core`)
- **Effect reconciliation.** A submit whose acknowledgement was lost becomes `unknown`
  and is never silently re-sent. (`packages/contracts/src/effects.ts`)
- **Authority.** Grants intersect rather than compose, so A→B→C cannot widen trust, and
  only a user principal can approve an operation. (`packages/contracts/src/grants.ts`)
- **Resource leases with fencing.** One live lease per resource, enforced by a partial
  unique index, with an epoch that fences out a superseded holder. (`packages/core`)
- **Install lifecycle.** One plan per capability and node, consent bound to a plan digest,
  immutable generations, and rollback that leaves the previous generation serving.
  (`packages/core/src/install-lifecycle.ts`)
- **Security primitives.** An AES-256-GCM credential vault with no plaintext getter,
  credential redaction, PKCE, constant-time state comparison, scope-subset verification,
  MCP token-audience checks, and an environment allowlist that drops `SSH_AUTH_SOCK`,
  `AWS_*`, `GITHUB_TOKEN` and provider keys before spawning a child. (`packages/host-adapters`,
  `packages/integration-sdk`, `packages/mcp-adapters`, `packages/execution-supervisor`)
- **Real Pi SDK integration.** `packages/pi-adapter` is typed against the installed SDK
  and the P0.1 probe records which lifecycle steps actually ran.
  (`docs/research/compatibility-lock.md`)
- **A conversation client.** A reply streams in as the model writes it, markdown and fenced
  code render with their language highlighted, a tool the turn calls appears as a widget the
  reader can open, and the composer grows to five lines before it scrolls. Typing `/` names a
  skill and `@` a project, file, folder, service, conversation or background task; the node
  checks each reference again when the message is sent. The message frame
  — a bubble for the user, the agent's own mark for a reply — follows the design reference in
  `docs/demo-ui`. Exercised end to end by `apps/web/e2e/`, which drives a production build
  against a real node. (`packages/conversation-client`)
- **Tool calls as widgets.** Every tool a turn calls is recorded with the arguments it was
  given and the result it returned, reported on the stream while it runs, and drawn as a
  disclosure that is open while it works and closed once it is done. Reasoning is its own
  collapsed widget, because it is not what the model said to the user.
  (`apps/runtime/src/model-turn.ts`, `packages/contracts/src/surfaces.ts`)
- **Machine-wide search, read-only.** A bounded walk of the filesystem that builds no index,
  skips dependency and system trees, reports what it scanned and why it stopped, and sends
  only the matching lines to the model. (`apps/runtime/src/fs-search.ts`)
- **A headless node that boots.** `node apps/runtime/src/main.ts` runs a node with its own
  identity and database, serves its own page, and needs no display, sound device or GPU. A browser
  is let in with a single-use code (`clarkcant web code`) and can be signed out again; a program
  needs the node's bearer token.
- **Task dispatch.** Once the conductor picks a capability for a task, a worker actually runs
  it: a bounded pool of worker processes (queued beyond the pool), a lease per capability with
  fencing so two runs of the same capability cannot collide, confinement of the worker's roots
  to what the node owns, a deadline, the task's wall-clock and token budgets, an output
  ceiling on the child process, and an
  execution-supervisor environment allowlist so the child never inherits a provider key or an
  SSH agent socket. The run's evidence settles the task through the same state machine every
  other path uses — success only through verification — and the outcome reaches the
  conversation as an ordinary host reply, the same mechanism a background request already
  uses. `POST /stop` kills every worker still running. (`apps/runtime/src/task-dispatch.ts`,
  `apps/runtime/src/worker-process.ts`)
- **Verifiable backups.** `clarkcant backup`, or **Back up now** in Settings, copies the data
  directory while Clark runs, checks a copy and puts one back
  ([`docs/installation.md`](docs/installation.md#backing-up-and-restoring)). SQLite `VACUUM INTO`,
  integrity and foreign-key checks, row-count comparison. A restored copy is judged when the node opens it: an older one is brought up to
  date, and one a newer version of Clark changed is refused and left as it was.
- **Open interfaces.** Third-party apps and AI tools reach the same gateway, under the same
  token, over REST (OpenAPI 3.1 at `/openapi.json`), SSE streaming, MCP (`POST /mcp`, and
  stdio through `clarkcant mcp`), a JSON WebSocket (`/ws`) and the `clarkcant` CLI. There is
  deliberately no approval tool on MCP. ([`docs/open-interfaces.md`](docs/open-interfaces.md),
  `apps/runtime/test/open-interfaces.spec.ts`, `apps/cli`)

## Autonomy

The default is autonomous: an agent acts on the intent it is given, and what makes that defensible is not a dialog
but the host. Every effect goes through a deterministic preflight that confines it to the folders this node owns,
checks that the resource exists, and attaches a deadline and an output ceiling. A policy layer may then deny, narrow
or ask a clarifying question — and it can only narrow, never widen.

- **Execution policy.** `guarded` is the default: nobody is asked, and the guardrail may still refuse. `confirm`
  keeps the approval card whole for anyone who wants to be asked; `auto` and `deny` switch the layers off and on.
- **Questions, not permission dialogs.** `ask_user_question` ends the turn that asked, and the answer arrives as a
  new turn — which is why a question costs nothing while it waits. Voice and a click post the same answer to the same
  route.
- **Secrets as metadata.** The agent learns that `github_token` exists, what it is for and who may use it. The value
  goes from a backend into one invocation — a tool call, a child process's environment, a request header — and is
  never returned to a model.
- **A pool of models.** Several profiles with roles and priorities; `Cmd/Ctrl+]` moves to the next one, and the
  change becomes a new generation at the next turn boundary, because Pi resolves a model when a session is created.
- **Stop and audit.** `POST /stop` kills running commands, interrupts turns and stops background workers. Every
  effect is written to an append-only trail by name and outcome, never by value.
- **One supervisor for running work.** Background requests, `run_command` processes, task workers and terminals are
  listed and stopped through one work supervisor — from the process panel, by asking Clark (`list_work` /
  `stop_work`), by `POST /stop`, or by shutdown. Background requests run at most 3 at a time (1/3/5 in Settings)
  with a queue of 10; every child runs in its own process group, so a stop reaches its grandchildren. A command the
  model runs inherits only an allowlist plus the secret the broker granted it, so a token exported in the node's
  environment (for example `GH_TOKEN`) is no longer visible to `run_command`; a terminal keeps the person's own
  environment minus what the node itself loaded. After a restart, each unfinished piece of work is reported once
  in its conversation. (`apps/runtime/src/work-supervisor.ts`, `work-recovery.ts`, `child-env.ts`)

## What does not work yet

Stated plainly, because a bootstrap that hides this is worse than useless:

- The **desktop shell** beyond the surface its typed IPC bridge exposes: the browser suite
  proves the client's branch when a directory dialog is present, not an Electron build.
- Live **OAuth**, **Google Calendar**, the **MCP streamable-HTTP client transport** for connecting
  to external MCP servers (stdio is built and tested; the node's own `/mcp` endpoint is above), and the **macOS/Linux native drivers**. Their contracts, state machines and
  refusals are implemented and tested; those transports are not.
- **A real artifact download for a `git`/`npm` install source.** `/packages/install` resolves,
  locks and activates a `local` package end to end (bytes already on disk; see
  `apps/runtime/test/package-install-local-chain.spec.ts`), because verification is `digest-only`
  and there is nothing to fetch. A remote source still refuses before that point — the transport
  that would turn a resolved `git`/`npm` entry into bytes on this node does not exist yet.
- **A real consent flow feeding `grantedCapabilities`.** The public install route no longer trusts
  a client-declared grant in the request body (a forged one could not become authority; see
  `apps/runtime/test/package-install-route.spec.ts`) — it fails closed with an empty grant set
  instead. A freshly installed package therefore activates but registers no capability a dispatched
  task can use; that seam is precise and named in `apps/runtime/src/application/package-install.ts`,
  not silently missing.
- The **install and capability lifecycle** in the interface: the cards render and the
  refusals are honest, and no install has been run end to end from the browser.

## Requirements

- Node.js 22.19 or newer (24 recommended; the runtime executes TypeScript directly)
- pnpm 12 via Corepack

Core features need no native modules: SQLite comes from Node's built-in `node:sqlite`.

Semantic search is the one exception, and it is optional. When `sqlite-vec` and the local embedding
runtime are installed, history can be indexed as vectors and fused with the lexical results by
reciprocal rank fusion; when they are not, the node searches lexically and reports why. Neither is
required to install, boot, or pass the test suite — see "Turning semantic search on, and when not
to" in `docs/mini-app/jev-configuration.md`.

## Getting started

The quickest path is the installer. It checks the machine, clones the repository and runs the
interactive onboarding (model, key, data directory, local or Docker):

```bash
curl -fsSL https://raw.githubusercontent.com/digitopvn/clarkcant/main/tools/install.sh | sh   # macOS / Linux
irm https://raw.githubusercontent.com/digitopvn/clarkcant/main/tools/install.ps1 | iex          # Windows PowerShell
node tools/setup.mjs                                                                          # from a checkout
```

[`docs/installation.md`](docs/installation.md) covers every platform, Docker, a VPS with HTTPS,
non-interactive setup and troubleshooting. By hand:

```bash
corepack enable
pnpm install
pnpm verify                 # invariants, typecheck, lint and the full test suite
node apps/runtime/src/main.ts --label dev
```

The node keeps its data in `~/.clarkcant`. If yours is already in `./.data`, add `--data-dir ./.data`.

The node prints its identity on startup. Open it in a browser with the link this prints
(`pnpm run build` first, once, so that the node has a page to serve):

```bash
pnpm clarkcant web code
```

A program uses the bearer token in `~/.clarkcant/identity.json` instead.

```bash
# /health, /openapi.json and /.well-known/clarkcant.json are unauthenticated; everything else needs the token.
curl -s -H "authorization: Bearer $(node -e 'console.log(require(require("os").homedir() + "/.clarkcant/identity.json").localToken)')" \
  http://127.0.0.1:8765/health
```

Or use the CLI, which finds the token in the data dir:

```bash
pnpm clarkcant status
pnpm clarkcant ask "what can you do?"
```

Run the P0.1 SDK lifecycle probe:

```bash
node packages/pi-adapter/src/probe-cli.ts            # report to stderr
node packages/pi-adapter/src/probe-cli.ts --json     # machine-readable
node packages/pi-adapter/src/probe-cli.ts --write    # refresh docs/research/compatibility-lock.md
```

## Layout

```text
apps/        runtime (headless node), web, desktop, worker, cli
packages/    contracts, storage, core, pi-adapter, node-link, capability-host,
             integration-sdk, widget-sdk, widget-host, mcp-adapters, host-adapters,
             execution-supervisor, voice-adapters, conversation-client, design-tokens
packs/       project-work, data-canvas, browser-playwright, computer-macos,
             computer-linux-desktop, google-calendar
examples/    note-widget, media-widget-contract, mcp-app-fixture
docs/        the blueprint, the compatibility lock, and the conformance ledger
```

Every workspace package declares `clarkcant.phase` and `clarkcant.status` in its
`package.json`, so any file can be traced back to the milestone that owns it. `phase` is the
milestone that owns the package; `status` is the package-level claim about the package's own
code, and it is one of three words. `implemented` — that code is written and exercised by
tests in this repository. `stub` — the package still owes its own code, and nothing outside
this repository is what holds that work back. `external-blocked` — the package still owes work
that cannot be finished or validated here, because it waits on something outside this
repository: an account, a signing identity, a service or device this machine does not have, or
a second host — the gate the registry entry carrying the gap names in `externalGate` (#2, #3,
#4 and #5 are the gates this program keeps open). The word is coarser than a capability's
status in [`IMPLEMENTATION_STATUS`](packages/contracts/src/implementation-status.ts): one
package can carry several entries at different statuses, and the entries are where the split
lives. The two words split on the package's own purpose rather than on whether a gate exists
somewhere in it: a package is `external-blocked` when the work its own purpose depends on
cannot be finished or validated here, so nothing it ships can be exercised on this machine
(`packs/google-calendar`, `packages/node-link`), while a package that also ships code this
repository runs and tests stays `implemented` even when a capability it carries is incomplete —
that incompleteness is named in the entry, not in the manifest
(`packages/integration-sdk`, `packages/widget-cli`). `pnpm invariants` enforces the field's presence and vocabulary, along with the
documentation manifest hashes, the absence of committed credentials, pinned dependency
specifiers, and the TypeScript syntax that Node's type-stripping loader cannot execute.

## Design decisions worth knowing

- **Contracts are runtime-validated, not just typed.** They cross process, node and
  release boundaries, where a compile-time type stops being evidence.
- **Zero-dependency SQLite.** `node:sqlite` avoids a compiled dependency in the storage
  layer, which matters for the supply-chain story.
- **Supply-chain policy lives in `pnpm-workspace.yaml`.** pnpm 12 reads security settings
  there, not from `.npmrc`: a 24-hour minimum release age, exotic sub-dependency blocking,
  and an explicit `allowBuilds` list so no package runs a lifecycle script unreviewed.
- **The step from "installed" to "usable" is explicit.** `installed`, `loaded`,
  `authenticated`, `authorized` and `healthy` are separate facts, because "the package
  installed" and "the integration works" are different claims.
- **Uncertainty is a resting state.** `unknown` is never retried into `failed` or
  `succeeded`; it waits for observation.

## Documentation

UI/UX direction lives in [DESIGN.md](DESIGN.md), and the agent workflow in
[AGENTS.md](AGENTS.md). Attachments are evidenced by [browser tests](apps/web/e2e/attachments.spec.ts)
and [runtime tests](apps/runtime/test/attachment-in-turn.spec.ts); do not infer from the attachments
work that the voice/action parity or compact desktop phases are complete.

Read in this order: [`docs/scope-lock.md`](docs/scope-lock.md),
[`docs/system-architecture.md`](docs/system-architecture.md),
[`docs/conformance-traceability.md`](docs/conformance-traceability.md). The blueprint as a
whole starts at [`docs/README.md`](docs/README.md).

## Licence

Apache-2.0. See [`LICENSE`](LICENSE).
