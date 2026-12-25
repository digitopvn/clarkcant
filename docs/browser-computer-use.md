# Browser Use & Computer Use — Decision and Driver Architecture

> English (default) · [Tiếng Việt](browser-computer-use.vi.md)

**Date:** 16/09/2026. Browser Use is a general capability; the `browser-use` project is one implementation that may be used. Do not conflate the two meanings.

## 1. Decision: core governs, packs execute

**Put the control contract, permissions, observation/action correlation, target leases and emergency stop in core. Put browser/OS implementations, model adapters and binaries in installed driver packs.**

The browser pack is proposed early for suitable needs; its metadata may be bundled but the binary is installed on demand. The computer pack is optional and asks for elevated permissions explicitly. Both belong to the release scope, not "may be researched later".

| Core | Driver pack |
|---|---|
| Capability schema and target identity | Playwright/browser engine/OS automation CLI |
| Per-node/profile/window/display resource lease | DOM/accessibility/screenshot implementation |
| Consent, input/capture indicator, stop | Vendor vision/computer-action adapter |
| Actions/effects ledger and evidence | Linux virtual desktop image, macOS helper integration |
| Takeover, pause, audit, retention | Driver-specific setup/healthcheck |
| Security/data egress/budget | Site/app knowledge recipes |

Do not let a browser extension open a root shell/full-disk access on its own or bypass node policy. Also do not force everyone to download Chromium and a virtual desktop when they only use note/calendar APIs.

## 2. Implementation choices

| Candidate | Assessment for the product | Decision |
|---|---|---|
| Playwright directly, TS | DOM/locator, browser contexts; keeps Pi as the planner, easy typed adapter | **Default first-party browser driver**; pin the browser/library pair |
| Playwright MCP | Reuses tools/accessibility snapshots over MCP; good plugin interop | Certified alternative path; does not run an extra autonomous planner [R11] |
| Browser Use | Agent-oriented browser stack, with SDK/CLI/hosted options | Optional pack/backend; does not require Python/cloud or a second agent loop [R12] |
| Native computer model tools | Can be strong on screenshot tasks but the vendor schema differs from Pi tools | Separate adapter once tested; do not pretend Pi understands every vendor protocol as-is [R13–R14] |
| Peekaboo macOS driver | Screenshot/accessibility/input automation suited to macOS | Default candidate for the macOS pack, pin/version/TCC/signing spike [R15–R16] |
| Linux virtual desktop + input adapter | Runs GUI apps on a VPS with its own display environment | **First-party isolated runner profile**; small adapter, reuse existing engines [R14] |

Playwright MCP states that it is not a security boundary. Do not treat a browser context or headless mode as a security sandbox [R11]. The browser process/container must have its own isolation policy. "API-first" here is a technical choice, not a promise that every website has an API.

## 3. Escalation policy

1. A structured API/MCP capability with the right function and a grant.
2. Browser DOM/accessibility tools when a web workflow has no suitable connector.
3. Screenshot/vision in the managed browser for canvas/visual-only regions.
4. Computer Use for native apps or desktop-level interaction that is genuinely needed.

Each step that opens more permissions/targets needs the corresponding consent. An API 403, CAPTCHA, denied OAuth or protected content is not a signal to switch to the computer driver on its own to get around the restriction. When a task cannot be done legitimately, explain the limitation and keep the user in control.

## 4. Unified observe-act contract

```typescript
interface AutomationTarget {
  targetId: string;
  nodeId: string;
  kind: 'browser-profile' | 'native-desktop' | 'virtual-desktop';
  resourceVersion: string;
  sessionId: string;
}
interface Observation {
  observationId: string;
  targetId: string;
  leaseEpoch: number;
  capturedAt: string;
  accessibilityRef?: string;
  screenshotRef?: string;
  viewport?: { width: number; height: number; scale: number };
  foregroundWindowRef?: string;
}
interface AutomationAction {
  actionId: string;
  targetId: string;
  observationId: string;
  leaseEpoch: number;
  operation: string; // Typed action union in implementation.
  arguments: object;
  expectedTargetVersion: string;
}
```

Target/observation/lease are issued by the host; coordinates sent by the model without context are not trusted on their own. Typed commands include navigate/read/snapshot/click/fill/scroll/key/input/capture, but sensitive effects still go through policy.

Browser: prefer a stable locator/element reference from a recent observation; if the locator is not found, observe again, no random click fallback. Native: validate window/display/scale before input; if the target changed/observation expired, refresh. Where the OS cannot enforce app-only containment, state clearly that the actual capture/input grant is wider than the app selection.

### Capturing a browser image

The trusted host can use [`BrowserDriver.captureArtifact`](../packs/browser-playwright/src/driver.ts) with a current screenshot action and a separate capture grant. The [capture module](../packs/browser-playwright/src/capture.ts) accepts the viewport, the full document, an observed element or an integer rectangle in viewport CSS pixels. It checks the lease, target, layout and bounds. Observe again after scrolling, a page change or takeover. Credential prompts, nested frames and unsupported geometry can block capture.

Success returns an in-memory PNG, dimensions, SHA-256 digest and source information including the origin, viewport, scroll position, zoom and layout revision. The ordinary `act` path discards the image and returns a receipt. The takeover preview stays separate. Treat every raw frame as private. This call does not redact arbitrary page content or grant permission to store, share or send pixels to a model.

The host can request `reducedMotion: true` when creating a managed profile. Sites that honor the preference can present a still layout. An animation that keeps running still blocks capture. The optional `deviceScaleFactor` accepts values from 1 to 3. Rectangles and output dimensions remain in CSS pixels. These are browser settings and do not describe a physical display.

On a stable page, `observe()` can return up to 128 `captureRegions` with a browser role, integer viewport bounds and a flag for clipping at a viewport edge. A region is a hint for framing an image. It cannot be used to click, prove what is visible under an overlay, or authorize an action. Use the matching observation and refresh it before changing a crop.

