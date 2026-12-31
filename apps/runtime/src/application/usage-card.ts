/**
 * `/usage`: what this conversation's model session has used, and the subscription limits the providers reported.
 *
 * Every figure is read through the miniapp status contract (`ReportedValue`), so an absent one says why it is absent
 * instead of reading as zero, and staleness is decided here, on the clock that stamped the figure.
 */
import { type CommandCard, type ReportedValue, type ValueSource, readReportedValue } from "@clarkcant/contracts";
import type { ProviderBilling, WorkerUsage } from "@clarkcant/pi-adapter";
import { type Database, latestMessagesContaining } from "@clarkcant/storage";

import {
  FIVE_HOUR_MINUTES,
  LIMIT_SOURCES,
  LIMIT_STALE_AFTER_MS,
  type LimitFailure,
  type LimitWindow,
  type ProviderLimits,
  WEEKLY_MINUTES,
} from "../provider-limits.ts";

/** What the running model turn can say about usage. Absent on a node that runs no model. */
export interface UsagePort {
  /** The conversation's live model session, when it has one. */
  session(conversationId: string): { usage: WorkerUsage; turns: number; model: string } | undefined;
  limits(providerId: string): ProviderLimits | undefined;
  reportingProviders(): string[];
  billing(): Promise<readonly ProviderBilling[]>;
}

type Row = CommandCard["rows"][number];
type Locale = "vi" | "en";

interface SessionFigures {
  usage: { [K in keyof WorkerUsage]?: WorkerUsage[K] | undefined };
  turns?: number;
  asOf: string;
  /** Read from the running session now, or from the last reply that recorded figures. */
  live: boolean;
  model?: string;
}

/** The figures the newest recorded reply carried, for a conversation whose model session is gone (a restart, say). */
function recordedFigures(db: Database, conversationId: string): SessionFigures | undefined {
  const messages = latestMessagesContaining(db, conversationId, '"metrics"', 500);
  for (const message of messages.reverse()) {
    for (const block of [...message.blocks].reverse()) {
      if (block.type === "system-card" && block.metrics !== undefined) {
        return { usage: block.metrics, asOf: block.updatedAt, live: false };
      }
    }
  }
  return undefined;
}

