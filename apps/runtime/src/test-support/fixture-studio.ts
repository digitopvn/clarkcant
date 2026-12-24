import type { MessageBlock } from "@clarkcant/contracts";

import { conversationOfferedActions, createPerformWidgetActionTool, createPlaceWidgetTool } from "../widget-perform-tool.ts";
import type { ArtifactDocsTurn } from "./fixture-artifact-docs.ts";
import type { FixtureModelDeps } from "./fixture-model.ts";

/**
 * Scripted turns for the design canvas and the slide deck, standing in for the model. Each goes through the product's
 * own tools, as the document and spreadsheet ones do.
 */

const OUTLINE = [
  "# Orb Stage",
  "Nói trước, gõ khi cần",
  "",
  "## Vì sao",
  "- Một không gian làm việc",
  "- Chat chỉ là một cách nhìn",
  "",
  "## Người dùng nói",
  "> Mở ra là làm được ngay",
].join("\n");

const phone = (name: string, fill: string, heading: string, action: string) => ({
  name,
  fill,
  layers: [
    { type: "ellipse", x: 140, y: 120, w: 110, h: 110, fill: "#8e6cff" },
    { type: "text", x: 24, y: 300, w: 342, h: 36, text: heading, size: 26, weight: 700 },
    { type: "rect", x: 24, y: 352, w: 300, h: 10, fill: "#1b1f2a" },
    { type: "button", x: 24, y: 748, w: 342, h: 56, text: action },
  ],
});

const DARKER = [
  { type: "text", x: 24, y: 96, w: 342, h: 36, text: "Chọn giọng nói", size: 26, weight: 700 },
  { type: "rect", x: 24, y: 160, w: 342, h: 72, fill: "#1b1f2a", radius: 16 },
  { type: "button", x: 24, y: 724, w: 342, h: 80, text: "Tiếp tục" },
];

const plain = (content: string): { text: string; block: MessageBlock } => ({
  text: content,
  block: { type: "text", format: "plain", content, streaming: false },
});

export async function scriptStudio(deps: FixtureModelDeps, turn: ArtifactDocsTurn): Promise<{ text: string; block: MessageBlock } | undefined> {
  const said = turn.text.trim().toLocaleLowerCase("vi");

  const place = async (widgetId: string, props: Record<string, unknown>) => {
    const tool = createPlaceWidgetTool({ services: deps.services, conversationId: turn.conversationId, messageId: () => turn.messageId });
    const answer = await tool.execute({ action: "place", widgetId, props });
    const block = (answer as { hostBlocks?: Record<string, unknown>[] }).hostBlocks?.[0];
    const text = `Fixture: tui gọi place_widget (không phải model thật). ${answer.text}`;
    // SAFETY: the surface block `placeWidget` built from the snapshot it captured; the node validates it before storing.
    return block === undefined ? plain(text) : { text, block: block as unknown as MessageBlock };
  };

  const perform = async (action: string, inputs: readonly Record<string, unknown>[]) => {
    const target = conversationOfferedActions(deps.services(), turn.conversationId).filter((entry) => entry.action === action).pop();
    if (target === undefined) return plain("Fixture: no widget in this conversation offers that action.");
    const tool = createPerformWidgetActionTool({
      services: deps.services,
      widgetTarget: () => turn.widgetTarget,
      conversationId: turn.conversationId,
      onEvent: () => turn.emit,
      channel: () => turn.channel ?? "chat",
      origin: () => undefined,
    });
    const answers: string[] = [];
    for (const input of inputs) answers.push((await tool.execute({ action: "perform", actionBindingId: target.actionBindingId, input })).text);
    return plain(`Fixture: tui gọi perform_widget_action (không phải model thật). ${answers.join(" ")}`);
  };

  if (said === "vẽ canvas mẫu" || said === "draw sample canvas") {
    return place("com.clarkcant.reference.studio.design@1", {
      title: "Onboarding · mobile",
      locale: said.startsWith("draw") ? "en" : "vi",
      frames: [
        phone("Màn chào", "#0b0e14", "Chào bạn, mình là Clark", "Bắt đầu"),
        phone("Chọn giọng", "#1b1f2a", "Chọn giọng nói", "Tiếp tục"),
        phone("Sẵn sàng", "#0b0e14", "Mọi thứ đã sẵn sàng", "Bắt đầu làm việc"),
      ],
    });
  }
  // Two calls on purpose: the variant is announced with three layers and two arrive, so what is shown is the real count.
  if (said === "vẽ biến thể tối hơn" || said === "draw a darker variant") {
    return perform("add-variant", [{ frame: "Chọn giọng", fill: "#0b0e14", total: 3, layers: DARKER.slice(0, 2) }]);
  }
  if (said === "vẽ nốt biến thể" || said === "finish the variant") {
    return perform("draw-layers", [{ frame: "Chọn giọng", layers: DARKER.slice(2) }]);
  }
  if (said === "ghim bình luận mẫu" || said === "pin a sample comment") {
    return perform("comment", [{ frame: "Màn chào", text: "Nút này nên cao hơn một chút.", x: 370, y: 740 }]);
  }
  if (said === "soạn slide mẫu" || said === "write sample slides") {
    return place("com.clarkcant.reference.studio.slides@1", { title: "Ra mắt Orb Stage", locale: said.startsWith("write") ? "en" : "vi", outline: OUTLINE });
  }
  if (said === "thêm slide mẫu" || said === "add a sample slide") {
    return perform("add-slide", [{ title: "Bước tiếp theo", body: "Đo thời gian đến việc đầu tiên\nHỏi năm người dùng", after: "2" }]);
  }
  return undefined;
}