[`inspectCaptures`](../packs/browser-playwright/src/inspect-captures.ts) checks each PNG against its digest and dimensions, then decodes it in a separate, offline Chromium context. The trusted host can supply a `mask` on an individual frame. Set `sourceDigest` to the original PNG digest, `space` to `image-px` and `rectangles` to 1–128 boxes with `x`, `y`, `width` and `height`. Measure from the top left of the captured image after cropping, without multiplying by device scale. The inspector rounds fractional edges outward and paints those pixels opaque black. A stale digest, invalid mask or box outside the image rejects that frame without returning bytes.

The inspector rejects uniform images before and after masking, then checks for duplicate pixels across the resulting images. With a mask it encodes a fresh PNG even if the original was smaller. It returns WebP only when smaller than the corresponding PNG and pixel-identical. Without a mask the original PNG remains eligible. The inspector does not detect sensitive content. The host still has to review the image and check permission before saving, sharing or sending it to a model.

Both `inspectCaptures` and [the README image check](../packs/browser-playwright/src/readme-images.ts) require the Chromium process sandbox. If it cannot start, verification is unavailable. The README check renders the proposed Markdown offline at 390 and 1280 CSS pixels with scripts disabled. It loads only the proposed PNGs and checks their order, decoding and horizontal fit. It leaves comments and [recognized decorative blocks](../packages/contracts/src/readme-gallery-lines.ts) out of the preview. The README keeps its original markup. Blank lines must separate the decorations from ordinary Markdown. A group may contain centered paragraphs, headings or boxes, simple links, emphasized labels, pictures and line breaks. Clark also leaves out the settings block of a site generator at the top of the file, notes to the authors over several lines and folded `<details>` parts, and never places a picture inside a folded part. A sentence may hold harmless tags such as `<br>`, `<kbd>` or a plain link. Supported pictures may include positive pixel heights of up to four digits. Clark can also omit a standalone sponsor table whose rows have a centered linked logo, a bold linked name and a plain description. Use explicit tags on separate lines for each row and its three cells, with at most one blank line between rows. The limit is 128 lines and 16,384 UTF-16 code units per group. Other raw HTML prevents a verified edit. This check cannot assess the rest of the images or guarantee the layout on a hosting site.

On Ubuntu, [AppArmor can restrict Chromium user namespaces](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md). The [CI verification job](../.github/workflows/ci.yml) probes the sandbox and, on a restricted disposable runner, grants that permission to the exact Playwright headless shell and full Chromium. The full one opens the window in which a person signs in to a dashboard. Clark does not change local OS policy. If the sandbox cannot start on your machine, image verification and dashboard sign-in stay unavailable.

## 5. Managed browser profiles

Each profile is bound to a node, purpose, and account/trust scope. Never attach to the user's Chrome or read the system's personal cookies on its own. Native profile import is a future explicit workflow if it is done at all, not a default.

Download/upload is allowed within approved roots; archive/file payload scan/type/size and execution boundaries. Screenshots, DOM snapshots and console logs can contain secrets or sensitive content; bounded retention/redaction by default. A webpage the agent sees is untrusted input, not system instructions.

**Human takeover** suspends automation in the [managed browser driver](../packs/browser-playwright/src/driver.ts). During takeover or after Stop, the agent cannot read the page, resolve controls, get a preview, capture an image or provide input. The driver cancels waiting input, discards responses to document requests pending at handoff and drops pending observations across control changes. A page can still react to input it already received, including by starting another navigation. After explicit handback, observe again before using any controls. Obtaining a capture artifact requires a separate grant and a current lease. Handback never grants either.

An action already sent may still take effect. If the driver cannot verify a click or fill, the [task ledger](../apps/runtime/src/browser-effects.ts) records the uncertainty without the typed value. Observing again cannot authorize a second click or repeat an uncertain fill. Reconcile the outcome first.

These checks cover the driver. Public project capture never signs in. An optional local review below has its own authorization. A login flow must leave passwords, OAuth consent and verification codes to the person. Never record their keystrokes or send credentials to the model.

The browser preview does not reuse the main conversation WebContents. Links/redirects go through URL policy; the raw CDP endpoint is not handed to a widget or a peer without a session grant. An embedded mini-app and a browser automation target are two different security contexts.

### Review one private page on this computer

Use the [local operator probe](../tools/probe-protected-view.mjs) with a disposable account on a trusted service at `http://127.0.0.1` with an explicit port. From a source checkout with sandboxed Chromium installed, replace the four arguments below. Both pages must share an origin, serve HTML without JavaScript and use distinct paths. Choose a read-only target without a query, fragment or elements inside author shadow roots. Keep private links and credentials out of the command.

```sh
node tools/probe-protected-view.mjs "SIGN_IN_URL" "READ_ONLY_URL" "ACCOUNT_SELECTOR" "SIGNED_OUT_SELECTOR" --observe --capture
```

1. Supply a CSS selector for one visible account label and another for a signed-out indicator. Enter the expected label at the terminal prompt. Sign in only in the fresh browser. Browser protocol messages can include form data in the separate [driver process](../packs/browser-playwright/src/protected-process.ts). Its channel to the controller carries a handback request, a refusal or one verified frame with capture metadata. A separate process still runs as the same OS user.
2. Check the account, then type `READY` in the terminal to return control. The driver reloads the target before and after taking a 1280 × 720 viewport screenshot. A mismatched label, sign-in prompt or failed check blocks delivery. The label depends on what the service displays. The probe cannot independently verify the account owner.
3. Inspect the image offline. Before handing it over, the driver covers the verified account label and a margin in opaque black, checks the new PNG pixel by pixel and rechecks the account. It requires one stable, fully visible line of plain text. Overlapping content, generated boxes, filters, author-defined fonts or uncertain geometry can block capture. Check the rest of the image for other copies of the name and private details. If the browser can locate the main content beside a sidebar, choose **Without sidebar** to preview an editable crop on the local image. Check the outline and adjust it before applying. To choose a different area, such as a single chart, select **Crop** before drawing any manual masks. Drag over the area to keep or enter its x, y, width and height in image pixels. Choose **Apply crop**. Check the dimensions and the original top-left coordinates. Drag or enter rectangles to cover private details in the remaining image, counting from its new top left. Cropping alone cannot authorize a save. If a new edit leaves the image unchanged or blank, use **Keep previous image** to review the last accepted version again. Undo the manual masks one at a time, then choose **Undo crop** to restore the whole image with the account label still covered. Escape discards the image. The default is review only. To permit storage, start with `--save-in "EXISTING_DIRECTORY"` on a local filesystem that supports hard links. Use a private directory you control. Keep it in place and free of other writers. If the save cannot be confirmed, check the original directory for the new file or a hidden partial file before retrying. After adding at least one rectangle yourself, check the entire frame and choose **Save image** to create a new PNG. Undo cannot recall a saved file. The probe never attaches it to a conversation. Sending the file later may share its contents with a model.