export async function usageCardBody(input: {
  db: Database;
  conversationId: string;
  port: UsagePort | undefined;
  locale: Locale;
  at: string;
}): Promise<{ text: string; title: string; detail: string; rows: Row[] }> {
  const { db, conversationId, port, locale, at } = input;
  const say = (vi: string, en: string): string => (locale === "vi" ? vi : en);
  const nowMs = Date.parse(at);
  const tag = locale === "vi" ? "vi-VN" : "en-US";
  const time = (value: string | number): string =>
    new Intl.DateTimeFormat(tag, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(new Date(value));
  const count = (value: number): string => new Intl.NumberFormat(tag, { maximumFractionDigits: 0 }).format(value);

  const live = port?.session(conversationId);
  const figures: SessionFigures | undefined =
    live !== undefined && live.turns > 0
      ? { usage: live.usage, turns: live.turns, asOf: at, live: true, model: live.model }
      : recordedFigures(db, conversationId);

  const piSource: ValueSource = { label: say("phiên model trên node này", "the model session on this node"), authority: "official" };
  const estimate: ValueSource = { label: say("ước tính của Pi", "Pi's estimate"), authority: "inferred" };
  const sessionValue = (value: number | undefined, source: ValueSource = piSource): ReportedValue =>
    figures === undefined || value === undefined
      ? { state: "unknown" }
      : { state: "reported", value, source, asOf: figures.asOf };

  // A session whose counts are all zero got no usage from the provider; zero would be a claim nobody made.
  const usage = figures?.usage ?? {};
  const counted = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) > 0;
  const cached = (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) > 0;

  const sessionRow = (rowId: string, name: string, value: ReportedValue, format: (value: number) => string, note?: string): Row => {
    const read = readReportedValue(value, nowMs);
    return {
      rowId,
      label: `${name}: ${read.kind === "value" ? format(read.value) : say("chưa rõ", "unknown")}`,
      ...(note === undefined || read.kind !== "value" ? {} : { note }),
      actions: [],
    };
  };
  const inferredNote = say("Ước tính, không phải số đo hay hóa đơn.", "An estimate, not a measurement or a bill.");

  const rows: Row[] = [
    sessionRow("input", say("Token vào", "Input tokens"), sessionValue(counted ? usage.inputTokens : undefined), count),
    sessionRow("output", say("Token ra", "Output tokens"), sessionValue(counted ? usage.outputTokens : undefined), count),
    sessionRow("cache-read", say("Đọc từ cache", "Cache read tokens"), sessionValue(cached ? usage.cacheReadTokens : undefined), count),
    sessionRow("cache-write", say("Ghi vào cache", "Cache write tokens"), sessionValue(cached ? usage.cacheWriteTokens : undefined), count),
    sessionRow(
      "cost",
      say("Chi phí ước tính", "Estimated cost"),
      sessionValue(usage.costUsd !== undefined && usage.costUsd > 0 ? usage.costUsd : undefined, estimate),
      (value) => `$${value.toFixed(4)}`,
      say(
        "Ước tính theo bảng giá của Pi, không phải hóa đơn. Đăng nhập bằng gói thuê bao thì không bị tính tiền theo token.",
        "Estimated from Pi's price list, not a bill. A subscription sign-in is not charged per token.",
      ),
    ),
    sessionRow(
      "context",
      say("Ngữ cảnh đang dùng", "Context in use"),
      sessionValue(usage.contextTokens, estimate),
      (value) => (usage.contextWindow === undefined ? count(value) : `${count(value)} / ${count(usage.contextWindow)} token`),
      inferredNote,
    ),
    sessionRow("turns", say("Lượt đã trả lời trong phiên", "Turns answered in this session"), sessionValue(figures?.turns), count),
  ];

  let billing: readonly ProviderBilling[] = [];
  let billingFailed = false;
  try {
    billing = (await port?.billing()) ?? [];
  } catch {
    billingFailed = true;
  }
  const providers = new Map(billing.map((entry) => [entry.providerId, entry]));
  // The sign-in list could not be read: what the providers already reported is still shown.
  if (billingFailed) {
    for (const providerId of port?.reportingProviders() ?? []) providers.set(providerId, { providerId, name: providerId, billing: "subscription" });
  }

  const badge = (text: string, tone: "warning" | "danger" | "neutral"): Row["badge"] => ({ text, tone });
  const failureWords = (failure: LimitFailure): string => {
    const when = time(failure.atMs);
    if (failure.kind === "auth") {
      return say(
        `Nhà cung cấp từ chối đăng nhập (${failure.status}) lúc ${when}. Đăng nhập lại bằng /login.`,
        `The provider refused the sign-in (${failure.status}) at ${when}. Sign in again with /login.`,
      );
    }
    if (failure.kind === "rate-limited") {
      const retry = failure.retryAtMs === undefined ? "" : say(` Thử lại sau ${time(failure.retryAtMs)}.`, ` Retry after ${time(failure.retryAtMs)}.`);
      return say(`Bị giới hạn tốc độ lúc ${when}.`, `Rate limited at ${when}.`) + retry;
    }
    return say(`Nhà cung cấp báo lỗi ${failure.status} lúc ${when}.`, `The provider answered with error ${failure.status} at ${when}.`);
  };
  const failureBadge = (failure: LimitFailure): Row["badge"] =>
    badge(
      failure.kind === "auth"
        ? say("đăng nhập bị từ chối", "sign-in refused")
        : failure.kind === "rate-limited"
          ? say("bị giới hạn", "rate limited")
          : say("lỗi", "failed"),
      "danger",
    );

  const windowName = (minutes: number | undefined): string =>
    minutes === FIVE_HOUR_MINUTES
      ? say("Giới hạn 5 giờ", "5-hour limit")
      : minutes === WEEKLY_MINUTES
        ? say("Giới hạn tuần", "Weekly limit")
        : minutes === undefined
          ? say("Giới hạn (không rõ khoảng)", "Limit (window not stated)")
          : say(`Giới hạn ${minutes} phút`, `${minutes}-minute limit`);

  const windowRow = (provider: ProviderBilling, minutes: number | undefined, window: LimitWindow | undefined, failure?: LimitFailure): Row => {
    const rowId = `${provider.providerId}:${minutes ?? "unstated"}`.slice(0, 160);
    const name = `${provider.name} · ${windowName(minutes)}`;
    if (window === undefined) {
      return {
        rowId,
        label: `${name}: ${failure === undefined ? say("chưa rõ", "unknown") : say("không đọc được", "unavailable")}`.slice(0, 300),
        note: failure === undefined ? say("Nhà cung cấp chưa báo số này kể từ khi node khởi động.", "The provider has not reported this since the node started.") : failureWords(failure),
        ...(failure === undefined ? {} : { badge: failureBadge(failure) }),
        actions: [],
      };
    }
    const source = LIMIT_SOURCES[provider.providerId] ?? provider.providerId;
    const read = readReportedValue(
      {
        state: "reported",
        value: window.usedPercent,
        source: { label: source, authority: "official" },
        asOf: new Date(window.observedAtMs).toISOString(),
        staleAfterMs: LIMIT_STALE_AFTER_MS,
      },
      nowMs,
    );
    const reset = window.resetsAtMs !== undefined && window.resetsAtMs <= nowMs;
    const stale = reset || (read.kind === "value" && read.stale);
    const percent = new Intl.NumberFormat(tag, { maximumFractionDigits: 1 }).format(window.usedPercent);
    const resets =
      window.resetsAtMs === undefined
        ? say("Không báo giờ đặt lại", "No reset time reported")
        : reset
          ? say(`Đã đặt lại lúc ${time(window.resetsAtMs)}, sau lần báo này`, `Reset at ${time(window.resetsAtMs)}, after this reading`)
          : say(`Đặt lại lúc ${time(window.resetsAtMs)}`, `Resets ${time(window.resetsAtMs)}`);
    const note = [
      say("Hạn mức gói thuê bao, tính cho cả tài khoản", "Subscription allowance, for the whole account"),
      resets,
      say(`Cập nhật ${time(window.observedAtMs)}`, `Updated ${time(window.observedAtMs)}`),
      say(`Nguồn: ${source}`, `Source: ${source}`),
      ...(failure === undefined ? [] : [failureWords(failure)]),
    ].join(" · ");
    return {
      rowId,
      label: `${name}: ${say(`đã dùng ${percent}%`, `${percent}% used`)}`.slice(0, 300),
      note: note.slice(0, 500),
      ...(failure !== undefined ? { badge: failureBadge(failure) } : stale ? { badge: badge(say("số cũ", "stale"), "warning") } : {}),
      actions: [],
    };
  };

  for (const provider of [...providers.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const supported = provider.providerId in LIMIT_SOURCES;
    const held = port?.limits(provider.providerId);
    if (provider.billing === "api" || !supported) {
      const failure = held?.failure;
      rows.push({
        rowId: provider.providerId.slice(0, 160),
        label: `${provider.name}: ${say("không có giới hạn 5 giờ hay tuần", "no 5-hour or weekly limit")}`.slice(0, 300),
        note: [
          provider.billing === "api"
            ? say("Không phải đăng nhập gói thuê bao: nếu có phí thì nhà cung cấp tính theo mức dùng API.", "Not a subscription sign-in: any charge is the provider's usage-based API billing.")
            : say("Nhà cung cấp này không báo giới hạn gói thuê bao cho Clark.", "This provider does not report subscription limits to Clark."),
          ...(failure === undefined ? [] : [failureWords(failure)]),
        ].join(" · ").slice(0, 500),
        ...(failure === undefined ? {} : { badge: failureBadge(failure) }),
        actions: [],
      });
      continue;
    }
    const windows = held?.windows ?? [];
    for (const minutes of [FIVE_HOUR_MINUTES, WEEKLY_MINUTES]) {
      rows.push(windowRow(provider, minutes, windows.find((entry) => entry.minutes === minutes), held?.failure));
    }
    for (const window of windows) {
      if (window.minutes !== FIVE_HOUR_MINUTES && window.minutes !== WEEKLY_MINUTES) rows.push(windowRow(provider, window.minutes, window, held?.failure));
    }
  }

  if (providers.size === 0) {
    rows.push({
      rowId: "providers",
      label: say("Giới hạn nhà cung cấp: không đọc được", "Provider limits: unavailable"),
      note:
        port === undefined
          ? say("Node này không chạy model nào.", "This node runs no model.")
          : billingFailed
            ? say("Không đọc được danh sách đăng nhập. Gõ /usage để thử lại.", "The sign-in list could not be read. Type /usage to try again.")
            : say("Chưa đăng nhập nhà cung cấp nào. Dùng /login.", "No provider is signed in. Use /login."),
      actions: [],
    });
  }

  const session =
    figures === undefined
      ? say("Chưa có số liệu phiên: chưa có câu trả lời nào ghi lại mức dùng.", "No session figures yet: no reply has recorded any usage.")
      : figures.live
        ? say(
            `Số liệu phiên model hiện tại${figures.model === undefined ? "" : ` (${figures.model})`}, đọc lúc ${time(figures.asOf)}. Không gồm việc chạy nền.`,
            `Figures of the current model session${figures.model === undefined ? "" : ` (${figures.model})`}, read ${time(figures.asOf)}. Background work is not included.`,
          )
        : say(
            `Số liệu ghi ở câu trả lời gần nhất, lúc ${time(figures.asOf)}. Không gồm việc chạy nền.`,
            `Figures recorded with the last reply, at ${time(figures.asOf)}. Background work is not included.`,
          );

  return {
    text: say(
      "Mức dùng của cuộc trò chuyện này và giới hạn mà nhà cung cấp đã báo. Gõ /usage lại để đọc số mới.",
      "This conversation's usage and the limits the providers reported. Type /usage again for a fresh reading.",
    ),
    title: say("Mức dùng", "Usage"),
    detail: session,
    rows: rows.slice(0, 60),
  };
}
