/**
 * Whether a typed sentence asks to pin what Clark last showed: the words on the button under it, typed.
 *
 * A whole sentence only, so "ghim ảnh 2" stays the tray's and "pin this to the fridge" stays a message. Written words
 * are compared as they are, with marks or with none: "ghìm" is another word.
 */

const ASKS = /^(?:(?:hãy|hay|please) )?(?:(?:ghim|ghim lại|ghim lai|ghim nó|ghim no|ghim nó lại|ghim no lai|ghim cái này|ghim cai nay|ghim cái này lại|ghim cai nay lai|ghim cái đó|ghim cai do)(?: (?:đi|di|nhé|nhe|nha|giúp tui|giup tui|giúp tôi|giup toi|giúp mình|giup minh))?|(?:pin|pin it|pin this|pin that)(?: please)?)$/u;

export function asksToPinWhatWasShown(text: string): boolean {
  if (text.length > 60) return false;
  const said = text.normalize("NFC").toLowerCase().replace(/[.!…]+$/u, "").replace(/\s+/gu, " ").trim();
  return ASKS.test(said);
}