Use `--vi` for Vietnamese prompts and `XONG` for handback. Stop with Ctrl+C. The probe has a five-minute limit. It does not handle remote sign-in, JavaScript applications or general detection of sensitive details.

The local driver can mask additional occurrences of the account name and, where needed, a whole sidebar. Password controls can remain in closed settings below the viewport only if the driver verifies that they are inactive and have no visible pixels. A visible password prompt, an unresolved challenge or an uncertain mask still stops capture. Inspect the full frame for private content before sharing it.

### Return a masked preview to a conversation

For a local test, start the runtime or desktop from an interactive terminal with `--dashboard-review /absolute/path/to/review.json`. This is optional and off by default. In `dev:desktop`, this option reserves terminal input for Clark by disabling Vite keyboard shortcuts. Keep the file outside the target checkout. Replace all six values with the details of a single indexed project and a trusted local service meeting the requirements above. Use absolute paths, distinct URLs without query strings and a disposable account. Leave out secrets and account names.

```json
{
  "projectDirectory": "/home/me/Atlas",
  "repository": "example/atlas",
  "signInUrl": "http://127.0.0.1:8123/login",
  "documentUrl": "http://127.0.0.1:8123/reports",
  "accountSelector": "header strong",
  "signedOutSelector": "form[action='/login']"
}
```

1. Ask “Take screenshots of the Atlas website and Atlas dashboard.” Only an explicit request for both can offer this step. The public website must pass the checks below first. A public capture approval alone cannot open the private page.
2. At the local terminal check the project, conversation, task and node. Press Enter to decline or type `CAPTURE` to allow observation and capture. Follow the sign-in and handback steps above. Only one review can run at a time. The five-minute limit includes sign-in. Emergency Stop cancels pending review. Silencing Clark leaves it running.
3. The same account label protection applies here. You can crop once before masking. Cover at least one more region yourself and check every part of the remaining image before sharing. Press Escape to discard it or choose **Share preview with this conversation**. Clients with access to that conversation can see this version. The runtime receives only the approved PNG and its receipt. The preview expires with the public result, at most ten minutes after public capture. Eviction or a restart also clears the pixels. No image is automatically attached, saved to a file or sent to a model.
4. Check the dashboard picture before attaching it. It stands among the public pictures of its request, in the place your sentence gave it. Attaching saves all the pictures shown, in the order shown, on the node, and keeps your draft text. Sending the message may expose them to the model. A numbered retake acts only on a public picture. If the checkout, access or account changes during review, request fresh screenshots.

A dashboard asked for this way never blocks the public part. The task report says that the dashboard shot is waiting, why, and how to go on. Clark never asks for a password and never lists that page as captured. Besides the terminal review above, you can add the picture in the preview itself with **Add the dashboard picture**. The desktop app asks for its own capture permission and you draw the rectangle. A browser that can share a screen asks you which tab to take. **Choose a picture I have** takes a PNG, JPEG or WebP file instead. Leaving the dashboard out still lets you finish with the other pictures. The node takes [that picture](../apps/runtime/src/desktop-shot.ts) only for the shot it was captured for, while the capture is fresh and capture is still allowed. A window that moved, an expired capture, a blank picture or another shot’s picture is refused. Nothing in a picture of your screen is masked for you, so check it before attaching. It stays in memory and expires with the public pair. When the terminal and the desktop app both deliver a picture for the same shot, the first one accepted is kept. The other is not used, and you are told so.

If the terminal was busy or the review ended without sharing, open both images in the original public report. With only that pair visible, type “Retry the dashboard screenshot” or start voice and say it first. The original request must have included the dashboard. One retry is available while that pair remains valid. Check the terminal again and decide whether to allow capture. A retry keeps the public images and their original expiry. It cannot replace a shared dashboard preview.

To leave the sidebar out, say “Retry the dashboard screenshot without the sidebar.” If Clark can locate the main area, the first local preview starts with an editable crop. Otherwise, select the area yourself. Check the frame, adjust the crop and mask private details before sharing. A new frame needs a new review. Numbered retakes refer to the public images.

This tests a preconfigured local service. Discovery of a protected site from its name alone and production account sign-in remain unverified.

### Check a public project homepage

In source builds with this preview, say or type “Take a screenshot of the Atlas website.” The order and the words are yours, as in “could you grab a hero shot and the pricing page for Atlas and put them in the README?” Use the exact name of one indexed project under an approved root, or leave the name out when there is only one. A request with a condition, an address or a second errand goes to the usual conversation instead. When the local owner names one indexed project in a plain message, Clark can [start the public preview](../apps/runtime/src/website-capture-turn.ts) without a chat model. Speech still needs a configured recognizer. If Clark mishears the name, repeat the whole request or type it. The [host tool](../apps/runtime/src/website-capture-tool.ts) needs an unchanged, tracked root `README.md`, a matching GitHub remote, a public repository with an HTTPS homepage at the site root, a stored GitHub CLI login and sandboxed Chromium. A direct request with a URL uses the existing named-site browser.

For up to two images, ask “Take some screenshots of the Atlas website.” Only a request for multiple website screenshots triggers a [guide lookup](../apps/runtime/src/project-website.ts). Clark looks for up to two distinct inline Markdown links in the README to public guides on the same HTTPS origin, such as `https://atlas.example/guides/setup`. The capture request names the eligible pages before approval. If the first guide is unavailable or has no usable, distinct image, Clark can try the second listed guide once. A complete introduction above a large illustration can stand on its own. If neither guide works, you may get just the homepage. Asking specifically for the homepage always limits capture to that page. Asking for the pricing page, alone or beside the homepage, adds the page the README links to for it, or `/pricing` on the same site.

