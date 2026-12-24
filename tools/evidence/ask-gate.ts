import { readAnswer, type GateForm } from "./gate-form.ts";
import { type Gate } from "./gates.ts";
import { type Level } from "./levels.ts";
import { type Result } from "./record.ts";

/** What the gate command says in the language of the person at the keyboard. */
export const LANGUAGES = ["vi", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

export interface GateSpeech {
  device: string;
  service: string;
  yesNo: string;
  empty: string;
  /** What Enter does when the question was answered before. */
  keeps: (before: string) => string;
  needed: string;
  wantsYesNo: string;
  wantsNumber: string;
  kept: string;
  goingOn: string;
  otherBuild: (commit: string) => string;
  formWritten: (file: string, command: string) => string;
  results: Record<Result, string>;
  broke: string;
  later: string;
  levels: Record<Level, string>;
  start: string;
}

export const SPEECH: Record<Language, GateSpeech> = {
  vi: {
    device: "Thử trên máy hoặc thiết bị nào? Đừng ghi tên người hay tên máy.",
    service: "Dùng dịch vụ, gói hoặc mô hình nào?",
    yesNo: "có/không",
    empty: "Enter nếu chưa làm",
    keeps: (before) => `Enter để giữ “${before}”, - để xoá`,
    needed: "Câu này cần có câu trả lời.",
    wantsYesNo: "Hãy trả lời có hoặc không. Sau “không” bạn viết thêm được điều đã thấy.",
    wantsNumber: "Câu này cần một con số.",
    kept: "Câu trả lời được giữ sau mỗi câu. Bấm Ctrl+C để nghỉ, chạy lại đúng lệnh này để làm tiếp.",
    goingOn: "Làm tiếp từ lần trước.",
    otherBuild: (commit) => `Câu trả lời lần trước là của bản khác (${commit}), nên bắt đầu lại từ đầu.`,
    formWritten: (file, command) => `Điền vào ${file}, rồi chạy: ${command}\nCâu nào chưa làm thì để trống.`,
    results: { held: "đã chạy, mọi câu đều đạt", broke: "đã chạy, có câu không đạt", unfinished: "mới làm được một phần", "not-run": "chưa chạy" },
    broke: "Không đạt",
    later: "Còn câu chưa làm. Chạy lại đúng lệnh này để làm nốt; các câu đã trả lời vẫn được giữ.",
    levels: { fixture: "dữ liệu giả", chromium: "trình duyệt thật", provider: "dịch vụ thật", device: "thiết bị thật", people: "người thật" },
    start: "Bắt đầu bằng: pnpm evidence gate <tên>     (tiếng Anh: thêm --lang en)",
  },
  en: {
    device: "Which machine or device, without anybody's name?",
    service: "Which service, plan or model was used?",
    yesNo: "yes/no",
    empty: "Enter if not done",
    keeps: (before) => `Enter keeps “${before}”, - clears it`,
    needed: "This one needs an answer.",
    wantsYesNo: "Answer yes or no. After a no you can add what you saw.",
    wantsNumber: "This one needs a number.",
    kept: "Every answer is kept as you give it. Press Ctrl+C to take a break, and run the same command to go on.",
    goingOn: "Going on from last time.",
    otherBuild: (commit) => `The earlier answers are about another build (${commit}), so this starts from the beginning.`,
    formWritten: (file, command) => `Answer in ${file}, then: ${command}\nLeave an answer empty when you did not do that check.`,
    results: { held: "ran, every check held", broke: "ran, a check did not hold", unfinished: "part of it did not run", "not-run": "not run" },
    broke: "Did not hold",
    later: "Some checks are not done yet. Run the same command to do them; the answers so far are kept.",
    levels: { fixture: "fixtures", chromium: "real browser", provider: "real service", device: "real device", people: "people" },
    start: "Start one with: pnpm evidence gate <name> --lang en",
  },
};

export interface Asking {
  /** The gate in the words the person reads. */
  gate: Gate;
  /** The answers there are already. */
  form: GateForm;
  speech: GateSpeech;
  ask: (question: string) => Promise<string>;
  say: (text: string) => void;
  /** Told after every answer, so that nothing already said is asked for again after a break. */
  keep: (form: GateForm) => void;
}

/** Goes through a gate question by question. A gate can take days, so whatever was said is kept at once. */
export async function askGate({ gate, form: before, speech, ask, say, keep }: Asking): Promise<GateForm> {
  let form = before;
  const put = async (question: string, hints: readonly string[], had: string, take: (said: string) => GateForm): Promise<void> => {
    const hint = had === "" ? hints : [...hints.filter((one) => one !== speech.empty), speech.keeps(had)];
    for (;;) {
      const said = (await ask(`${question}\n   ${hint.length === 0 ? "> " : `[${hint.join("; ")}] `}`)).trim();
      try {
        form = take(said === "" ? had : said === "-" ? "" : said);
        keep(form);
        return;
      } catch (cause) {
        say(cause instanceof Error ? cause.message : String(cause));
      }
    }
  };
  const needed = (said: string): string => {
    if (said === "") throw new Error(speech.needed);
    return said;
  };
  await put(speech.device, [], form.device, (said) => ({ ...form, device: needed(said) }));
  if (gate.level === "provider") await put(speech.service, [], form.service, (said) => ({ ...form, service: needed(said) }));
  for (const [index, check] of gate.checks.entries()) {
    const question = `\n${String(index + 1)}/${String(gate.checks.length)}  ${check.act}\n   ${check.see}`;
    await put(question, check.answer === "yes-no" ? [speech.yesNo, speech.empty] : [speech.empty], form.answers[check.id] ?? "", (said) => {
      try {
        readAnswer(check, said);
      } catch {
        throw new Error(check.answer === "yes-no" ? speech.wantsYesNo : speech.wantsNumber);
      }
      return { ...form, answers: { ...form.answers, [check.id]: said } };
    });
  }
  return form;
}
