import type { CapabilityCandidate } from "@clarkcant/contracts";

import { hostText } from "../host-text.ts";
import { nodeToolCatalogue } from "../tool-catalogue.ts";

/**
 * A capability graph candidate as a person reads it on the `/capabilities` card.
 *
 * The graph's own summaries are English and written for a model or a terminal, so the card says what kind of thing a
 * row is in the person's language. What a package or a skill says about itself stays in its own words.
 */
export function capabilityRow(candidate: CapabilityCandidate, locale: "vi" | "en"): { label: string; note: string } {
  const say = (vi: string, en: string): string => (locale === "vi" ? vi : en);
  const { title, summary } = candidate;
  const origin = candidate.provenance.origin;
  // What did not come from this node also says how far it can be trusted, and a long summary never cuts that off.
  const { trust } = candidate.provenance;
  const own = candidate.source === "granted" || candidate.source === "local" || candidate.source === "runtime";
  const trusted =
    trust === "verified" && own
      ? ""
      : ` · ${
          trust === "verified"
            ? say("đã kiểm chứng", "verified")
            : trust === "publisher-claimed"
              ? say("bên cung cấp tự khai, chưa kiểm chứng", "the provider's own claim, not checked")
              : say("chưa rõ nguồn gốc, chưa kiểm chứng", "unverified")
        }`;
  const row = (note: string, label = title): { label: string; note: string } => ({
    label: label.slice(0, 300),
    note: `${note.slice(0, 500 - trusted.length)}${trusted}`,
  });
  switch (candidate.provenance.providerId) {
    case "dprov_tools": {
      const tool = nodeToolCatalogue().find((entry) => entry.name === title);
      return row(say("Có sẵn trong Clark", "Built into Clark"), hostText(locale).toolLabel(title, tool?.label ?? title));
    }
    case "dprov_registry": {
      const from = origin.startsWith("package ") ? origin.slice("package ".length) : undefined;
      return row(from === undefined ? say("Khả năng có trên máy này", "A capability on this machine") : say(`Từ gói ${from}`, `From package ${from}`));
    }
    case "dprov_packages": {
      const described = !summary.startsWith("Installed package (");
      return row(described ? `${say("Gói đã cài", "Installed package")}: ${summary}` : say("Gói đã cài, không đọc được mô tả", "Installed package; its description could not be read"));
    }
    case "dprov_mcpservers": {
      return row(say("Dịch vụ do một gói đã cài chạy", "A service run by an installed package"));
    }
    case "dprov_pi":
      return row(`${candidate.form === "skill" ? say("Kỹ năng đã cài", "Installed skill") : say("Tiện ích mở rộng đã cài", "Installed extension")}${candidate.form === "skill" ? `: ${summary}` : ""}`);
    case "dprov_projects":
      return row(say("Dự án trong thư mục được phép", "A project in an approved folder"));
    case "dprov_localclis":
      return row(say(
        "Công cụ dòng lệnh lập trình có trên máy, Clark chưa chạy thử",
        "A coding command-line tool on this machine; Clark has not run it",
      ));
    case "dprov_runtimes":
      return row(say("Trợ lý lập trình đã cài trên máy này", "A coding agent installed on this machine"));
    case "dprov_runtimeinventory": {
      const agent = origin.replace(/ inventory$/u, "");
      const kind = candidate.form === "skill" ? say("Kỹ năng", "Skill") : candidate.form === "mcp-server" ? say("Máy chủ MCP", "MCP server") : say("Tiện ích mở rộng", "Extension");
      return row(say(`${kind} của ${agent}, chỉ dùng cho việc giao cho trợ lý đó`, `${kind} of ${agent}, used only by work handed to it`));
    }
    case "dprov_peers": {
      const name = origin.replace(/^paired node /u, "");
      return row(say(`Máy đã ghép cặp ${name} cho biết chạy được`, `Paired machine ${name} says it can run this`));
    }
    case "dprov_directory": {
      const from = origin === "directory index file" ? say("tệp danh mục trên máy này", "the directory file on this machine") : origin;
      return row(`${say(`Có trong ${from}`, `Listed in ${from}`)}: ${summary}`);
    }
    default:
      return row(summary);
  }
}