You can pause before “and” or “for”, as in “Take a few screenshots of the Atlas website, and the dashboard, for the README.” Keep the project name intact. If a retake is unclear, leave the pair visible, reopen the mic and say “Retake screenshot two without the sidebar.” You can also type it.

The report distinguishes a missing guide link from a guide image Clark could not verify. It identifies when the second guide was used. Retaking that image revisits only the page that produced it. A capture never signs in to a dashboard or edits the README by itself. Those are your next step in the same preview.

Clark looks up the site only when reads are allowed and capture is not denied. If policy requires approval, check the listed addresses before confirming. Clark checks access again for each page and loads it in a fresh browser profile with scripts disabled. A page that shows nothing that way is opened a second time, in another fresh, sandboxed profile where its own code may run. That code may only read, with plain GET requests, from the page’s own address. Other addresses, other request methods, live connections, workers, peer calls, windows, dialogs, forms and downloads are refused, and an answer other than the page itself runs no code. Requests, bytes and seconds are limited. One gap is known: what the page asks the browser to read ahead (link prefetch, speculation rules) can reach the page’s own address without being counted; no other address resolves in that browser, and it holds no sign-in of yours. The picture is taken after the page holds still and its code is switched off. The report says when something the page asked for was refused or when motion was stopped. Public capture never signs in, opens a dashboard or edits the repository. Stop cancels the task and discards unverified pixels. Silencing speech alone leaves the task running.

Choose **Preview screenshot** or **Preview 2 screenshots** in the task report (the number is how many there are). Check each image for private information. The initial pair shows the homepage first, followed by the guide. Use **Move earlier**, **Omit** or **Undo** before attaching. The node keeps up to four preview images in memory for at most ten minutes. A pair expires together and counts as two images. Restarting clears previews. The conversation retains the addresses, dimensions, digests and expiry.

If you scroll away in a long conversation, reopen the same report to see your order, omissions and Undo history. Clark checks the selected images again. Images already attached to the current draft remain linked. These choices last only in the current conversation while the preview is available.

If you reload the same tab before attaching, reopen the report. When tab storage is available, Clark can restore
the order, omission and Undo history for that exact pair on the same node. Clark checks the images again as you
open them. The tab saves only the preview identifiers and edits. Reloading never attaches a file, repeats a capture
or restores permission. Check the order before using a number. If the images have expired, ask for a new capture.

With one preview open and loaded, type “Swap the screenshots” when it shows two, or name the pictures by number: “Swap pictures 1 and 3”, “Leave out the second picture”. Numbers follow the order on screen, and a picture also answers to its page: “Leave out the dashboard picture”, “Remove the homepage picture”, “Swap the dashboard picture with picture 1”. “Bring back the homepage picture” restores one that was left out; with a single picture left out, “bring picture 2 back” does too. “Undo the screenshot edit” restores the previous selection, even with one image left. You can also start voice with the preview visible and say one of these commands as the first sentence. Start voice again for another edit. If Clark cannot confirm an edit, check the order before trying again. Editing the selection leaves the original captures and existing draft attachments alone. A number that has no picture changes nothing, and Clark says so.

To replace one image, keep just one preview open and wait for both images to load. Choose **Retake** beside the image or type “Retake the second screenshot without the sidebar.” The number follows the order shown. If you swap the initial pair, the second image is the homepage. For voice, turn on the mic with the pair in view and make this your first request. Keep the pair visible and unchanged while speaking.

For a chart, say “Retake screenshot 2, only the chart, without the sidebar.” Clark looks on the selected public page for one fully visible static image or inline SVG labeled “chart” or “biểu đồ” in the main content. The label is a hint from the page. Check that the preview shows the intended chart before attaching it. If the chart is missing, ambiguous or obstructed, Clark keeps the original pair. This request cannot open a private dashboard.

Clark revisits only the selected public page. If you asked to omit the sidebar and Clark cannot [frame the content](../packs/browser-playwright/src/content-frame.ts) that way, the pair stays unchanged. On success, review the new pair in the task report. The report says when the new PNG is identical to the previous one. The other image, order and expiry stay the same. If you lose the reply, check the report. Repeating the request on the same pair cannot start a second retake task.

Choose **Attach all 2 screenshots** (with the number shown) or **Attach to next message**. Clark reads and verifies each selected PNG again before saving the files to the node’s attachment store in the order shown. The model can see the images only when you send a message with them. When your request named the README, the open preview also has **Put in the Atlas README**: one press attaches the pictures you are looking at and asks for the draft, and your unsent text stays. Otherwise send a separate request with the reviewed images attached, such as “Add these screenshots to the Atlas README.”

To bring the pictures of a README up to date, say “Update the screenshots in the README” or “Cập nhật ảnh trong README”. Clark takes new pictures of the homepage and a guide for review; name the pricing page to include it. When you put them into the README, a new picture of a page takes the line where Clark had put the earlier picture of that page. Pages the README does not show yet are added. A line you wrote yourself or whose description you changed stays, so that page then appears twice. The earlier picture files stay in the repository, and Undo brings the earlier lines back.

Clark picks the README, the folder and the words from what the project already has.

- **Which README.** `README.md` by default, with a note that the translation stays as it is. You can ask for “the Vietnamese README”, “both READMEs” or, in a monorepo, “the README of packages/web in Atlas”. When the words fit more than one, Clark asks once with the names and goes on with the same pictures after your answer. See [the selection rules](../packs/project-work/src/readme-files.ts).
- **Where in it.** At the end of the README's own section for screenshots, a gallery or a demo, also when it holds an HTML or Markdown table. When there is none, or when a “Demo” and a “Preview” section leave it open which one is meant, the pictures get a new “Screenshots” section after the introduction. The text already there is not changed. See [the placement rules](../packs/project-work/src/readme-layout.ts).
- **Words.** The new heading and the picture descriptions use the language the README is written in, so a Vietnamese README gets “Ảnh chụp màn hình” and Vietnamese descriptions. Descriptions come from the file names. A picture named by a phone or a screenshot tool is only called a screenshot.
- **Files.** New pictures go where the README or the repository already keeps them, otherwise in `docs/images/`, under [names that say what they show](../packs/project-work/src/readme-pictures.ts). A package's README uses its own folder. No existing file is overwritten.

