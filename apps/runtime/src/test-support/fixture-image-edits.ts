import type { ImageEditTiming } from "../application/image-edits.ts";
import { createBflErase } from "../image-edits/bfl-erase.ts";
import type { ImageEditProvider } from "../image-edits/provider.ts";

/**
 * The real image service adapter, pointed at a stand-in on this machine, with waits short enough for a browser journey.
 *
 * Only a loopback address is taken: a fixture that could name any host would send pictures, and whatever key a test
 * typed, somewhere nobody chose.
 */
export function createImageEditFixture(origin: string): { imageEditProvider: ImageEditProvider; imageEditTiming: ImageEditTiming } {
  const url = URL.canParse(origin) ? new URL(origin) : undefined;
  if (url === undefined || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.origin !== origin) {
    throw new Error("CC_IMAGE_EDIT_FIXTURE_ORIGIN must be an address such as http://127.0.0.1:8890");
  }
  return {
    imageEditProvider: createBflErase({ standInOrigin: origin }),
    imageEditTiming: { submitMs: 15_000, lookupMs: 5_000, giveUpMs: 60_000, pollMs: [100, 400] },
  };
}
