import { ISOLATION_QUESTION_DIGEST } from "@clarkcant/contracts";
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StandingAnswerButton } from "../src/approval-standing.tsx";
import { ApprovalCardBlock, type BlockActions } from "../src/blocks.tsx";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";

/**
 * What an approval card lets the person answer, beyond yes and no: the standing answer about a computer that cannot
 * isolate a command, which the host offers by the digest it writes and nothing in the card's own words can add.
 */

const HASH = "ab12".repeat(16);
const OFFERS = `${ISOLATION_QUESTION_DIGEST}conv_1:${HASH}`;
const actions: BlockActions = { onApprovalDecide: () => undefined };

function drawn(locale: "vi" | "en", change: Record<string, unknown> = {}): string {
  const t = (key: MessageKey) => CATALOGS[locale][key];
  const card = createElement(ApprovalCardBlock, {
    actions,
    block: {
      type: "approval-card", owner: "host", approvalId: "appr_1", operationDescription: "Run it", operationDigest: OFFERS,
      effectCategory: "local-write", decision: "pending", payload: JSON.stringify({ command: "npm test", cwd: "/work/atlas" }), ...change,
    },
  });
  return renderToStaticMarkup(createElement(LocaleProvider, { value: { locale, setLocale: () => undefined, t }, children: card }));
}

describe("the standing answer on an approval card", () => {
  it("is offered beside yes and no, with what it changes and where to undo it, in both languages", () => {
    for (const locale of ["vi", "en"] as const) {
      const html = drawn(locale);
      expect(html).toContain('data-approve-standing="unisolated-commands"');
      expect(html).toContain(CATALOGS[locale]["blocks.approval.standing.unisolated"]);
      expect(html).toContain('data-approval-standing-note="true"');
      expect(html).toContain('data-approve="appr_1"');
      expect(html).toContain('data-deny="appr_1"');
      // The card still shows which command it is about.
      expect(html).toContain(HASH.slice(0, 20));
    }
    expect(drawn("en")).toContain("Settings → Control");
    expect(drawn("vi")).toContain("Cài đặt → Kiểm soát");
  });

  it("is not there on any other approval, whatever its words say, nor once the card is decided", () => {
    const others = [
      { operationDigest: `sha256:${HASH}` },
      { operationDigest: `sha256:${HASH}`, operationDescription: OFFERS, payload: OFFERS },
      { decision: "granted" },
      { decision: "expired" },
      { owner: "model" },
    ];
    for (const change of others) expect(drawn("en", change)).not.toContain("standing");
  });

  it("answers with the offer it was drawn for", () => {
    const given: string[] = [];
    const clicks: (() => void)[] = [];
    const collect = (node: ReactNode): void => {
      Children.forEach(node, (child) => {
        if (!isValidElement(child)) return;
        const { onClick, children } = child.props as { onClick?: () => void; children?: ReactNode };
        if (onClick !== undefined) clicks.push(onClick);
        collect(children);
      });
    };
    const Probe = (): ReactElement | null => {
      const button = StandingAnswerButton({ digest: OFFERS, disabled: false, onAnswer: (standing) => given.push(standing) });
      collect(button);
      return button;
    };
    renderToStaticMarkup(createElement(Probe));
    expect(clicks).toHaveLength(1);
    clicks[0]!();
    expect(given).toEqual(["unisolated-commands"]);
  });
});

describe("what an approval card that runs no command shows", () => {
  it("names the page it opens and the words it looks for, rather than their record", () => {
    const page = { operationDigest: `sha256:${HASH}`, payload: JSON.stringify({ kind: "open-homepage", address: "https://example.com/" }) };
    const search = { operationDigest: `sha256:${HASH}`, payload: JSON.stringify({ kind: "search-machine", query: "budget", namesOnly: false }) };
    for (const locale of ["vi", "en"] as const) {
      expect(drawn(locale, page)).toContain(CATALOGS[locale]["blocks.approval.addressLabel"]);
      expect(drawn(locale, page)).not.toContain("open-homepage");
      expect(drawn(locale, search)).toContain(CATALOGS[locale]["blocks.approval.searchLabel"]);
      expect(drawn(locale, search)).toContain("budget");
      expect(drawn(locale, search)).not.toContain("namesOnly");
    }
  });
});
