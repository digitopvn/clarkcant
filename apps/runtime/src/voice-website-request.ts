import type { ModelTurnInput } from "@clarkcant/core";

type Revision = ReturnType<NonNullable<ModelTurnInput["voiceRevision"]>>;

function words(raw: string): string {
  return raw.normalize().trim().replace(/\s+/gu, " ").replace(/[.!…。]+$/u, "")
    .replace(/^(?:hey )?clark(?: ơi)?[, ]+/iu, "");
}

// A correction fills one destination slot. Do not turn a second instruction,
// a file path or an incomplete URL into a host-generated command.
function destination(raw: string): string | undefined {
  const value = raw.replace(/(?: lên)? (?:đi|nhé|nha|giúp (?:mình|tôi|tui)|giùm (?:mình|tôi|tui)|please|instead)$/iu, "")
    .replace(/ (?:lên|website)$/iu, "").trim();
  if (value.length > 100 || !/^[\p{L}\p{N}][\p{L}\p{N}-]*(?:[. ][\p{L}\p{N}][\p{L}\p{N}-]*){0,5}$/u.test(value)) return;
  if (/(?:^| )(?:và|rồi|thêm|cũng|nữa|không|hủy|dừng|đừng|thôi|mở|and|then|also|too|cancel|stop|not|open|instead|website|please|đi|nhé)(?: |$)/iu.test(value)) return;
  return value;
}

// Only a whole service name in a single open request is a shortcut. Never guess
// a TLD, use a search result or infer a site from an assistant's suggestion.
const homepages = new Map([
  "www.google.com", "www.facebook.com", "github.com", "www.youtube.com",
  "www.wikipedia.org", "www.linkedin.com", "www.instagram.com", "www.reddit.com",
  "www.microsoft.com", "www.bing.com", "www.apple.com", "gitlab.com",
].flatMap((host) => {
  const bare = host.replace(/^www\./u, "");
  // Its own address names a site as surely as its name does.
  return [bare.split(".")[0]!, bare, host].map((name) => [name, "https://" + host + "/"] as const);
}));

export function knownHomepage(target: string): string | undefined {
  return homepages.get(target.toLowerCase());
}

/** Whether an address is one the host itself would give, character for character. */
export function isKnownHomepageAddress(address: string): boolean {
  return [...homepages.values()].includes(address);
}

// Spoken Vietnamese can omit “mở”. Require a direction as well as the
// website noun in that case. A topic or an unfamiliar name is not a launch.
function shortHomepage(text: string): string | undefined {
  const shorthand = /^(?:website|web|trang web),? (\S+) (?:lên(?: đi| nhé| nha)?|đi|(?:giúp|giùm|cho) (?:mình|tôi|tui)(?: nhé| nha)?)$/iu.exec(text);
  const directed = /^(?:vào|truy cập|mở (?:giúp|giùm|cho) (?:mình|tôi|tui)) (?:(?:trang web|website|web) )?(.+)$/iu.exec(text);
  const name = shorthand?.[1] ?? (directed && destination(directed[1]!));
  return name && knownHomepage(name) ? name : undefined;
}

export function websiteDestination(raw: string): string | undefined {
  const text = words(raw);
  const match = /^(?:(?:hãy |giúp (?:mình|tôi|tui) )?mở (?:trang web|trang mạng|website|web|trang)|(?:please )?(?:open|visit) (?:the )?(?:website|site)(?: for)?) (.+)$/iu.exec(text);
  if (match) return destination(match[1]!);
  const short = shortHomepage(text);
  if (short) return short;
  const plain = /^(?:mở|(?:please )?(?:open|visit)) (.+)$/iu.exec(text)?.[1];
  if (!plain) return;
  const name = destination(plain);
  return name && (name.includes(".") || / website$/iu.test(plain) || knownHomepage(name)) ? name : undefined;
}