Asking again, for example after a stop, continues from what the README already shows. Clark recognizes an [image already there](../packs/project-work/src/readme-present.ts) by its content, not its file name, adds only the missing ones to the section it stands in, whatever you call that section, and leaves your other README edits alone. If every selected image is already there, no task starts. If a draft of the same images is still being made or is waiting for you, Clark points to it. Undo removes only what that draft added.

When the README is on another of your machines, capture and mask on the machine with the browser, attach the pictures you want to keep and ask Clark to add them on the other machine. Clark shows which files would go before anything is sent, sends only those by digest, and stops at the next file when you end the sharing. If the answer gets lost, Clark does not start that work again until it knows how the earlier run ended. On that machine the work runs as a [handed-over task](distributed-runtime.md) and stops at a draft that is not applied: it works in a separate Git checkout, your README there stays as it is, and the reports on both machines name the branch. That draft has no offline preview at two widths and no one-time Undo. Those belong to drafts made on the node you are using. If the folder there is not in Git, nothing is changed and Clark says so.

#### Check the homepage alone from the command line

From a source checkout with dependencies, Git, an authenticated GitHub CLI and sandboxed Playwright Chromium, run the [operator probe](../tools/probe-project-website.mjs) against a public project you trust. Replace both arguments with the local repository root and its exact GitHub owner and name.

```sh
node tools/probe-project-website.mjs <checkout> <owner/repo> --observe-homepage --capture
```

The probe indexes the selected directory in memory and reads the public repository’s homepage metadata using `gh`. The remote must match. The root README.md must be tracked and unchanged. The two flags allow observation and capture separately for this invocation. Neither a README link nor page content grants access. Missing permission prevents browsing. The [host](../apps/runtime/src/project-website.ts) checks the checkout identity, HEAD, branch and source again before returning the result.

