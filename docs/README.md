# ClarkCant — Workspace blueprint

> English (default) · [Tiếng Việt](README.vi.md)

**Date:** 16/09/2026 · **Status:** design blueprint. This repo already has a bootstrap implementation: real behavior is owned by the code in `apps/` and `packages/`, and verification status lives in [conformance-traceability.md](conformance-traceability.md) and the `README.md` at the repo root.

## Product decision

**One Clark, one continuous workspace.** Voice leads. Users can manipulate results on the canvas, create and remix mini-apps, and use full chat whenever they choose. Every core journey needs a path without speech. Desktop, web and paired machines share one runtime family.

[ADR-005](research/adr-005-voice-first-workspace.md) supersedes the v2 chat placement rule and maps its acceptance checks to the new target. This decision does not enable the workspace or change existing evidence.

## Reading order

Before changing UI/UX, read [DESIGN.md](../DESIGN.md) to stay true to the interaction direction. The working process for agents lives in [AGENTS.md](../AGENTS.md); evidence and implementation limits live in [conformance-traceability.md](conformance-traceability.md).

1. [Scope lock](scope-lock.md): goals, IN/OUT and the decisions that replace v1.
2. [System architecture](system-architecture.md): stack, process, domain, contracts, security and data.
3. [Distributed runtime](distributed-runtime.md): VPS install, pairing, remote delegation, disconnect/recovery.
4. [Widgets & extensions](widgets-and-extensions.md): rich catalog, agent-defined actions, custom mini-apps, pin and lifecycle.
5. [Widget developer standard](widget-development.md): authoring contract, SDK UX, conformance, package/publish flow and directory metadata.
6. [Installation](installation.md): cross-platform installer, interactive onboarding, Docker and VPS with HTTPS. [Integration & onboarding](integration-onboarding.md): research/install/auth/reload, Google Calendar, quick play and needs-based setup. [Releases](releases.md): one Clark version, SemVer from Conventional Commits, stable/beta channels, release-note data and the changelog; [release signing](release-signing.md) for maintainers; [ADR-004](research/adr-004-desktop-packaging.md) for the packaging proposal.
7. [Browser & Computer Use](browser-computer-use.md): core/pack boundary, driver, node targeting and takeover.
8. [Implementation plan](implementation-plan.md): dependencies, work packages, gates, acceptance scenarios.
9. [Research & decisions](research-and-decisions.md): upstream verification results, choices/rejected alternatives, sources.
10. [Jev selector](mini-app/jev-configuration.md): operation and privacy of the decision layer — choosing TypeSafe Jev or Cloudflare Clef, configuration, what is sent out, telemetry, fallback.
11. [ADR-001 — Gemini Live for voice](research/adr-001-gemini-live-provider.md) and [P0.1 compatibility lock](research/compatibility-lock.md): the decision that replaces the blueprint, and the Pi SDK lifecycle as actually measured.
12. [Open interfaces](open-interfaces.md) ([Tiếng Việt](open-interfaces.vi.md)): API, MCP, WebSocket, CLI for third-party applications and AI tools.
13. [Changelog](CHANGELOG.md): old constraints that have been replaced.
14. [Adaptive agent substrate](adaptive-substrate.md) ([Tiếng Việt](adaptive-substrate.vi.md)): **target architecture, not shipped** — runtime fabric, capability discovery, reach-expansion consent, standing work, delivery and self-improvement, and what core owns versus what stays replaceable.

The JSON files in [examples](examples/) only illustrate **the app's own contracts**; they are not the official wire protocol of Pi/MCP/A2A, nor runnable configuration before the app is implemented.

## Document precedence

Latest user request → scope-lock → system-architecture → topic documents → implementation-plan. The v2 set **replaces** the v1 scope rather than stacking on top of it. Old UI screenshots are visual reference; they do not lock topology, navigation or security promises.

[DESIGN.md](../DESIGN.md) owns the UI/UX direction; [system-architecture.png](system-architecture.png) takes precedence over the prose except for the chat placement labels superseded by ADR-005. These are design sources, not evidence that a feature has shipped. In particular, Autonomous is the target policy; the current command execution path still uses approval, see [model-turn.ts](../apps/runtime/src/model-turn.ts) and [gateway.ts](../apps/runtime/src/gateway.ts).

## Release scope

- First desktop client: macOS Apple Silicon; shared web client for server nodes.
- Headless runtime: Linux VPS; OCI image first, bundled Node runtime package + service installer later within the same release gate.
- Nodes of the same owner pair and exchange task/message/artifact/status; no multi-master DB sync is needed.
- Built-in widgets and sandboxed mini-apps/MCP Apps share instance identity across workspace views and pins.
- Setup, installation, authentication and reload remain accessible with chat open or closed, subject to consent and rollback limits.
- Browser Use and Computer Use are key capabilities, with drivers packaged as extensions; permissions and lifecycle live in core.
- Voice shares the task/action model; native mobile and a commercial marketplace are not part of this release.

## Change-scoped CI checks

The [CI](../.github/workflows/ci.yml) workflow keeps the verify, secret scan, browser E2E and desktop smoke gates. The [classifier](../tools/ci-test-scope.mjs) only trims the steps of the verify job when the entire diff belongs to the allowed prose list or `docs/manifest.json`; invariants still run. The remaining gates are not skipped by this classifier. A diff with code, an unknown path, a missing base or a classification error still runs in full.

A manual run of the workflow (`gh workflow run ci.yml -f e2e_specs="apps/web/e2e/connected-app.spec.ts" -f e2e_repeat=5`) can limit the browser E2E job to chosen specs, each a path or `path:line`, and repeat each selected test with retries off. With both inputs empty it runs the whole suite once, as a push does.

Changes that include code still run the full Vitest suite on both Node versions; tests are not selected per package because many safety constraints cut across packages. The journey check commands and the completion requirements for UI changes are in [AGENTS.md](../AGENTS.md); CI already has browser E2E and desktop smoke, but fixtures do not prove that a real provider works. A BLOCKED result must be read together with the missing condition.

Live suites only run when opted in. Once enabled, if a credential/model is missing or no evidence is received from the provider, the smoke/calibration fails with reason `BLOCKED`; it does not turn into PASS through a fallback. [Live smoke](../apps/runtime/test/jev-live.spec.ts), [Clef live smoke](../apps/runtime/test/clef-live.spec.ts) and [calibration](../apps/runtime/test/jev-calibration-live.spec.ts) own the execution conditions; a generic HTTP error does not prove a correct model rejection.

Run `node tools/scan-secret-history.mjs` to check a fully fetched Git history; the [scan script](../tools/scan-secret-history.mjs) owns the detection patterns and output limits. The scope covers file versions still reachable in history, including documents and deleted files; this is a pattern-based check and does not prove that every kind of secret is detected. A shallow clone or an unreadable Git repository makes the check fail. Results only state the object ID and pattern type, never the secret value.

## Four statements that must not be advertised falsely

“Package installed” does not mean “integration usable”. “Local-first” does not mean “data never leaves the machine”. “UI closed” does not mean “work on the VPS stopped”. “Signed/iframe/container” does not mean “absolutely safe”.

Sources [R01–R30](research-and-decisions.md#4-official-sources) confirm the upstream primitives. The concrete architecture, limits, protocols and milestones are design decisions of this document set, not features already available in Pi.
