import { type MediaFocusState, type MediaOwnerKind, releaseMediaFocus, requestMediaFocus } from "@clarkcant/contracts";

/**
 * Who on this page holds the microphone.
 *
 * Two things here capture sound: a talk with Clark, in the conversation or in the photo editor, and the microphone
 * check in Settings. Only one may hold it, decided by `requestMediaFocus`. A talk is what the person came for, so it
 * takes the microphone from whatever has it; anything else is told who has it and does not capture. Another tab, another
 * window and a widget's own frame are outside what one page can see.
 */

export interface MicrophoneClaim {
  owner: MediaOwnerKind;
  /** Stop capturing: somebody else has the microphone now. */
  stop: () => void;
}

export type MicrophoneTaken =
  | { ok: true; release: () => void }
  | { ok: false; heldBy: MediaOwnerKind };

export interface MediaFocus {
  state: () => MediaFocusState;
  takeMicrophone: (claim: MicrophoneClaim) => MicrophoneTaken;
}

export function createMediaFocus(): MediaFocus {
  let state: MediaFocusState = { speakerOwners: [], ducked: false, assistantMuted: false };
  let holder: MicrophoneClaim | undefined;

  return {
    state: () => state,
    takeMicrophone: (claim) => {
      const previous = holder;
      const talk = claim.owner === "assistant-voice";
      const from = talk && previous !== undefined ? releaseMediaFocus(state, { owner: previous.owner, device: "microphone" }) : state;
      const decision = requestMediaFocus(from, { owner: claim.owner, device: "microphone", intent: "exclusive" });
      if (!decision.granted) return { ok: false, heldBy: decision.heldBy };
      state = decision.resulting;
      holder = claim;
      // After the new holder is recorded, so the release the old one makes while stopping changes nothing.
      previous?.stop();
      return {
        ok: true,
        release: () => {
          if (holder !== claim) return;
          holder = undefined;
          state = releaseMediaFocus(state, { owner: claim.owner, device: "microphone" });
        },
      };
    },
  };
}

/** The page's own: there is one page, so there is one answer to who is listening. */
export const pageMediaFocus: MediaFocus = createMediaFocus();