/** undefined is unrelated speech. An empty destination is a correction that cannot safely be applied. */
export function websiteCorrection(raw: string): string | undefined {
  const match = /^(?:(?:à|ờ|ừ|ơ)[ ,]+không|không phải|ý (?:mình|tôi|tui|anh) là|đổi (?:sang|thành)|(?:oh[ ,]+)?no|actually|i meant|switch to)(?:[,.! ]+|$)(.*)$/iu.exec(words(raw));
  if (!match) return;
  const next = match[1]!.replace(/^(?:mở |open |(?:hãy )?đổi (?:sang|thành) |(?:mình|tôi|tui|anh) (?:muốn|chọn) )/iu, "")
    .replace(/^(?:trang web|website|web|trang|the website) /iu, "");
  // A withdrawal after a correction cue is not another website name.
  if (/^(?:please |just |thôi |cứ )?(?:never ?mind|forget (?:it|that)|scratch that|wait|hold on|skip|leave it|nothing|don['’]?t|bỏ qua|bỏ đi|bỏ luôn|khoan|đợi|chờ|từ từ|khỏi|ngừng|bỏ|hủy|huỷ)(?:[ ,.!?]|$)/iu.test(next)) return "";
  return destination(next) ?? "";
}

// These host lookups can inform a destination without acting on it. Unknown tools
// remain effectful, including extensions that describe themselves as read-only.
const LOOKUPS = new Set(["find_project", "find_runtime", "read_context", "search_history", "inspect_ui", "list_work"]);

// A replacement narrows an existing request. It never grants permission to run
// a command. Match a single ordinary browser launch, never shell chains or scripts.
function launchAddress(command: string): string | undefined {
  const line = command.trim()
    .replace(/^(?:powershell|pwsh)(?:\.exe)? (?:-NoProfile )?-(?:Command|c) "([^"]+)"$/iu, "$1")
    .replace(/^cmd(?:\.exe)? \/c /iu, "");
  const single = /^(?:start(?: "")?|Start-Process(?: -FilePath)?|open|xdg-open)\s+(["']?)(https:\/\/[a-z0-9.-]+\/?)\1$/iu;
  return single.exec(line)?.[2];
}

export function matchesDestination(target: string, name: string, params: Record<string, unknown>): boolean {
  const key = target.toLowerCase().replace(/^www\./u, "");
  if (name === "ask_user_question" || name === "ask_user") return true;
  if (name === "run_command" && (params.secretRef || params.secretEnvVar)) return false;
  const address = name === "run_command" && typeof params.command === "string" ? launchAddress(params.command)
    : name === "open_homepage" ? params.address
    : name === "start_browser_task" && Array.isArray(params.urls) && params.urls.length === 1 ? params.urls[0]
    : undefined;
  if (typeof address !== "string") return false;
  const host = /^https:\/\/(?:www\.)?([a-z0-9.-]+)\/?$/iu.exec(address)?.[1]?.toLowerCase();
  if (!host) return false;
  const homepage = knownHomepage(target);
  if (homepage) return host === new URL(homepage).hostname.replace(/^www\./u, "");
  if (key.includes(".")) return host === key;
  const [label, suffix, extra] = host.split(".");
  return extra === undefined && !!suffix && /^[a-z]{2,}$/u.test(suffix) && label === key.replaceAll(" ", "");
}

/**
 * One voice request, only until its first effect. The new destination is installed
 * before the old provider is interrupted. Its successor still goes through Pi
 * and the same permission checks. No external action is issued from this class.
 */
export class VoiceWebsiteRequest {
  #attempt: Revision;
  #controller = new AbortController();
  #sent = false;
  #mismatch = false;
  #hold: { wait: Promise<void>; settle: () => void; timeout: NodeJS.Timeout } | undefined;
  #destination: string;

  constructor(text: string, target: string) {
    this.#destination = target;
    this.#attempt = this.#snapshot(text);
  }

  current = (): Revision => this.#attempt;
  get dispatched(): boolean { return this.#sent; }
  get refused(): boolean { return this.#mismatch; }
  get held(): boolean { return !!this.#hold; }

  #snapshot(text: string, corrected = false): Revision {
    const { signal } = this.#controller;
    const claim = (name?: string, params?: Record<string, unknown>): boolean | Promise<boolean> => {
      if (signal.aborted || this.#mismatch) return false;
      if (this.#hold) return this.#hold.wait.then(() => claim(name, params));
      if (name && LOOKUPS.has(name)) return true;
      if (this.#sent) return false;
      if ((corrected || knownHomepage(this.#destination)) && name && !matchesDestination(this.#destination, name, params ?? {})) {
        this.#mismatch = true;
        return false;
      }
      this.#sent = true;
      return true;
    };
    return { text, websiteTarget: this.#destination, signal, beforeTool: claim, dispatched: () => this.#sent };
  }

  /** Speech can begin before there is any text to classify. Never release an unfinished correction on timeout. */
  hold(onExpired: () => void): void {
    if (this.#sent || this.#hold || this.#controller.signal.aborted) return;
    let settle!: () => void;
    const wait = new Promise<void>((resolve) => { settle = resolve; });
    const timeout = setTimeout(() => {
      this.cancel();
      onExpired();
    }, 12_000);
    timeout.unref();
    this.#hold = { wait, settle, timeout };
  }

  resume(): void {
    if (!this.#hold) return;
    clearTimeout(this.#hold.timeout);
    this.#hold.settle();
    this.#hold = undefined;
  }

  cancel(): void {
    if (!this.#sent) this.#controller.abort();
    this.resume();
  }

  replace(target: string, english: boolean): boolean {
    if (!this.#hold || this.#sent || this.#controller.signal.aborted || !target) return false;
    if (this.#destination !== target) {
      const previous = this.#controller;
      this.#controller = new AbortController();
      this.#destination = target;
      this.#attempt = this.#snapshot(english
        ? "Open only the website for " + target + " in the default browser. This replaces the previous destination."
        : "Chỉ mở trang web " + target + " trong trình duyệt mặc định. Đích này thay thế đích trước.", true);
      previous.abort();
    }
    this.resume();
    return true;
  }
}
