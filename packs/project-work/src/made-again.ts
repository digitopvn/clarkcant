/**
 * Which of the files Git ignores a tool makes again when they are gone: installed dependencies, build output and caches.
 *
 * Told by name alone, and only by names that are used for nothing else. What Git ignores is as often something a person
 * put there, such as a local environment file or a database, and that is in no diff and no other copy. So a name that is
 * not here counts as somebody's: a wrong answer then costs a question, and never their file.
 */
const FOLDERS = new Set([
  // Installed dependencies.
  "node_modules", ".pnpm-store", ".venv", "venv", "vendor", "Pods", ".bundle", ".eggs", ".tox", ".nox", ".dart_tool", ".terraform",
  // Build output.
  "dist", "build", "out", "target", "obj", "DerivedData", ".build", ".output", ".next", ".nuxt", ".svelte-kit", ".astro", ".angular", ".expo",
  ".docusaurus", "storybook-static", "coverage", ".nyc_output", "htmlcov", "playwright-report", "test-results",
  // Caches.
  ".cache", ".turbo", ".nx", ".parcel-cache", ".vite", ".gradle", ".kotlin", ".sass-cache", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
  ".ipynb_checkpoints", ".yarn/cache", ".yarn/unplugged",
]);
const FILES =
  /^(?:\.DS_Store|Thumbs\.db|\.eslintcache|\.stylelintcache|\.coverage|\.pnp\.c?js|\.pnp\.loader\.mjs|install-state\.gz|(?:npm|yarn|pnpm)-(?:debug|error)\.log.*|.+\.(?:tsbuildinfo|py[co]|o|class|egg-info))$/u;

/** `name` as Git lists it: from the top of the checkout, with `/` between folders and after one it lists as a whole. */
export function isMadeAgain(name: string): boolean {
  const parts = name.split("/").filter((part) => part !== "");
  const file = name.endsWith("/") ? undefined : parts.at(-1);
  const folders = file === undefined ? parts : parts.slice(0, -1);
  return folders.some((folder, at) => FOLDERS.has(folder) || folder.endsWith(".egg-info") || FOLDERS.has(`${folder}/${folders[at + 1] ?? ""}`)) ||
    (file !== undefined && FILES.test(file));
}
