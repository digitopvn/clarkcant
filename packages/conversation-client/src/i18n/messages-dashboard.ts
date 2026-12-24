/**
 * What a dashboard can be asked to do. `messages.ts` merges both objects into the catalogs, so a key missing from one
 * language is a type error.
 */

export const MESSAGES_DASHBOARD_VI = {
  "dashboard.tools": "Công cụ của dashboard",
  "dashboard.present": "Trình chiếu",
  "dashboard.presentStop": "Dừng trình chiếu",
  "dashboard.exportCsv": "Xuất số liệu (CSV)",
  "dashboard.part": "Phần",
  "dashboard.update": "Cập nhật số liệu",
  "dashboard.updatePrompt": "Cập nhật số liệu cho dashboard “{title}” từ nguồn của nó.",
  "dashboard.updatePromptUntitled": "Cập nhật số liệu cho dashboard này từ nguồn của nó.",
} as const;

export const MESSAGES_DASHBOARD_EN: Record<keyof typeof MESSAGES_DASHBOARD_VI, string> = {
  "dashboard.tools": "Dashboard tools",
  "dashboard.present": "Present",
  "dashboard.presentStop": "Stop presenting",
  "dashboard.exportCsv": "Export figures (CSV)",
  "dashboard.part": "Part",
  "dashboard.update": "Update figures",
  "dashboard.updatePrompt": "Update the figures in the “{title}” dashboard from its source.",
  "dashboard.updatePromptUntitled": "Update the figures in this dashboard from its source.",
};
