/** File and project names sharing a prefix remain distinct, including across languages. */
export function exactProjectName(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_.-])${escaped}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, "gu");
}

export function mentionsProject(text: string, name: string): boolean {
  const word = name.normalize().toLowerCase();
  const normalized = text.normalize().toLowerCase();
  return word !== "" && normalized.includes(word) && exactProjectName(word).test(normalized);
}
