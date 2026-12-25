---
title: Orb Stage desktop redesign
---

# Orb Stage desktop redesign

Epic [#1121](https://github.com/digitopvn/clarkcant/issues/1121). Approved by the owner on 24/12/2026. Visual layer over [#783](https://github.com/digitopvn/clarkcant/issues/783).

## Design references

`design/*.jpg` are the approved screens (1440×900, dark and light); `design/tokens.md` holds colours, fonts and the Orb layers; `design/notes.vi.md` the interaction notes. Text in the screens is sample data: nothing from them may appear in the product as if it were live.

## Rules

- The stage shell lives in `packages/conversation-client/src/stage/`, behind the `classic | stage` preference, default `classic` until #1135.
- Reuse the typed actions, widgets, canvas, coding agent work and settings that already exist. No second task engine or permission path.
- The classic shell, its selectors and its tests do not change behaviour.
- Every new animation stops under reduced motion. EN and VI strings for everything.

## Order

| Step | Issues | Depends on |
| --- | --- | --- |
| Foundation | #1122 seam, #1123 theme, #1124 Orb | none |
| Stage shell | #1125, then #1126 diff anchor | foundation |
| Agents | #1127 events, #1128 cards and detail, #1129 `agy` | #1120 merged |
| Artifact | #1130 library, #1131 sheet, #1132 document, #1133 canvas, #1134 slides and dashboard | stage shell |
| Default and documents | #1135 | all above |

## Decisions

Recorded on the epic. Decisions made while building go on the issue or PR that needs them.
