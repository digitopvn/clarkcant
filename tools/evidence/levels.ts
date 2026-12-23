/**
 * How strong a piece of evidence is, weakest first. The levels are kept apart everywhere: a green fixture never stands
 * in for a real browser, a real service, a device or a person.
 */
export const LEVELS = ["fixture", "chromium", "provider", "device", "people"] as const;
export type Level = (typeof LEVELS)[number];

export const LEVEL_WORDS: Record<Level, { name: string; means: string }> = {
  fixture: { name: "Fixtures", means: "The real node code with a scripted model, voice, service or coding agent." },
  chromium: { name: "Real browser", means: "Chromium driving the built page against a real node. The model and services are still scripted." },
  provider: { name: "Real service", means: "A real voice, model, image or coding agent account. It can cost money." },
  device: { name: "Real device", means: "A real Windows PC, Mac, phone, tablet, second host or pair of monitors." },
  people: { name: "People", means: "People doing the task, watched by the owner." },
};

export function isLevel(value: unknown): value is Level {
  return LEVELS.some((level) => level === value);
}
