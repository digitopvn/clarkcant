import { expect, type Page } from "@playwright/test";

type CaptureWindow = Window & { heldVoiceCapture?: { source: MediaStreamAudioSourceNode; capture: AudioWorkletNode } };

export async function holdVoiceAudio(page: Page): Promise<(choose: () => Promise<void>) => Promise<void>> {
  // The fixture answers after a second of audio. Disconnect just the microphone after
  // the first chunk. Suspending the whole context can stall capture in a reused browser
  // even after resume() reports that the clock is running.
  await page.addInitScript(() => {
    const connect = MediaStreamAudioSourceNode.prototype.connect;
    MediaStreamAudioSourceNode.prototype.connect = new Proxy(connect, {
      apply(target, source: MediaStreamAudioSourceNode, args: unknown[]) {
        const result = Reflect.apply(target, source, args);
        const capture = args[0];
        const overlay = document.querySelector("[data-voice-capture-frames]");
        if (!overlay || !(capture instanceof AudioWorkletNode)) return result;
        MediaStreamAudioSourceNode.prototype.connect = connect;
        const observer = new MutationObserver(() => {
          if (Number(overlay.getAttribute("data-voice-capture-frames")) < 1) return;
          observer.disconnect();
          source.disconnect(capture);
          (window as CaptureWindow).heldVoiceCapture = { source, capture };
        });
        observer.observe(overlay, { attributes: true, attributeFilter: ["data-voice-capture-frames"] });
        return result;
      },
    });
  });
  return async (choose) => {
    await expect.poll(() => page.evaluate(() => !!(window as CaptureWindow).heldVoiceCapture)).toBe(true);
    try {
      await choose();
    } finally {
      const resumed = await page.evaluate(() => {
        const held = (window as CaptureWindow).heldVoiceCapture;
        delete (window as CaptureWindow).heldVoiceCapture;
        if (!held) throw new Error("Voice capture was not suspended");
        held.source.connect(held.capture);
        return held.source.context.state;
      });
      expect(resumed).toBe("running");
    }
  };
}
