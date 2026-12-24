import type { MessageBlock } from "@clarkcant/contracts";

import { conversationUiContext } from "../widget-semantic.ts";
import { conversationOfferedActions, createPerformWidgetActionTool, createPlaceWidgetTool } from "../widget-perform-tool.ts";
import type { FixtureModelDeps } from "./fixture-model.ts";

/**
 * Scripted turns for the document and spreadsheet editors, standing in for the model.
 *
 * Each goes through the product's own tools: `place_widget` to put the editor in the conversation and
 * `perform_widget_action` to act in it. What is written is worked out from the widget's semantic document as the host
 * read it, which is what a model would see, never from the page.
 */

const PLAN = [
  "# Kế hoạch ra mắt beta 0.9",
  "## Mục tiêu",
  "Đưa bản beta tới nhóm thử nội bộ và chốt ngày ra mắt.",
  "## Lịch trình",
  "Bản beta 0.9 sẽ được phát hành cho nhóm thử nghiệm nội bộ vào ngày 28/12 sau khi chúng ta hoàn tất toàn bộ các hạng mục kiểm thử trên cả ba nền tảng macOS, Windows và Linux. Sau đó ta thu thập phản hồi trong một tuần rồi mới quyết định ngày ra mắt.",
  "| Mốc | Ngày | Trạng thái |\n| --- | --- | --- |\n| Khoá tính năng | 24/12 | Đúng hạn |\n| Bản beta | 28/12 | Đang làm |\n| Ra mắt | 06/01 | Chưa bắt đầu |",
  "## Rủi ro",
  "- Chưa có người kiểm thử trên Windows\n- Lịch nghỉ lễ",
].join("\n\n");

export interface ArtifactDocsTurn {
  text: string;
  conversationId: string;
  messageId: string;
  emit?: Parameters<typeof createPerformWidgetActionTool>[0]["onEvent"] extends () => infer Sink ? Sink : never;
  channel?: "voice" | "chat";
  widgetTarget?: ReturnType<NonNullable<Parameters<typeof createPerformWidgetActionTool>[0]["widgetTarget"]>>;
}

interface Scripted {
  block: MessageBlock;
  text: string;
}

const plain = (content: string): Scripted => ({ text: content, block: { type: "text", format: "plain", content, streaming: false } });

export async function scriptArtifactDocs(deps: FixtureModelDeps, turn: ArtifactDocsTurn): Promise<Scripted | undefined> {
  const said = turn.text.trim().toLocaleLowerCase("vi");
  if (said === "đặt tài liệu mẫu" || said === "place sample document") {
    const tool = createPlaceWidgetTool({ services: deps.services, conversationId: turn.conversationId, messageId: () => turn.messageId });
    const answer = await tool.execute({
      action: "place",
      widgetId: "com.clarkcant.reference.text-editor.document@1",
      props: { title: "Kế hoạch ra mắt beta 0.9", locale: said.startsWith("place") ? "en" : "vi", markdown: PLAN },
    });
    const block = (answer as { hostBlocks?: Record<string, unknown>[] }).hostBlocks?.[0];
    const text = `Fixture: tui gọi place_widget (không phải model thật). ${answer.text}`;
    // SAFETY: the surface block `placeWidget` built from the snapshot it captured; the node validates it before storing.
    return block === undefined ? plain(text) : { text, block: block as unknown as MessageBlock };
  }

  const wanted =
    said === "rút gọn đoạn này" || said === "shorten this paragraph"
      ? "rewrite"
      : said === "bình luận đoạn này" || said === "comment on this paragraph"
        ? "comment"
        : said === "điền cột này" || said === "fill this column"
          ? "fill"
          : undefined;
  if (wanted === undefined) return undefined;

  const services = deps.services();
  const target = conversationOfferedActions(services, turn.conversationId).find((entry) => entry.action === wanted);
  if (target === undefined) return plain("Fixture: no widget in this conversation offers that action.");
  const values = conversationUiContext(services.conductor, turn.conversationId).find((entry) => entry.doc.instanceId === target.instanceId)?.doc
    .values;
  const input = values === undefined ? undefined : inputFor(wanted, values);
  if (input === undefined) return plain("Fixture: the host read nothing from the widget to work on.");

  const tool = createPerformWidgetActionTool({
    services: deps.services,
    widgetTarget: () => turn.widgetTarget,
    conversationId: turn.conversationId,
    onEvent: () => turn.emit,
    channel: () => turn.channel ?? "chat",
    origin: () => undefined,
  });
  const answer = await tool.execute({ action: "perform", actionBindingId: target.actionBindingId, input });
  return plain(`Fixture: tui gọi perform_widget_action (không phải model thật). ${answer.text}`);
}

function inputFor(action: "rewrite" | "comment" | "fill", values: Record<string, unknown>): Record<string, unknown> | undefined {
  if (action === "fill") {
    const column = /^([A-Z]+)\d+$/u.exec(String(values.activeCell ?? ""))?.[1];
    if (column === undefined) return undefined;
    // A column of costs worked out from a sheet of prices, when there is one; else the column to its left doubled.
    const prices = Array.isArray(values.sheets) ? values.sheets.map(String).find((entry) => /^(Giá|Prices)(?=[ (])/u.test(entry)) : undefined;
    const sheet = prices === undefined ? undefined : /^(Giá|Prices)/u.exec(prices)?.[1];
    return { range: column, formula: sheet === undefined ? "=ROUND(B2*2,2)" : `=ROUND(B2*${sheet}!B2,2)` };
  }
  const block = values.currentBlock;
  const hash = values.currentHash;
  if (typeof block !== "string" || typeof hash !== "string") return undefined;
  if (action === "comment") return { block, hash, text: "Mốc này chưa có người kiểm thử trên Windows." };
  const passage = [1, 2, 3, 4, 5]
    .map((part) => String(values[`text${String(part)}`] ?? ""))
    .join(" ")
    .trim();
  const first = /^.*?[.!?](?=\s|$)/u.exec(passage)?.[0] ?? passage;
  return { block, hash, text: `${first.replace(/ sẽ được phát hành cho nhóm thử nghiệm nội bộ vào ngày/u, " đến nhóm thử nội bộ ngày")}` };
}
