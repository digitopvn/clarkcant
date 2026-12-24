import { foldRecallText } from "@clarkcant/contracts";

import { controlApp, type ControlAppDeps } from "../node-tools.ts";

/**
 * Whole requests for the canvas, carried out the way a model carries them out: it looks at what is there, names each
 * thing by the id it was given, asks for all of it in one call, and says once what was done. When a name fits two things
 * it asks for nothing to be done and answers with a question. Only the reading of the sentence is scripted.
 */
type Seen = { canvasItemId: string; name: string | null; kind: string };
type Steps = Record<string, unknown>[];

interface CanvasRequest {
  said: RegExp;
  steps: (words: string[], the: (name: string) => string, pointedAt: string[]) => Steps;
  done: (words: string[], count: number) => string;
}

const REQUESTS: readonly CanvasRequest[] = [
  { said: /^(?:xóa hết mọi thứ trên canvas|remove everything on the canvas)$/i, steps: () => [{ do: "remove", items: ["all"] }], done: (_, count) => `Tôi đã dọn ${String(count)} thứ khỏi canvas. Nói “hoàn tác” để lấy lại.` },
  { said: /^mở (.+) rồi xóa (.+)$/i, steps: ([open = "", gone = ""], the) => [{ do: "open", item: the(open) }, { do: "remove", items: [the(gone)] }], done: ([open = "", gone = ""]) => `Tôi đã mở ${open} và xóa ${gone}. Nói “hoàn tác” để lấy lại.` },
  { said: /^đổi tên (?:cái )?này thành (.+)$/i, steps: ([name = ""], _the, [item]) => [{ do: "rename", item, name }], done: ([name = ""]) => `Tôi đã đổi tên thành “${name}”.` },
  { said: /^gom ảnh lại rồi thu nhỏ canvas$/i, steps: (_, the) => [{ do: "group", items: the("ảnh nào cũng được").split(" ") }, { do: "view", view: "all" }], done: () => "Tôi đã gom ảnh lại và cho bạn xem cả canvas." },
];

export async function canvasFixtureReply(deps: ControlAppDeps, text: string, data: string): Promise<string | undefined> {
  const sentence = text.trim().replace(/[.!]+$/u, "");
  for (const { said, steps, done } of REQUESTS) {
    const match = said.exec(sentence);
    if (match === null) continue;
    const { say } = await controlApp(deps, { kind: "canvas.look" });
    const seen = say.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Seen);
    let question: string | undefined;
    const the = (name: string): string => {
      const wanted = foldRecallText(name);
      if (wanted === "anh nao cung duoc") return seen.filter((thing) => thing.kind === "image").map((thing) => thing.canvasItemId).join(" ");
      const fits = seen.filter((thing) => (thing.name !== null && foldRecallText(thing.name).includes(wanted)) || (thing.kind === "note" && wanted === "ghi chu"));
      if (fits.length !== 1) question ??= fits.length === 0 ? `Tôi không thấy ${name} trên canvas.` : `Tôi thấy ${String(fits.length)} thứ là ${name}: ${fits.map((thing) => thing.name ?? thing.kind).join(", ")}. Bạn muốn nói thứ nào?`;
      return fits[0]?.canvasItemId ?? "";
    };
    const pointed = /\{.*"pointedAt".*\}/u.exec(data)?.[0];
    const pointedAt = pointed === undefined ? [] : (JSON.parse(pointed) as { pointedAt: { ref: string }[] }).pointedAt.map((thing) => thing.ref);
    const canvasSteps = steps(match.slice(1), the, pointedAt);
    if (question !== undefined) return question;
    const outcome = await controlApp(deps, { kind: "canvas.change", canvasSteps });
    return outcome.status === "done" ? done(match.slice(1), seen.length) : outcome.say;
  }
  return undefined;
}
