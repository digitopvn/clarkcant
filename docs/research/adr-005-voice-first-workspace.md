# ADR-005 — One Clark, one continuous workspace

> English (default) · [Tiếng Việt](adr-005-voice-first-workspace.vi.md)

**Accepted product direction** for [#783](https://github.com/digitopvn/clarkcant/issues/783)
and [#784](https://github.com/digitopvn/clarkcant/issues/784). Implementation and rollout
require separate evidence. [Conformance](../conformance-traceability.md) records what has been tested.

## Decision

Voice is the primary way to tell Clark what to do. A person can point at a result,
change part of it on the canvas and return to the same work later. Chat remains a
fully functional, optional view. Requiring an open transcript would make each
manipulation a navigation step and make the current message stand in for the selected
object. A separate voice app would split task identity and make retries unsafe.

This supersedes the v2 requirement to place every result in an agent message, including
the “Conversation is the app” labels and the example return path in the
[architecture diagram](../system-architecture.png). Keep the diagram's runtime and
trust boundaries. Keep the chat paths for setup, controls and results, including
slash commands. The [voice provider decision](adr-001-gemini-live-provider.md) is unchanged.

## Consequences

- With chat closed, summon work from the Orb, act on the canvas and inspect or stop
  a particular run. With speech unavailable or unwanted, complete the same journeys
  using text and accessible controls. Host and platform consent still apply.
- Developers and general users must each be able to invent an interactive tool,
  combine data from approved sources, revise one part, save it and remix it with
  fresh data. A layout or copied binding grants no rights. Recheck the target,
  revision and authority at use. Privileged controls stay with the host.
- One home orders workspace metadata per working context. A scene references
  existing conversations, runs, widget instances and artifact revisions. Each node
  keeps its execution and resource authority. A client can change its view without
  moving work, replaying effects or activating another microphone. See
  [deployment profiles](../distributed-runtime.md).
- Extend the existing runtime and widget formats. Preserve history, drafts, pins,
  permissions and artifacts through upgrade and rollback. Test returning to chat
  with the new surface disabled. Do not roll out the new surface automatically.

## Acceptance and ownership

These are **additional release checks**. Baseline IDs keep their evidence and their
safety checks. The right column maps the old placement assumptions to the proposed
[workspace scenarios](https://github.com/digitopvn/clarkcant/issues/796).

| Retained checks | What must also be proved |
| --- | --- |
| V01, V16, J1, T44, T62–T63 | UX-01, UX-02, UX-06, UX-16. Start without a mic or account, complete an accessible action with chat closed, then reopen chat with history and drafts intact. |
| V17, T64–T68, T73 | UX-03, UX-04, UX-05, UX-18. Resolve a corrected utterance against the original selection once. Keep mute, interruption, targeted cancellation and emergency Stop distinct. |
| V07–V13, J2, J3, J5, T20–T52 | UX-07–UX-10. Compose and reuse a tool, undo one change, recheck permissions and retain one live widget owner across views. |
| V02–V06, V18, J4, T01–T19, T69–T72 | UX-11–UX-15. Reconnect, resolve competing drafts, inspect the exact revision and verify no duplicate or unauthorized effect on independent hosts. |
| V14–V15, J6, T53–T61 | UX-17, UX-19, UX-20. Verify exact selections and captures, consent, takeover and recovery. UX-19 gates only the optional numbered lens. |

[Keyboard](../../apps/web/e2e/accessibility.spec.ts) and
[widget library](../../apps/web/e2e/widget-library.spec.ts) checks protect composer access
and state when chat is open. [Voice controls](../../apps/web/e2e/voice-control.spec.ts)
use a scripted provider. None prove a chat-closed journey or real speech. Keep
[provider tests](../../apps/web/e2e/voice-live-provider.spec.ts), native device tests
and independent-host evidence separate from fixtures.

Continue to use #209 for continuity, #507 for runtime capabilities, #764 for
realtime interaction and #772/#778 for reliable controls. #796 owns release
evidence, including independent completion by both audiences and recovery with
the workspace disabled.

## Addendum: the stage layout is the default ([#1135](https://github.com/digitopvn/clarkcant/issues/1135))

The stage layout ([#1121](https://github.com/digitopvn/clarkcant/issues/1121)) draws this decision on screen: the
Orb in the middle, results beside it, and chat as a drawer over the same transcript and composer. It was opt-in while
parts were missing. It is now the default, so the consequence above that says not to move people to the new surface
automatically no longer applies to this layout: an install where nobody chose a layout draws the stage after it
updates. [DESIGN.md](../../DESIGN.md) §6.1 says how it behaves.

- The classic layout stays a supported choice in Settings → Experience, by a sentence, with `/layout`, or by the
  agent. A stored choice is kept. This is the return path the consequence above asks to have tested.
- The change is a layout, not a second application. History, drafts, pins, permissions, running work, widget formats
  and the typed actions are the same in both, and changing layout replays nothing and grants nothing.
- A journey that covers behaviour has to hold in both layouts. The browser suite runs them on the stage by default,
  and `CC_E2E_LAYOUT=classic` runs the same journeys on the classic layout, which CI does for changes on their way to `main`; the `stage-*.spec.ts` journeys cover the
  stage with chat closed.
- The flip does not add evidence for real speech, native devices or independent hosts. The acceptance checks above
  still stand for those.
