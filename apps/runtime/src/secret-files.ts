/**
 * File names that hold keys and passwords by convention.
 *
 * The desktop app refuses to hand such a file over by accident, and a file search finds one by its name and never opens
 * it. Both use this list. The desktop keeps its own copy (`apps/desktop/src/desktop-handles.mjs`), because it loads no
 * workspace package, and `apps/runtime/test/search-files-scope.spec.ts` holds the two together.
 */
export const SECRET_FILE_NAMES: ReadonlySet<string> = new Set([
  ".netrc", ".npmrc", ".pgpass", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "credentials", "credentials.json",
]);

export const SECRET_FILE_ENDINGS: readonly string[] = [
  ".pem", ".key", ".p12", ".pfx", ".kdb", ".kdbx", ".jks", ".keystore", ".ppk", ".agilekeychain", ".opvault",
];

export function isSecretFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return SECRET_FILE_NAMES.has(lower) || lower === ".env" || lower.startsWith(".env.") || SECRET_FILE_ENDINGS.some((ending) => lower.endsWith(ending));
}
