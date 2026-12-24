# Test voice with a live provider

> English (default) · [Tiếng Việt](voice-live-provider.vi.md)

The [Playwright suite](../apps/web/e2e/voice-live-provider.spec.ts) has two modes. The microphone test covers [#218](https://github.com/digitopvn/clarkcant/issues/218). The two text tests cover agent routing after recognition. Both use real services and may incur charges.

## Try a saved voice

In Settings, choose a voice under Devices & Voice. End an active voice session before using Preview.
Stop the sample by pressing the same button again. The next session uses the new voice.
To test with a configured Gemini key, set `CC_LIVE_PROVIDER_TEST=1`, leave `CC_LIVE_VOICE_WAV` unset,
and run `ak host gate -- corepack pnpm exec playwright test voice-live-provider --grep "Settings previews"`.
This recreates `.data/e2e`, requests two real samples and may incur provider charges. It checks playback,
Stop, persistence across reload, non-silent audio and the absence of microphone input and chat messages.

## Spoken feedback and changing a destination

Clark gives a short spoken acknowledgement while it waits for an answer. When the provider reports a pause and provisional words, a separate reader can acknowledge hearing you before the final transcript. A pause never starts work or confirms an approval. An immediate local response, such as a progress report, can take the place of that acknowledgement. Interrupting speech stops playback. Acknowledgements use the selected voice, can consume additional provider quota and stay out of the saved conversation.

Try “Open Google” or the short Vietnamese request “website Google đi” and then “Actually, Facebook instead” while the first request is pending. A direct local request for a recognized service uses a [fixed homepage](../apps/runtime/src/voice-website-request.ts) and the existing command policy to ask your default browser to open it. A correction before dispatch replaces the destination. After dispatch, Clark cannot recall the command. A successful handoff alone cannot verify that a page loaded. A background browser task still needs an explicit site. For unfamiliar names, provide the actual address. An assistant suggestion and a bare “yes” cannot extend browser access.

## Choose the voice model

The node defaults to `gemini-live-1`. To compare the same recording, set `CC_VOICE_MODEL=gemini-4-live` in the node or Playwright environment and restart it. To roll back, set `CC_VOICE_MODEL=gemini-3.8-live` while your account supports it. Unset the variable and restart to restore the default. An explicit choice is preserved. If connection fails, check the account and model before retrying. The optional speech recognizer is a separate setting.

The microphone stream and approved spoken reply use separate provider connections. In host-managed sessions with Live 1 or 4, Clark requests a short response on the input connection to finish the turn promptly. This response may consume output tokens. Clark discards its audio and text. Only the reader speaks the host reply. Confirm the visible result before relying on spoken technical identifiers. See the [decision and limitations](research/adr-001-gemini-live-provider.md).

When Google sends a [GoAway notice](https://aistudio.google.com/docs/live-api/session-management), the adapter can still receive a completed turn until the earliest valid deadline or a connection failure. It discards later audio and transcripts from that connection. A notice or a disconnect cannot finish a partial command. After a failure, check the conversation for accepted work before starting voice again. Clark does not replay the microphone input automatically.

To measure reply setup, start the node with `CC_VOICE_PREPARE_REPLY=1`. When speech starts or the first words arrive, Clark may connect one unused reader for up to five seconds. It sends no microphone audio or provisional text to that reader. Only a host-approved reply may use it, once. Unused connections can consume provider quota. Compare the same recording with the variable unset and count connections, failed turns and time to first audible speech. Unset it and restart the node to restore normal setup on demand.

For a local diagnostic, set `CC_VOICE_LOG_USAGE=1` before starting the node. Each Live usage event with a valid counter writes one `voice: usage` line to standard error. The line identifies the microphone or reply reader and includes only valid prompt, response and total token counts reported by the provider. A missing field is unknown. Totals may include prior context or additional token categories. Do not add frames together to infer a bill. Unset the variable and restart to stop writing these lines.

## Before running

Run from the repository root with the pinned dependencies and Playwright Chromium installed. Export these settings in the process that runs Playwright.

- `GEMINI_API_KEY` must have Gemini Live access. The suite skips if this variable is empty or `CC_LIVE_PROVIDER_TEST` is not `1`.
- Set `CC_MODEL_PROVIDER` and `CC_MODEL_ID` to a conversation model that can call tools. Supply its credential too. The `google` provider can use the same Gemini key. Gemini Live handles speech and the conversation model decides whether to call `control_app`.

The [configuration](../playwright.config.ts) recreates `.data/e2e` at startup. The microphone run ignores `.env` and disables the voice and model fixtures and text injection endpoint. It uses Live recognition by default. Keep secrets out of command history.

## Run the microphone test

Use a short PCM WAV outside the checkout that you have permission to send to the provider. Include a little silence before and after one request. Ask for **Settings** and the **AI** tab in a full sentence that the [command registry](../packages/core/src/app-intents.ts) will pass to the agent. For example, “Bạn giúp tôi mở ngay phần cài đặt ở thẻ AI và định tuyến nhé.” An English equivalent is “Could you please open Settings on the AI tab for me?”

In PowerShell, run the following with the absolute path to your WAV.

```powershell
$env:CC_LIVE_PROVIDER_TEST = "1"
$env:CC_LIVE_PROVIDER = "1"
$env:CC_LIVE_VOICE_WAV = (Resolve-Path "D:\audio\settings-ai.wav").Path
ak host gate -- corepack pnpm exec playwright test voice-live-provider --grep "microphone audio"
```

In a POSIX shell, use the equivalent command.

```sh
CC_LIVE_PROVIDER_TEST=1 CC_LIVE_PROVIDER=1 CC_LIVE_VOICE_WAV=/path/to/settings-ai.wav \
  ak host gate -- corepack pnpm exec playwright test voice-live-provider --grep "microphone audio"
```

Chromium plays the file once through the browser's microphone capture worklet. The test observes non-silent audio on `/voice`, a user transcription fragment and a final Settings request outside the registry. It requires a `settings.tab` decision for `ai` with an agent-issued `controlId`, a visible selected AI tab, and a matching page report with `ran: true` accepted by the node. That accepted report is what [the tool](../apps/runtime/src/node-tools.ts) uses to answer `done`.

### Stop during startup and immediately try again

For the Settings microphone test, set `CC_LIVE_VOICE_RESTART=1`. This adds a provider connection attempt and may incur charges. The browser ends the first attempt after sending authentication. The check requires that socket to close before a ready response or microphone audio and without a user message. It then opens voice again and must complete the same Settings journey. If the first connection becomes ready before End, that run cannot verify cancellation during setup. Unset the option afterwards.

## Measure one recorded turn

Add `CC_LIVE_VOICE_TIMING=1` to a microphone, file or image test above or below. Use a single request in a quiet recording. To exercise the dedicated recognizer, also set `CC_LIVE_VOICE_RECOGNIZER=gemini-transcribe` and check the runtime's recognition log for the provider actually used. To compare the existing tool selection setting, run the same clip in a new session with `CLARKCANT_TOOL_DISCLOSURE=progressive`. Unset these options after the comparison.

The `msFromOpenAttempt` fields start just before Playwright activates the voice control. They show when the browser sent authentication over the voice socket, received ready, sent its first audio frame and first frame above the signal threshold, and received the first interim transcript, if any. They also include the estimated end of speech and final transcript. This clock includes browser startup work for the call and any silence in the recording. With the restart check enabled, only the second attempt is timed.

The [timing helper](../apps/web/e2e/voice-turn-timing.ts) estimates the end of the request from the last input PCM16 sample with absolute amplitude of at least 256. It subtracts the frame's quiet tail at 16 kHz. Background sound can move that estimate. The `Voice timing` line records milliseconds from this point to final transcription, a confirmed action or an attachment receipt, final text and the first returned audio frame over the same threshold after that text. For a file or image it also times the first text that passes the answer check. Multiple turns, missing audio and unmatched receipts fail the timing run.

The node marks a short spoken acknowledgement with `acknowledgement: true` on its assistant transcript and the corresponding `speaking` state. In `msFromEstimatedInputEnd`, `acknowledgementText` and `firstAcknowledgementPcmFrame` measure this feedback separately. They are null when there is no acknowledgement. The answer can appear while the acknowledgement is still playing. Use the speaking state to identify the following audio. Only the answer counts towards `finalReply` and `firstReturnPcmFrame`. Acknowledging that Clark heard a request says nothing about task completion.

An attachment receipt measures delivery. Audio arriving at a socket cannot establish what was played or whether the answer was useful. The [pilot](https://github.com/digitopvn/clarkcant/issues/796) still needs human evaluation and separate playback measurements.

## Check names that differ only by case

For [#788](https://github.com/digitopvn/clarkcant/issues/788), compare the provider transcript with the local result before testing any commands. Use a disposable conversation mentioning both `getUserId` and `getUserID` in plain text. Start a new voice session so the [vocabulary](../apps/runtime/src/voice-vocabulary.ts) includes those mentions. Use a non-action question such as “How do you pronounce get user ID?”

When the recognizer returns separate words, the [normalizer](../packages/voice-adapters/src/transcript-normalizer.ts) leaves the phrase alone if both names fit. If a vocabulary limit splits the pair, neither spelling should supply a correction. A provider can also return a single, already capitalized identifier. Clark keeps that spelling. Record this separately because capitalization in a transcript cannot establish which file or symbol the speaker intended. The Settings microphone test above does not exercise this case.

### When a project's name is heard wrong

If a spoken search did not find the project, say which one you meant: “I mean clarkcant”. Once Clark has checked that
exactly one approved Git project has that name, the spelling it heard works in this conversation, and the earlier
request is not run again. The reply offers the next step. Say or type “remember this name” to use it in every
conversation on this device, “only remember this name here” to keep it to this one, or “forget this name” to drop it. An
offer you do not answer goes away after a day.

These work in your own words, said or typed. Right after the offer “yes, remember it”, “only here” and “forget it” are
enough. At any later time, and in any conversation, give the name: “forget the name Clark Can”, “only use the name Clark
Can here”. “Remember that Clark Can means clarkcant” teaches one without a search, and “what names do you remember?” lists
them.

**Settings → Memory** lists these names with the conversation each was heard in and where it counts. You can hear one
read aloud when this computer has a voice for your language, change its spelling or scope, go back to an earlier one, or
forget it. A name that could mean two projects changes nothing: Clark asks. A name whose folder moved, was replaced or is
no longer approved does nothing until that same folder is back. A forgotten name is not offered again from the earlier
mistake or brought back by an import.

The [tests](../apps/runtime/test/learned-names.spec.ts) use written Vietnamese and English sentences. How often a real
speech provider mishears a name, and how well this puts it right in real speech, has not been measured.

### Give a project another name

If “Find the local Git project Blue Cloud” did not find a single project, use the next message
in that conversation to choose one verified Git project with `@`. Type `remember this project as "Blue Cloud"`
after the chip and send it without attachments. Use the entire name you searched for. Clark checks the
previous lookup and the checkout again before saving the spelling you typed. Saying the name alone cannot
save it. This does not rerun the original request.

In the local conversation, type `@` and choose one approved Git project from the suggestions. After the chip,
type `add project alias Blue Cloud`. Send this as a message on its own. Clark saves the spelling in the local
project index. The name is available for future lookups and actions, including timers, and for recognition
in a new voice session. This does not rename the folder or grant access. Use a name you are comfortable
leaving in conversation history. Recognition still depends on the provider.

Select the project again and type `list project aliases`. Reload and check the same list. To undo, select
the project and type `remove project alias Blue Cloud` with the spelling shown. Removal changes future lookups
and leaves earlier messages intact. A name already used by another indexed project cannot be added.

If a drive is disconnected during a scan, saved names stay on this device. They become usable again
when the original checkout returns under an approved root. If you retired the project, type
`forget project alias Blue Cloud` alone without an @ mention. Use the exact spelling you saved.
Clark only removes a unique saved name for an unavailable checkout. This frees the name for reuse.

Choose the main checkout with a `.git` directory. A linked worktree cannot manage aliases. If you replace
the checkout or its Git directory, Clark suspends the names you saved. Select the project by its folder name,
list the old names and remove each one. Add a name again only if you want it to identify the new checkout.

### Choose a spelling by number

In an approved, indexed test project called Atlas, commit one spelling in `account.ts` and the other in `legacy.ts` on the local branch `dev`. Mention both names in the conversation and start a fresh voice session. Say “Fix get user ID in project Atlas on branch dev.” Also try “Trong dự án Atlas sửa get user ID trên main, à không, nhánh dev.”

To leave out the project name, select `@Atlas` in the composer and choose **Check code name by voice**. Use one project and no other references or attachments. Say “Fix get user ID on branch dev.” This lookup can find case variants of a spoken identifier directly on the requested branch in an empty conversation. Say one name and the branch without any project or folder names. The microphone checks only the first request and the resulting spelling choice. End the session to return to your unsent draft. The regular microphone does not use the chip. Try moving the branch after opening this microphone but before speaking. Clark must ask you to try again.

With the project microphone, try “Sửa get user ID chi nhánh dev.” Clark keeps the transcript and checks `dev` against the exact local branch name pinned when the microphone opened. If the case differs or the branch was created later, the lookup stops. Verify the project and branch on the question before choosing a file. This wording does not select a project in ordinary dictation.

With both variants in the session vocabulary, the [local lookup](../apps/runtime/src/spoken-symbol-turn.ts) checks the named branch without switching checkouts. The card lists matching names and relative paths in supported tracked source files. Matches can include references or comments. The reader gets the differences in case or a request to check the card. Say “choose number two” or “chọn số hai”, select an option directly, or say “skip”. Verify the selected name, file, branch and short commit after reload. Choosing records a reference only. No coding agent starts.

Repeat the test, move the branch before answering, and verify the old answer is refused. Missing project or branch information, denied reads and incomplete scans must leave the request unassigned. The [Git reader](../packs/project-work/src/symbol-locations.ts) defines which files and repository sizes it supports. For the checked-out branch, even a line ending conversion in a candidate file can prevent an exact match. A second utterance during inspection stops the check. Repeat the request once the check has stopped. Track live recognition and speaker accuracy separately from a scripted transcript.

### Give Pi a separate instruction

After choosing a spelling through **Check code name by voice**, end that session. Use the regular microphone or send a new message without attachments or reference chips. If the function in the selected file returns a number, try “Ask Pi to edit the selected file to return three.” This must be the very next message. An earlier mention of Claude or Codex does not start either one.

Pi needs a configured worker model and permission to work on the project. It can read the isolated project copy and write only the selected file. The file tools reject linked paths, Git metadata and files over 256 KiB. Its model can receive the goal and permitted project data. The worker cannot run commands, create files, commit or push in this mode. If Clark cannot verify the selection or the branch, select again. If the task fails, check its report for a retained copy before retrying. Clark keeps the copy even if Git reports no changes, since line ending differences can be invisible to Git.

To start a second edit, select its file and give Pi a separate instruction. Each edit runs in its own Git copy when a worker is available. While both are running, use the regular microphone or chat to say “Add unit tests to legacy.js” or “Cover edge cases for legacy.js.” If two files share a name, use `./legacy.js` for the project root or `src/legacy.js` for the file inside `src`. With only one edit and no other active work, “Add unit tests too” is enough.

Pi can receive each addition once per edit. If Clark cannot verify the same running edit, check the task before trying again. A queued request keeps the original file and permissions. Check the patch to see what changed. Tests can only be added where the selected file supports them, and Pi cannot run them in this mode.

On the completed edit, choose **Compare Git revisions**, then **Show current patch**. The timestamped patch compares the selected file with the task’s base commit. It can include a later edit you made in the copy. Compare again after any edit or commit. **Hide patch** closes the preview. Opening it sends no code to a model and records no review or approval.

Clark can show one unstaged text change at the base or a clean commit changing only that file. The complete patch must fit in 32 KiB. If the preview is unavailable, inspect the retained copy. The original result stays in the conversation.

After a restart, Clark checks ownership before reporting a copy missing from the conversation. An interrupted edit may have an unknown outcome. Clark leaves the copy in place and does not repeat the edit. If a second sentence interrupts preparation, check whether Pi already started before selecting again.

When Pi reports usage, **Git changes** shows the token count and estimated model cost available for that run. Reloading the conversation or checking the change again does not start another run. These figures exclude speech recognition and playback. A missing estimate means the cost is unknown. Check your provider for billed amounts.

Keep `main` checked out while selecting `dev`. Check the reported copy, the actual change and the unchanged original. Compare the recorded Git result in the conversation, then edit the isolated file again and repeat the comparison. Expect the recorded result to become stale. A verified file change does not establish that the code works. Run the project's checks separately in the isolated copy.

### Ask Pi to review the displayed patch

If **Review this patch** appears, choose it only if you want Clark to send the displayed patch to your configured background model. Pi reviews it in a separate session without tools. **Hide patch** leaves the review running or queued. Use **Stop review** to cancel it and check for confirmation. If you lose the reply, check background work and the conversation before asking again.

The review card shows the original edit and the revision Pi read, along with the model, token count and any estimated cost. Choose **Compare Git revisions** on that card after another edit or commit. The findings apply only to the reviewed HEAD and diff digest. They grant no approval and Pi cannot change files or run tests during review. After an interruption, compare again, open the current patch and request a new review.

After editing the same file, choose **Show current patch** on the earlier review card. **Changes since this review** shows the lines you changed, even before you commit. The full patch against the original commit follows. If you restore the exact original file, Clark can show the reversal alone. There is no current patch to send. This check stays local. Clark keeps up to eight reviewed patches in memory for ten minutes each. After a restart, expiry or an unsupported comparison, inspect the current patch and request a new review if needed.

## Check a quick reply

The default [gateway](../apps/runtime/src/voice-session.ts) keeps the microphone available for transcription and failover. It never plays audio generated on that connection. After an approved answer arrives, the [reader](../apps/runtime/src/live-reply-reader.ts) opens a separate connection to the configured Live model for that one text. The reader receives no microphone frames. This adds connection setup time and can consume additional provider quota. Test both ordinary Live input and dedicated recognition.

Check that you hear only the answer. Start another question while the previous reading is opening and again while it plays. Check that the previous text remains, the next reply plays, and ending the session leaves no delayed speech. If a reading fails to open or stalls for 30 seconds, the microphone can still take the next question. The text remains available. Clark does not retry through the microphone connection.

A supplied duplex [adapter](../packages/voice-adapters/src/provider.ts) can identify pending microphone or speech output. With a shared connection, Clark defers at most the latest answer until a clear turn boundary, for at most 30 seconds. Late input can suppress ambiguous audio. For a provider with uncorrelated microphone and reply output, supply a separate reader.

A returned audio frame alone cannot establish which words reached the speaker. Record the time to the final text and to the first returned audio separately.

## Interrupt a spoken question

While Clark reads a question aloud, say “stop” or “dừng” on its own. Check that playback falls silent and the question still waits. Give the actual answer next. The answer should be recorded once. A bare playback command must leave running tasks alone. To test this separately from a named cancellation, keep two tasks running and check both states after interrupting. Record the audio source, device, time to silence and task outcomes. The automated gateway tests do not measure speaker latency.

## Check End during playback

While a long reply is playing, mute the microphone. Check that audio input stops and resumes when you unmute. During playback press **End**. Microphone capture and queued speech should stop locally, even if the node takes time to acknowledge the request. Check that late audio stays silent, the final message count still arrives when connected, and a new session can play sound.

Measure speech onset to interruption notification separately from notification to local silence. For **End**, measure from the button press. Browser audio events show when the client stops scheduling or playing samples. Use a physical speaker and a separate recording to measure audible silence.

## Ask about a selected file

Use the microphone settings above with a different WAV. Ask “Read the attached file and tell me its exact verification code.” Change the filter to `--grep "spoken file question"`. The test uploads a text file with a new random value, speaks through the microphone, waits for the storage receipt, and checks the exact answer before and after reload. The model provider receives the file contents. The recording contains no answer. Run each microphone test separately with the matching recording.

## Check the order of four screenshots

Use the same microphone settings and a WAV with one sentence such as “Please list the exact filenames of the four attached images in my selected order.” Set `CC_LIVE_SCREENSHOTS=1` only for this run and use `--grep "four spoken"`. This explicitly allows the test to attach four in-memory screenshots of the empty test app to a live model turn. Clear the variable afterwards.

The test gives the images random names, moves the second ahead of the first, then speaks. It checks the four upload IDs against one storage receipt, the exact answer in the corrected order, and the separate typed draft. After reload it requires a single user turn, each filename and decoded image size in order, and the same answer. A second sentence may become a separate turn. This checks names and selection order, not image understanding or access to a desktop file manager.

## Choose two files while speaking

Keep the screenshot opt-in, set `CC_LIVE_PICKS=1` and run with `--grep "two picks"`. Use a recording with
one sentence of at least four seconds, such as “Please list the exact filenames of the two images I just
selected in the order I picked them.” The test uploads four screenshots locally and selects only the fourth
and first while audio is flowing. It hovers over a third file before the transcript arrives. It checks both
sample positions, the ordered receipt, the answer, the two untouched files and the reloaded conversation.
Clear both opt-ins after the run.

Use a conversation with no pending command or task approval. The node checks again before using the files.
Avoid pauses so both automated presses fall well inside one stretch of speech. The node converts
the provider's start and end offsets to 16 kHz sample positions. Even a press made just before speech ends
can fail if the next audio chunk extends past that boundary. Missing or ambiguous timing fails the test.
Expect `VOICE_ATTACHMENTS_UNAVAILABLE`, no storage receipt and all four files still in the composer.
The test covers explicit button presses only. It cannot establish word or sentence timing or show that
Clark understands pointing at other objects.

## Run only the text tests

Leave `CC_LIVE_PROVIDER_TEST=1` set, unset `CC_LIVE_VOICE_WAV`, then run `ak host gate -- corepack pnpm exec playwright test voice-live-provider --grep "injected"`. In PowerShell, clear the path with `Remove-Item Env:CC_LIVE_VOICE_WAV`. These tests submit completed sentences to `POST /voice-live/utterance` and check Settings and Home against the click path. They bypass speech recognition. Clear the opt-in variables before running other suites.

## Record the result

Check the pass count. A skip supplies no evidence. Record the date, outcome and audio source (human or synthesized) separately from fixture results in [V17](conformance-traceability.md). A file-backed microphone cannot verify physical microphone quality. Synthesized speech is a smoke test and cannot establish accuracy across human speakers.

The live tests disable automatic screenshots, traces and video. Treat the test node's local conversation data as private. Keep keys, bearer URLs, recordings, transcripts and page captures out of reports and commits.
