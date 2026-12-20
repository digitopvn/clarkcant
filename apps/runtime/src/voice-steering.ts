/** Repeating an addition in another language still refers to the same requirement. */
export type VoiceAddition = { kind: "unit-tests" | "edge-cases"; instruction: string };

/** A whole, additive instruction only. Questions, named targets and compound requests need their own routing. */
export function voiceAddition(text: string): VoiceAddition | undefined {
  const words = text.normalize().trim().replace(/\s+/gu, " ").replace(/[.!…。]+$/u, "").trimEnd()
    .replace(/^(?:hey )?clark(?: ơi)?,? /iu, "");
  const vi = words.replace(/^(?:à|ừ),? /iu, "");
  if (/^(?:nhớ )?(?:thêm|bổ sung) (?:cả )?unit tests?(?: luôn)?(?: nhé| nha)?$/iu.test(vi)) {
    return { kind: "unit-tests", instruction: "Thêm unit test luôn nhé." };
  }
  if (/^(?:nhớ )?kiểm tra (?:cả|thêm) (?:các )?trường hợp biên(?: luôn)?(?: nhé| nha)?$/iu.test(vi)) {
    return { kind: "edge-cases", instruction: "Kiểm tra cả các trường hợp biên nhé." };
  }
  const en = words.replace(/^(?:please )?(?:also )?/iu, "").replace(/(?:,? (?:too|as well))?(?:,? please)?$/iu, "");
  if (/^(?:add|include) unit tests?$/iu.test(en)) return { kind: "unit-tests", instruction: "Add unit tests too." };
  if (/^cover (?:the )?edge cases$/iu.test(en)) return { kind: "edge-cases", instruction: "Cover edge cases too." };
  return;
}

/** "To" may be a homophone of "too" or the start of a different target. Neither reading is safe to dispatch. */
export function missingVoiceAdditionTarget(text: string): boolean {
  const words = text.normalize().trim().replace(/[.!?…。]+$/u, "").trimEnd();
  const prefix = words.replace(/\s+(?:to|for|cho)$/iu, "");
  return prefix !== words && !!voiceAddition(prefix);
}

export function additiveVoiceInstruction(text: string): string | undefined {
  return voiceAddition(text)?.instruction;
}
