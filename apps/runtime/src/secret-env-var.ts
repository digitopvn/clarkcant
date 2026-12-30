/**
 * Which environment variable a secret may arrive in.
 *
 * The name is model text. It is printed inside the host's own sentence on the approval card, and it decides what the
 * command's environment says, so it has to be a plain identifier and may not be one that changes what runs: where
 * programs are found, what a program loads at start, which shell or configuration it reads, or where its traffic goes.
 */

/** Compared in upper case: Windows reads `Path` and `PATH` as one variable. */
const RESERVED: ReadonlySet<string> = new Set([
  "PATH", "HOME", "SHELL", "USER", "LOGNAME", "IFS", "ENV", "BASH_ENV", "SHELLOPTS", "BASHOPTS", "PS4", "PROMPT_COMMAND",
  "CDPATH", "GLOBIGNORE", "ZDOTDIR", "LANG", "TZ", "TERM", "CI", "TMPDIR", "TEMP", "TMP",
  "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH",
  "PSMODULEPATH",
  "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED",
  "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "PERL5LIB", "PERL5OPT", "RUBYLIB", "RUBYOPT",
  "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "MAVEN_OPTS", "GRADLE_OPTS", "DOTNET_STARTUP_HOOKS",
  "MAKEFLAGS", "GNUMAKEFLAGS", "MFLAGS", "MAKEFILES",
  "EDITOR", "VISUAL", "PAGER",
  "GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_EXEC_PATH", "GIT_DIR", "GIT_WORK_TREE",
  "GIT_EXTERNAL_DIFF", "GIT_PAGER", "GIT_EDITOR", "GIT_PROXY_COMMAND", "GIT_TEMPLATE_DIR",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE", "GIT_SSL_NO_VERIFY", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH",
  "DOCKER_HOST", "KUBECONFIG", "PIP_INDEX_URL", "PIP_EXTRA_INDEX_URL", "PIP_TRUSTED_HOST", "PIP_CONFIG_FILE",
]);

/** Whole families: the dynamic loaders, Git's and npm's configuration from the environment, locales and XDG folders. */
const RESERVED_PREFIXES = ["LD_", "DYLD_", "GIT_CONFIG", "NPM_CONFIG_", "LC_", "XDG_", "BASH_FUNC_"] as const;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;

/** Why a secret may not be put in this variable, or nothing when it may. The refused name is not repeated back. */
export function secretEnvVarRefusal(name: string): string | undefined {
  if (!IDENTIFIER.test(name)) {
    return "the environment variable for a secret must be a plain name: letters, digits and underscores, not starting with a digit";
  }
  const upper = name.toUpperCase();
  if (RESERVED.has(upper) || RESERVED_PREFIXES.some((prefix) => upper.startsWith(prefix))) {
    return `${upper} changes how a command runs, so a secret cannot be put in it; choose another variable name`;
  }
  return undefined;
}

/** The variable a secret arrives in when the request names none: its own name, as an identifier in upper case. */
export function defaultSecretEnvVar(secretRef: string): string {
  return secretRef.toUpperCase().replace(/[^A-Z0-9_]/gu, "_").replace(/^(?=[0-9])/u, "_");
}
