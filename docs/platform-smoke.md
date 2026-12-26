# Smoke that can only run on macOS

> English (default) · [Tiếng Việt](platform-smoke.vi.md)

This document exists because three things in the project **cannot be checked on the Windows machine used for
development**, and the right way to handle that is to say so rather than silently skip them. Nothing here is recorded
as "passed".

**Missing condition: a macOS machine with a real display (and a person sitting in front of it to answer the operating
system's dialogs).** [CI](../.github/workflows/ci.yml) does run on a hosted macOS runner: the unit suite with the
command isolation cases, the widget tooling and the reference theme browser journeys. Nobody sits in front of that machine to answer a dialog, and the
desktop shell's smoke is not part of what it runs, so it does not replace what is below.

[Platform evidence](../.github/workflows/platform-evidence.yml) is a second workflow, started by hand and required by no
merge. GitHub offers it only once the file is on `main`; until then, use `pnpm evidence platform`. It runs the command isolation cases, the desktop adapter specs and the desktop shell's smoke on hosted macOS and
Windows machines, and uploads one record per system with the titles of the checks and how each ended. `pnpm evidence
platform` does the same on the machine in front of you. The part of the smoke that reads a selection and takes a picture
of another app's window exists only for X11, so the record lists it as not run on both systems.

## Three things that cannot be checked elsewhere

1. **TCC (macOS privacy permissions).** Screen recording and microphone permissions are owned by the operating system,
   and the permission prompt only appears on macOS. On Windows, the node reports `needs-permission` — correct, but
   that is *the same state* produced by a different operating system, so it does not prove the macOS path.
2. **Window bounds on macOS.** `electron . --smoke-test` reads `getBounds()` and `getMinimumSize()` from the real
   window. Windows has its own tracking floor; macOS (NSWindow) has a different one, so the 20×50 figure in
   `COMPACT_MIN_SIZE` is only confirmed on Windows until someone runs it on macOS.
3. **Local wake-word detector.** The current shipped build **has no** detector, and the toggle in Settings is disabled
   with a reason (phase 8). If one day there is a detector using AVFoundation/on-device, it too would only run on
   macOS, so this is the place to check again — right now there is nothing to check, and that is why it is on this
   list rather than in a skipped test.

Commands kept inside their project are not on this list: the macOS runner in CI runs those cases against the real
`sandbox-exec`, and fails when it does not hold. The command below repeats them on a macOS version CI does not have.

## Commands for the macOS operator

```bash
# 1. Install
corepack enable
pnpm install

# 2. Desktop shell smoke — expected: exit 0 and JSON with "failed": []
#    It also opens a second window on another home, and checks that this window gets nothing of the desktop app.
pnpm --filter @clarkcant/app-desktop run smoke

# 3. A real running node, to look at the window
node apps/runtime/src/main.ts --data-dir ./.data --label macos-smoke

# 4. The full e2e suite (needs free ports)
pnpm test:e2e

# 5. All verification gates
pnpm verify:full

# 5b. Commands kept inside their project — expected: the cases run under "sandbox-exec" and pass
pnpm exec vitest run packages/execution-supervisor/test/confinement-held.spec.ts apps/runtime/test/command-canary.spec.ts
```

Two steps need a human hand, because they are operating system dialogs:

```bash
# 6. Desktop session: open a screen-control session, then grant permission to ClarkCant
#    System Settings → Privacy & Security → Screen Recording → ClarkCant → on
#    Then re-run (2) and confirm the session moves from "needs-permission" to "available".
#    The card must state that the permission belongs to the operating system, and that the node cannot grant it itself.

# 7. Voice: enable the microphone for ClarkCant
#    System Settings → Privacy & Security → Microphone → ClarkCant → on
#    Then run: pnpm exec playwright test apps/web/e2e/voice.spec.ts
```

## When there are results

Record in the PR or in this section: the macOS version, the Electron version, the smoke's JSON output, and the bounds
that `getMinimumSize()` returns. If `COMPACT_MIN_SIZE` is wrong on macOS, that is a finding, and fixing it is the job
of a separate change — not adjusting the number to fit the machine.

## Windows: what a stop guarantees

This one is not a manual smoke. It runs on the Windows CI runner, and it is written down here because the guarantee
differs from macOS and Linux.

- **On macOS and Linux,** a stop signals the command's whole process group. That group includes a child the shell
  starts after the stop.
- **On Windows,** a stop runs `taskkill /T /F`, which ends the command's tree as it is at that moment. Once the shell has
  exited, the processes it left running are also found and ended. They are found by their parent pid and by a creation
  time inside the shell's lifetime. So when a `.cmd` shim (the `gh` and `pnpm` wrappers) starts its command just after
  the kill, the command is still stopped.
  - That lifetime runs from the shell's recorded start to its recorded exit, not to the stop. A process that later
    reuses the shell's pid, and anything it starts, is therefore never ended. When the exit was not recorded, nothing
    is searched for.
  - `apps/runtime/test/process-tree.spec.ts` checks this on Windows: "stopping a command a .cmd shim started, on
    Windows".
- **What Windows does not guarantee.** A process whose own parent had already exited before that search has no living
  link back to the command, and it is not found. An example is the grandchild of a shim whose child exited first. A Job
  Object would reach it, but Node cannot create one without a native addon.

## Service containers on macOS and Windows: covered by manual platform smoke

A package's service runs only inside a Linux container (`apps/runtime/src/service-container.ts`). CI checks that
boundary in real containers on Linux under three engines: rootful Docker (the `verify` job), rootless Docker
(`service container (rootless docker)`) and rootless Podman (`service container (rootless podman)`). The `verify` job
runs the suite once more as root, for a node run as root, whose service is another user than the node. The same suite runs
on the macOS and Windows CI runners too, but there it finds no engine and skips its real-container tests. So on those
two systems the engines are **covered by manual platform smoke**, not by CI.

Linux CI runners try Google's [public Docker Hub cache](https://cloud.google.com/artifact-registry/docs/pull-cached-dockerhub-images)
for the [pinned service image](../apps/runtime/src/service-container.ts). The engines check the same digest and can
fall back to Docker Hub. This [runner configuration](../.github/workflows/ci.yml) affects only CI. No local setup is required.

**Why not in CI.** Docker Desktop and Podman machine both run Linux containers inside a Linux virtual machine. The
GitHub-hosted macOS runners run on Apple silicon without nested virtualization, so that virtual machine cannot start.
The GitHub-hosted Windows runner's Docker runs Windows containers only, and WSL 2, which both engines use on Windows,
needs nested virtualization the hosted runner does not provide. Self-hosted runners are not used for this.

**Missing condition: a macOS or Windows machine with Docker Desktop or Podman machine installed.**

Run the suite once per engine. Only one engine may answer at a time. The node tries Docker before Podman, so quit
Docker Desktop before the Podman run.

```bash
# Once: install
corepack enable
pnpm install

# Docker Desktop. On Windows, switch it to Linux containers first.
docker version --format '{{.Server.Os}}'     # expected: linux
pnpm exec vitest run --reporter=verbose apps/runtime/test/service-container-engine.spec.ts apps/runtime/test/service-container.spec.ts

# Podman machine, with Docker Desktop quit
podman machine init                          # once
podman machine start
podman info --format '{{.Host.Security.Rootless}}'   # expected: true
docker version                               # expected: fails, so the node finds Podman
CC_EXPECT_ROOTLESS_PODMAN=1 pnpm exec vitest run --reporter=verbose apps/runtime/test/service-container-engine.spec.ts apps/runtime/test/service-container.spec.ts
```

On Windows PowerShell, set the variable before the last command with `$env:CC_EXPECT_ROOTLESS_PODMAN = "1"`, and
remove it afterwards with `Remove-Item Env:CC_EXPECT_ROOTLESS_PODMAN`.

Expected: every test in "a service container on a real engine", "a service's provider key on a real engine" and "the
media render package's service on a real engine" passes. The only tests that may be skipped are the two resource-limit
tests, and only when the engine reports that it does not enforce limits; record which. On the Podman run,
`CC_EXPECT_ROOTLESS_PODMAN=1` fails the suite instead when Podman does not report the limits enforced.

The same run is the only check of the container's writable surface on these two systems: the probe expects `/run`,
`/var/tmp` and `/dev` to be read-only, `/dev/shm` to be absent (Docker) or read-only (Podman), `/tmp` and the private
folder to be the only writable mounts, and nothing written to `/tmp` to run. The media render test reads the engine's
log driver for the running service and expects `none`. Podman machine reaches these flags (`--log-driver none`,
`--read-only-tmpfs=false`) through its remote client, which CI does not exercise.

Record in the PR or in this section: the operating system and its version, the engine and its version, and the verbose
test output. A failure is a finding for its own change. Do not adjust the test to fit the machine.

## First desktop launch and private photo drafts

Use a fresh desktop profile with no saved window placement. Check that the client starts as a silent Orb with
keyboard focus. Press Enter to open the welcome screen, then try dropping a PNG directly on the collapsed Orb.
Both paths should reach a usable window without requesting a microphone or an account. Reopen with a saved window
placement and check that the normal window returns.

On the welcome screen choose **Edit a photo**, drop a file or paste an image. Try up to four PNG,
JPEG or still WebP files of at most 25 MiB each. Change one image, export a copy and verify the original is unchanged. Check that **Get started**
and opening and closing Settings in the same window preserve the edits. The local tray is separate from message
attachments. Pasting into the composer still attaches a file. Verify that the tray sends no photos and that
removing a draft, clearing the tray, reloading or closing the window discards the corresponding local edits.
Export copies first.

## Linux windows: X11, native Wayland and Hyprland

The window modes (normal, expanded, compact, orb), the pin, focus, minimize and full screen go through one semantic
controller in the desktop shell (`apps/desktop/src/window-controller.mjs`). The shell picks its backend from the desktop
session (`apps/desktop/src/window-session.mjs`) and reports the choice in `desktop:getStatus` as `window.backend`,
`window.session` and `window.backendReason`. Every window answer also lists the parts it asked the window system for
(`applied`) and the parts this session cannot honour (`unsupported`), so the client never shows geometry or a pin that
did not happen.

Check the native window with a draft and an attached file. With voice closed, choose **Shrink to Orb** on the title bar. In builds with the named window modes, the conversation stays mounted and the Orb becomes the restore button. Press Space or Enter or activate the Orb by touch. Check that the same conversation, draft, attachment and composer focus return. Resizing must not request microphone access. Repeat with a running voice session and use its compact controls to return without opening another session. Older shells may offer the compact bar only.

In builds with **Settings** on the Orb, press Tab from the restore button and press Enter.
Check that Settings opens in a usable window while the composer stays out of the way. Press Escape.
Verify that the window returns to the Orb and focus returns to Settings. No voice session should start.
With voice already active in the Orb or compact bar, say “Open Settings”. Check that the microphone
and End controls remain available. Try both dismissing Settings with voice still active and ending
voice first. In the latter case the Orb should stay silent. If the window manager denies expansion,
check for a visible reason and usable controls. A newer window action takes precedence over restoration.
Also test a small remembered window. When the shell restores less than 320 pixels of width or
360 of height, expect an explanation and a return to the original controls. Expand and resize
the window, then reopen Settings. Check that muting replies leaves the microphone unchanged.

Compare the actual restored bounds across several cycles. At 150% scale on Windows, Electron 44.3.0 can round a size by one device-independent pixel on the first restore. Check for cumulative movement separately.

What each Linux session gets today:

- **X11, and XWayland** (a Wayland session started with `--ozone-platform=x11`): the same Electron geometry as macOS and
  Windows. The app sets the window's size and position and keeps it on top. CI runs the desktop smoke under Xvfb at
  100, 125, 150 and 200% scale (`pnpm --filter @clarkcant/app-desktop run smoke:scales`), so this is the only Linux path
  with automated coverage. Under XWayland the compositor may still override placement or
  stacking; that has not been measured.
- **Native Wayland**, Electron's default since version 38 when the session is Wayland: the compositor decides where
  windows go, and no standard protocol lets an app keep its window above others. The shell still sends full bounds,
  but only the size takes effect. Every mode answer lists `position` as unsupported. A pin request is refused with that
  reason and never sent, and the window chrome hides the pin button. A tiling compositor may also ignore the size of a tiled window; the answer reports the size the window
  actually has.
- **Hyprland**: there is an adapter (`apps/desktop/src/hyprland-window-controller.mjs`) that maps the modes to Hyprland
  dispatchers over its request socket. Compact and orb float the window at their size, the orb also pins it (shown on
  every workspace), and expanded maximizes it. Pin floats the window and pins it. Minimize is refused, because Hyprland
  has no minimized state. **The adapter is unverified: it has unit tests against a stand-in socket, and nobody has run
  it on a real Hyprland or Omarchy session yet.** It is therefore off by default. It runs only when asked for with
  `--window-backend hyprland` or `CLARKCANT_WINDOW_BACKEND=hyprland`, and only when `HYPRLAND_INSTANCE_SIGNATURE`
  names a running Hyprland. The first IPC failure hands the window back to Electron geometry (with the native Wayland
  limits above) for the rest of the session, and later answers carry `degradedFrom`.

**Missing condition: a Linux machine running Hyprland (for example Omarchy) with a real display.** To check the adapter
there:

```bash
corepack enable
pnpm install
# 1. The shell smoke on the default backend. Expected: exit 0 and "failed": []; under native Wayland the pin check is
#    "a pin this desktop cannot honour is refused".
pnpm --filter @clarkcant/app-desktop run smoke
# 2. A real window under the Hyprland backend; stderr says if it ever gives up on Hyprland.
CLARKCANT_WINDOW_BACKEND=hyprland pnpm dev:desktop
# 3. Try the Orb, restore, pin and full-screen buttons. From developer tools (Ctrl+Shift+I), also exercise
#    await window.clarkcant.setWindowMode("compact"), then "expanded" and "normal".
#    After each step, in a second terminal, read what Hyprland reports for the window:
hyprctl clients -j | jq '.[] | select(.title == "clarkcant") | {floating, pinned, fullscreen, at, size}'
```

Record in the PR or in this section: the Hyprland version (`hyprctl version`), the Electron version, the smoke's JSON,
and for each mode the `hyprctl clients` entry. A mismatch is a finding for its own change.

## Selections and region capture: what to check on Windows and macOS

What each system can do, and what has been proven so far, is in
[browser-computer-use.md §8.2](browser-computer-use.md#82-selections-and-region-capture-as-implemented-today). CI proves
the Linux X11 path in the desktop smoke. The Windows and macOS adapters have only been tested against recorded output,
and the shell smoke does not exercise them.

**Missing conditions: a Windows computer and a Mac, each with a person in front of it, and one of them with two monitors
at different scales, one of them placed to the left of the main one.**

Start the app with `pnpm dev:desktop` and a throwaway folder of test files. In Settings → Control, turn on **See what I
point at**, **Take a picture of an area** and **Keep a copy**. Each must ask in a system dialog, and none may turn on
another. Then check, on each system:

1. Select two files in Explorer or Finder and press `Ctrl/⌘+Shift+Space`. The tray must name those two files and no
   path. On macOS the first use asks for Automation; decline it once and check that the refusal says where to allow it.
2. Select text in Notepad or TextEdit and press the key again. On macOS this needs Accessibility to be allowed already;
   without it, nothing may ask for it.
3. On Windows, open two tabs in one Explorer window and press the key. Expected: a refusal that asks to drop or choose
   the files.
4. Draw an area on each monitor, save a copy and compare it with the system's own screenshot at the same place. Repeat
   at 100%, 125% and 150%, and with one display turned on its side. Every pixel must match, and no edge may show a
   neighbouring window.
5. Choose **A window or a screen…**, pick a window, and move it while the dialog is open. Then cover part of it with
   another window. Then unplug the monitor it is on. Expected each time: a refusal, and nothing in the tray.
6. Open a password manager over the area. Expected: a refusal.
7. On macOS, take Screen Recording away while Clark runs. Expected: a refusal that names the permission, and **What this
   computer can do** shows it.
8. Lock the screen with something in the tray, the Orb listening and Clark reading an answer aloud. Unlock it after a
   while. Expected: the voice stops at the lock, the tray is empty afterwards, and the microphone and the voice stay off
   until the microphone is turned on. Repeat with sleep.

Record in the PR or in this section: the system and its version, the monitors with their scales and positions, how long
the summon key took, and the result of each step. A mismatch is a finding for its own change.

## Why there is no skipped test

A `skip` test on this machine would make the test suite say "green" while the thing it was meant to check has never
run. The right thing is: no test exists for the first three items in "Four things that cannot be checked elsewhere",
and this document states the missing condition and how to run them where they can run. The service container suite is
the exception named above: it does exist, runs in CI wherever an engine answers, and skips only where none does, which
the manual run in "Service containers on macOS and Windows" covers.