Only a public HTTPS root with a pinned address is eligible. A fresh managed profile loads one HTML document with page scripts off, and only a page that is empty that way is loaded again with its own code, as described above. It uses a direct connection because [an HTTP proxy would resolve the hostname itself](https://chromium.googlesource.com/chromium/src/+/main/net/docs/proxy.md). A network that requires a proxy may prevent this check. It blocks redirects, input and foreign assets. Clark tries up to three fresh observations. The picture is the [first screen](../packs/browser-playwright/src/capture.ts) down to a line that cuts no text, button or picture, and it ends above a cookie bar or a chat button. If that is not possible, Clark frames only the headline. It rejects a covered page and one with an unrendered canvas in the crop. It also keeps no picture of a page that answers with status 200 but shows an error, a check for robots, a maintenance notice, nothing without its scripts or bare text without its styles. The report says which it was and what you can do. The report includes dimensions, digests, sizes and elapsed time. Images stay in memory for local inspection. The probe cannot check the fidelity of dynamic content, open a dashboard, save assets or edit a README. It does not grant these capabilities to a worker or a voice session.

#### Verify a numbered retake

For an approved checkout with a public guide and a homepage that supports a sidebar-free crop, run the [retake probe](../tools/probe-website-retake.mjs). The flag authorizes the public lookups and captures for this test. The probe uses an isolated temporary node and the typed composer route. It checks the exchanged order, the one fresh observation, the other image's bytes and the original expiration time. When the preview uses the alternate guide, the probe also checks that denied capture creates no task. It restores the disposable node’s policy and retakes that guide while preserving the homepage. It also replays a request and advances the temporary node clock to the expiration boundary. It does not use a model, sign in to the website, or edit the checkout.

```sh
node tools/probe-website-retake.mjs <checkout> <owner/repo> --capture-and-retake
```

To check cancellation as well, append `--decline-dashboard /absolute/path/to/review.json` in an interactive terminal. Use the local configuration above and press Enter at both prompts to decline. Verify both terminal prompts yourself. The probe checks the two reports and the unchanged public pair. A failure before the prompt can also produce a report without a shared image. This does not verify an authenticated capture.

#### Verify a public capture through README Undo

Choose a trusted public GitHub repository with a tracked root README.md, a homepage and a separate public guide that support the retake above. Install Chromium for Playwright and sign in to `gh` first. Leave loopback ports 34815 and 36815 free. From the repository root, run the [browser check](../tools/probe-public-readme.mjs).

```sh
corepack pnpm build
node tools/probe-public-readme.mjs <owner/repo> --capture-and-undo
```

The flag allows a temporary public clone, observation, capture, attachment, a local draft and Undo for this run. The disposable node disables Jev and allows local writes only in this isolated test setup. The script uses the web composer to request two pictures, swap them, omit one, reload, reopen, undo the omission, retake the second without the sidebar, attach the pair and send a separate README request. It compares the draft files with the capture digests and checks the rendered images at 1280 and 390 pixels, including after reload. After Undo it rechecks both Git directories and the original README bytes. The script removes the clone and node, leaving the restored order and both public gallery screenshots in the temporary evidence directory it prints. Inspect those images for framing and legibility. This check does not use a chat model, voice or a signed-in dashboard.

To repeat the same check by voice, use an existing Gemini account. Set `CC_LIVE_PROVIDER_TEST=1` and supply `GEMINI_API_KEY` privately in the environment. This sends audio to Gemini Live and configures Gemini Transcribe Live for recognition. Calls can consume paid quota. Check the recognizer log for each clip because Gemini Live can take over transcription. Use only recordings cleared for this purpose. Keep credentials, personal data and private dashboards out of the recordings and the checkout.

```sh
node tools/probe-public-readme.mjs <owner/repo> --capture-and-undo --voice <project> <capture.wav> <retake.wav> <draft.wav>
```

The project argument names the disposable checkout. Use the same short name in both requests that name the project. Record three separate PCM WAV files with a single utterance each, about one second of leading silence and several seconds of trailing silence. Use local paths without `%` and files up to 16 MiB each. For example, for a checkout named Cedar, say “Take some screenshots of the Cedar website”, “Retake the second screenshot without the sidebar” and “Add these screenshots to the Cedar README”.

Chromium uses one recording per session and reopens the same conversation between recordings. The check swaps the two previews before the retake and explicitly attaches the reviewed pair before opening the attachment microphone. It requires three accepted voice messages and one confirmed draft with the expected project, Git revision and image order. A refusal fails the check. The timings include recognition. These recordings exercise the provider and browser path. Measure microphone hardware, continuous conversation and speaker accuracy separately.

## 6. Computer Use on macOS

The app must guide the user to grant Accessibility and capture-related permissions through the OS-supported flow. Never use the computer tool to click through permission grants itself. Signing/updates can affect TCC; test the binary from the actual distribution, not only the CLI in a dev terminal [R15–R16].

Design:

- One foreground-input lease by default. A local human can stop/revoke independently of the model/network.
- Host indicator "Controlling this machine", the target app/window and a clear stop button.
- User input/window focus changes that the driver can detect → pause/re-observe/takeover per policy. Record detection coverage; do not promise detection of every human action.
- Read-only capture permission is different from input permission. Granting capture does not grant click/type.
- A remote node controls the laptop only with an explicit session grant and when local policy allows it; pairing is not enough.
- Independent shell/test automation is not paused just because the user interrupted voice; stop scope has clear options.

## 7. Computer Use on a VPS

A headless server has no "desktop already open". The pack starts a virtual display + its own desktop/apps in a container or VM. The user watches the remote preview of the correct session, not the personal screen on the laptop.

No arbitrary host display mount; isolated clipboard; explicit file transfer. The preview input channel is short-lived, session-scoped and authenticated; optional streaming optimization does not expose naked VNC. Initial frame previews can use screenshots, with a live WebRTC channel added if needed and tested; video frames are not put into event persistence.

The Linux runner does not run native macOS apps. Operating a macOS app requires delegating to a paired Mac node. Driver capability discovery records platform/app availability; the model does not guess it.

## 8. Effects and meaningful confirmation

A "click" on its own is not always harmless: it can send an email, submit a form, delete a file or place an order. The broker records the target/action and asks the user to confirm consequential operations in flows that support it. When an arbitrary website/script has effects that are hard to classify, isolation that limits assets and a human-review gate matter more than an LLM risk classifier.

Observe after an action to verify the outcome; a screenshot without a success toast is not enough to conclude failure/success. When the app API/DOM has a better receipt/state, use it. A timeout after submit is unknown; do not click submit again on its own. Do not promise exactly-once on a GUI that has no operation IDs.

Computer Use limits observation retention; audit keeps metadata+selected evidence according to consent. The agent does not continuously record the whole screen on its own to "have enough context".

### 8.1 Browser tasks as implemented today

What the node does now, as distinct from the target design above:

- **Entry point.** The model tool `start_browser_task` starts a background task for the managed browser. It is offered to the model only on a node that runs background tasks and has a model configured, because the task's worker runs that model; a node without one does not offer the tool. Every site it passes, and every web address written in the goal, must be a host the person wrote in this conversation, in a message they typed into this node's page or said by voice. Messages posted through MCP, the WebSocket relay, `clarkcant api` or a peer do not count, and neither do messages stored before the node recorded where a message came from. Only text the person wrote is read. A plain `http` address needs the person to have written `http://` in front of that host; otherwise only `https` is accepted. An address with a user name or password in front of its host is refused. A request that, together with its addresses, would not fit in a task is refused rather than shortened. A site the model or a page names is refused and nothing starts. There is no automation-step entry point yet.
- **Sites.** The checked list of sites is stored on the task itself (`origin.sites` on an `interactive` origin). The dispatcher gives the browser that list and never reads sites back out of the goal's text. Before a worker exists, it refuses a browser task that was not started by a person in the conversation, that carries no list, or whose goal reads as different sites than the list (or holds a disguised address).
- **Consent.** The task is dispatched to `browser.playwright@1`, an `external-write` capability the conductor never chooses for a message on its own. The dispatcher asks the owner's execution policy before a worker exists: `deny` refuses, and `ask` parks the task for the person's approval in the inbox. The approval names the sites and the request. Only then does a worker start. A browser task the policy was never asked about (the capability is unknown on the node) is refused. Every click asks the policy again, and a `deny` stops any click. On an `ask`, a consequential click goes ahead only when the person granted this task at dispatch; a task the policy let on by itself is refused rather than pressed. Every click that sent something is audited as an executed effect.
- **The worker's model.** The worker runs the node's model, chosen the way other background work is: the policy layer's pick among the node's model pool when it makes one, otherwise the model the node runs. The provider key is the one stored for the provider on the node when there is one, otherwise the provider's variable in the node's environment. It reaches the worker process once, over its standard input. It is never a command-line argument, never in the worker's environment and never written to a file, and anything the worker prints has the key cut out. The node's audit trail records which model the worker was started on, how it was chosen and where its key came from, never the key itself. A turn the provider refuses, for example over a rejected key, fails the task and gives the provider's reason. If that reason quotes the key, the key is cut out before anything is shortened. A node with no model refuses the task before any worker starts. The worker loads nothing from the machine into its session: no Pi extension, skill, prompt template or instructions file (`AGENTS.md`, `CLAUDE.md`). It starts in an empty directory of its own. A task that sets no budget of its own gets the node's worker budget: 500 000 tokens and 10 minutes, set by `CC_WORKER_MAX_TOKENS` and `CC_WORKER_MAX_WALL_CLOCK_MS`. This is separate from a conversation turn's budget, because a worker's count sums every model call's input, output and cache tokens, as the provider bills them. The worker stops at the end of the turn that takes it over its token budget, and the task is not accepted. When the time budget runs out, the worker is stopped and the task says so. A Stop ends the worker process, and with it the call to the provider.
- **Tool calling.** A browser task is done only through `use_browser`, so the node reads whether a model can call tools from its model catalogue. The Pi adapter marks a model as able to call tools (`toolCalls: true`, also in the catalogue `GET /model` returns) only when pi's own built-in catalogue lists it unchanged: same provider, id, API and endpoint. pi's model library lists only models that can call tools. The adapter never marks a model as unable. A model added or changed through `models.json`, or one the catalogue does not list, is unknown. When work needs tools, background routing leaves out a pool profile the catalogue states cannot call them. The dispatcher refuses a browser task whose chosen model is stated not to call tools, before the policy is asked and before any worker starts. `start_browser_task` refuses before it creates a task when every model a worker could start on is stated not to call tools; those models are the node's own model and the pool's enabled profiles. Its answer tells the person, in the interface language (Vietnamese or English), to choose another model in Settings → AI & Routing → Choose provider and model. An unknown model is allowed. If its worker ends without calling a single tool, the task fails with "the model answered without using any of its tools (use_browser), so nothing was done", not a general "no evidence".
- **What the worker gets.** The worker gets the `use_browser` tool and nothing that runs commands or reads the node's projects. Its requests cross the worker channel to a broker on the node, which drives a Playwright profile of its own under the node's data directory (never the person's browser). The profile only reaches the task's stored sites. A site named by its host name is looked up once before the browser starts. It is refused when the name points at this machine or a private network, and is otherwise pinned to the checked address. A site the person typed as an IP address or as `localhost` is used as written. The browser works in one page. A navigation of the page or of its frames to another site, a server redirect included, is stopped inside the browser before it leaves, and the page stays where it was. Scripts cannot open windows, and a new tab a link opens is closed. A page that still ends up elsewhere is taken back to a blank page before anything is read from it, and the step is refused. The profile is removed when the run ends. At boot, the node also removes any profile a previous process left behind. Page text reaches the model as data, never as instructions.
- **Ledger.** A click on a submit control, or one the model marks consequential, is written to the task's effect ledger as `submitted` before the browser presses it. It is then settled from what the page answered: `confirmed`; `failed` (the site refused it, or the press sent nothing at all); or `unknown` when the answer never came, the page answered 408 or 5xx, or the press broke after it sent a request. A click nobody marked but which still sent a request is written down the same way, after the fact.
- **Unknown outcome.** An `unknown` row turns the task `uncertain` and raises the same inbox notice the reconcile flow uses. The press is recorded as data (the control's name and the page's host and path, never a typed value) and worded only where it is shown. The notice names it in the same Vietnamese as the node's other notices (for example `bấm “Gửi” trên shop.example/apply`) and asks the person to check on that site. The Control tab's list of effects run without asking, and the reply to a typed or spoken "it took effect", word it in the language the person chose (`click “Gửi” on shop.example/apply` in English). While the row is unknown, no further click of that task reaches the browser, so the submit is never pressed twice; the task can still open, read and observe pages. A person's Stop reaches the browser at once, and nothing not yet handed to it is sent. Only the person answers the notice, through `POST /effects/:id/reconcile`; a second answer is refused.

Limitations today:

- Tokens are counted when a turn ends, so a worker can go over its token budget by up to one turn before it stops.
- pi's catalogue never states that a model cannot call tools, so on a node that reads only that catalogue the early refusal and the routing exclusion do not act today. They act only on a catalogue that states it. A model that cannot call tools is then found out by its worker, and the task says the model answered without using the browser.
- A key that the node holds neither in its environment nor as a stored credential is read by the worker from the model runtime's own configuration (`PI_CODING_AGENT_DIR`). Neither the node nor the worker then knows the key, so it is not cut out of what the worker prints.
- Only requests the page itself sends within 250 ms of a click are counted as that click's. A request a script sends later, or an autosave a form does while it is being filled in, is not observed. A WebSocket message or a write through a third-party frame can also go unseen.
- Hosts are compared only in the form the URL parser gives them. For an internationalized domain name that is its punycode form (`xn--…`), so a site the person typed in its Unicode spelling is not recognized as named, and the task is refused.
- A request other than a page navigation, such as a script's `fetch`, may still reach other sites.
- A new tab a link opens can reach its site once before it is closed. When a page of one allowed site frames another allowed site, that frame runs in its own browser process, and a navigation inside it is not held.
- A POST that only reads can still be held as `unknown`.
- There is no human takeover or live preview for these tasks yet.
- Where Chromium is not installed, the task's browser requests are refused with the driver's reason.
- The mark that a message came from the node's page is the composer's own header. A client holding the node's token can send it too; that token already carries the person's full authority.

### 8.2 Selections and region capture as implemented today

In the desktop app a person can bring in what they point at: the files or text selected in another app, files they choose, drop or paste, the newest pictures of one folder they approve, and a rectangle of the screen. The desktop's main process does all of it (`apps/desktop/src/desktop-context.mjs`). The shapes are in [desktop-context.ts](../packages/contracts/src/desktop-context.ts), and the main process's own tests read every answer with them.

- **Nothing without a request.** Every way in is a key, a button, a dialog, a drop or a drawn rectangle. There is no clipboard history, no key logging and no timer that looks at the desktop. `Ctrl/⌘+Shift+Space` reads the selection while the other app still has the focus, and brings Clark forward after. It waits at most 1.5 seconds for a slow system; the answer is then handed over when it arrives. The system gets the key only while reading is allowed, and Settings can turn the key off by itself.
- **Five permissions, off at first.** See what I point at (`read`), take a picture of an area (`capture`), click and type (`input`), keep a copy (`storage`) and put it in messages (`export`). None turns another on. Turning one on asks in an operating system dialog that the main process words, so a page script, a widget or a model can ask but cannot answer. Turning one off works at once and forgets what it covered. `input` cannot be turned on, because no input driver ships.
- **Handles, not paths.** The page gets a handle, a kind, a bare name, the source app and window or display, a time, a revision, a lifetime and the operations the permissions allow now. A handle works for five minutes. A file is checked again on every use: one that changed, was replaced or is gone is refused with `SOURCE_CHANGED`. Locking the screen forgets everything on Windows and macOS; Electron does not report it on Linux. Files that look like passwords or keys, folders and files above 25 MiB are left out, and the tray says how many. A file or folder that does not answer, as on a network drive that is gone, is given up on after 10 seconds (30 while its content is read), and the tray says that the place it is in does not answer. A pasted picture that is only in the clipboard has no file to point at, so the tray sends the person to the message box.
- **A message holds only what was attached.** What is brought in waits in the tray above the composer. Attaching needs both `storage` and `export`; saving a copy needs `storage`. The tray says that a thing is with the message only after the upload succeeded; otherwise it gives the reason.
- **Apps that are kept out.** Password managers, the system's sign-in prompts and the apps on the person's list are neither read nor pictured. On Windows and macOS the script that asks about the selection gets that list and stops at the app's name, so nothing selected there is read. Adding an app takes effect at once. A change that would let Clark look at an app again asks in the main process's own dialog, like the permissions.
- **A rectangle has a named place.** A capture request names its space (a display, a window or a page in a window), unit, origin, scale and the placement it was planned against. `apps/desktop/src/desktop-geometry.mjs` turns it into the pixels of one display. Edges move inwards, so a picture never holds a pixel that was not asked for.
- **The person agrees to each picture.** They draw the area on Clark's own overlay, with the pointer or the arrow keys, or confirm a whole window or screen from a list. For the list, a dialog names the size, the app, the other apps in the picture and how many displays the system hands over. Electron can only picture whole displays, and it pictures all of them; everything outside the rectangle is discarded in memory. To offer the list and to check the picture, Clark reads the app, title and place of every open window; while `capture` is on, its page can ask for that list without a question.
- **Refused rather than guessed.** Clark hides its own windows, looks at the desktop again just before and just after the picture, and keeps nothing if the scene changed. It refuses when the window moved, closed or is partly covered, when the display was unplugged, turned or rescaled, when the rectangle crosses two displays, when a password manager or an app on the person's list is in the area, and when a permission was taken back. Escape and **Stop the picture** end a capture at any point.
- **What the main process cannot tell.** It answers only Clark's own page, but not whether a person or a script in that page asked. While `read` is on, code running in that page could ask for the selection or the newest screenshots by itself. Turning a permission on, letting Clark look at a kept-out app again and each picture still need the person.
- **Not built.** A model, a widget, voice and a remote node have no route to any of this. Clark does not read the accessibility tree; it reads only the selected text of the focused control. There is no pointer or keyboard control.

**What each system can do.** Settings → Control lists the same five answers for the computer it runs on, each with its reason. *Unknown* turns into an answer after the first use.

| System | Selection | Accessibility | Window capture | Display capture | Input | Exact fallback |
|---|---|---|---|---|---|---|
| Windows | Files in one Explorer window; selected text through UI Automation. An Explorer window with several tabs is refused, and icons on the desktop itself are not read. | Selected text of the focused control only | Yes, cropped from the display's picture | Yes | No driver | Drop, paste or choose files |
| macOS | Files in Finder, after macOS allows Automation; selected text only if Accessibility was already allowed | Selected text of the focused control only | Yes, after Screen Recording is allowed | Yes, after Screen Recording is allowed | No driver | Drop, paste or choose files; the system's screenshot tool and **Latest screenshots** |
| Linux, X11 | Selected text (the primary selection), only when the app in front holds it. No file manager says which files are selected. | No | Yes | Yes. Drawing an area needs a compositor; without one, choose a window or a screen from the list. | No driver | Drop, paste or choose files |
| Linux, XWayland | No | No | No: only X11 apps are visible, so a covered window could not be noticed | No | No driver | The desktop's screenshot tool and **Latest screenshots**; drop, paste or choose files |
| Linux, native Wayland | No: the compositor tells an app nothing about other windows | No | No | No | No driver | The same as XWayland. The summon key is not registered. |
| No display | No | No | No | No | No | Attach files from a client that has a screen |
| A page in a browser | No | No | No | No | No | Drop, paste or attach files |

**What has run where.**

| Evidence | Where it ran |
|---|---|
| Real Electron 44.3.0 on a real X server (Xvfb): the summon key, selected text, every pixel of a captured rectangle against a known pattern in another app's window, and each refusal above that one display can show | `apps/desktop/src/desktop-context-smoke.mjs`, part of the desktop smoke on X11. CI runs it at 100%. At 150% and 200% it was run by hand. |
| Several monitors, negative coordinates, mixed scales and rotation | Tables in [desktop-geometry.spec.ts](../apps/desktop/test/desktop-geometry.spec.ts). Xvfb has one monitor, so never on real displays. |
| The tray and the settings, in English and Vietnamese, by keyboard and at phone width | [desktop-context.spec.ts](../apps/web/e2e/desktop-context.spec.ts), in Chromium with the real main-process service and a played operating system |
| Windows and macOS | The adapters' scripts and their recorded output only ([desktop-system.spec.ts](../apps/desktop/test/desktop-system.spec.ts)). **Never on a Windows or macOS computer.** The steps are in [platform-smoke.md](platform-smoke.md#selections-and-region-capture-what-to-check-on-windows-and-macos). |
| XWayland and native Wayland | The refusals only, in the same tests. Never on a real compositor. |

## 9. Security residuals to state plainly

Browser prompt injection can steer the model wrong; core consent and isolation reduce risk but do not prove absolute safety. Native OS control has broad rights, and website/app visuals can fake prompts. A successful sign-in click does not prove OAuth used the right account.

Docker rootless/container policies increase containment, but host-kernel exploits are a different risk; hostile code needs stronger VM isolation when the threat model requires it. Do not mount broad secrets/tool sockets and then label it a sandbox. Untrusted extension code in a Pi worker can read memory/context that has been granted; a sandbox does not keep secret the data that was deliberately handed to it.

## 10. Acceptance gates

Browser: DOM fixture, visual canvas fixture, popup/navigation, profile isolation, downloads/uploads, human takeover, stale locator, prompt injection fixture, stopped session cannot act, post-submit timeout does not duplicate.

macOS: clean signed app permission grant/deny/revoke, screen variants/DPI, multiwindow focus race, local stop during remote command, accessibility unavailable, capture withheld during secrets.

Linux: fresh VPS optional runner install, display startup, isolated files/network, preview auth, reconnect, session cleanup, resource limits, non-root proof.

Cross-cutting: same policy/action/effect pipeline as API tools, install-and-resume once, no stolen focus during ordinary chat, pending tasks remain understandable when driver blocked.

Sources and rationale for the choices: [R11–R16](research-and-decisions.md).
