import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The words this node writes for a person name Clark, their computer and their work, never the parts Clark is made of.
 *
 * The same rule as the client's messages (`conversation-client/test/message-words.spec.ts`), for the sentences the
 * server writes into conversations, cards and notices. They are functions of what happened, so they are read from the
 * source: every sentence of each language's catalogue, whichever branch would say it. A value filled into a sentence
 * is not seen here; the specs of the notices themselves hold that no id and no raw error is filled in.
 */

type Locale = "vi" | "en";

const PARTS =
  "nodes?|runtime|sessions?|capabilit(?:y|ies)|hosts?|leases?|preflight|payloads?|manifests?|schemas?|instances?|workers?|jev|signals?|peers?|relay|mesh|daemon|endpoints?|backend|frontend|adapters?|registry";

/** English words a Vietnamese sentence has its own word for. */
const LEFT_IN_ENGLISH = "settings|providers?|polic(?:y|ies)|artifacts?|tokens?|prompts?|tasks?|digest|preview|repo(?:sitory|sitories)?|worktrees?|remote|clone|service";

/** `allow_peer_tasks`: the name a tool or a code has inside the program. */
const IDENTIFIER = "[a-z]+(?:_[a-z]+)+";

const INTERNAL: Readonly<Record<Locale, RegExp>> = {
  // `phiên` is a session; `phiên bản` is a version, which people do say.
  vi: new RegExp(`\\b(?:${PARTS}|${LEFT_IN_ENGLISH}|${IDENTIFIER})\\b|phiên(?! bản)`, "iu"),
  en: new RegExp(`\\b(?:${PARTS}|${IDENTIFIER})\\b`, "iu"),
};

/** Each file of sentences, under `src/`. */
const CATALOGUES = [
  "host-text.ts",
  "improvement-text.ts",
  "notice-text.ts",
  "mesh-texts.ts",
  "task-settled-owner-text.ts",
  "coding-agents/texts.ts",
  "coding-agents/start-texts.ts",
  "coding-agents/follow-up-texts.ts",
  "saved-tools/text.ts",
];

/** A sentence that still needs one of these words, by a piece of it, and why. */
const ALLOWED: Readonly<Record<string, string>> = {
  "chưa có số token": "tokens are the unit a model's use is counted in",
  " token": "tokens are the unit a model's use is counted in",
};

/** What a person could read in a literal: not a key, a case label or a value something is compared with. */
function isSaid(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isCaseClause(parent) || ts.isLiteralTypeNode(parent) || ts.isImportDeclaration(parent)) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isElementAccessExpression(parent)) return false;
  if (ts.isBinaryExpression(parent)) {
    const comparing = [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.InKeyword];
    if (comparing.includes(parent.operatorToken.kind)) return false;
  }
  return true;
}

function localeOf(name: string): Locale | undefined {
  if (/(?:^|_)VI(?:_|$)|[a-z]Vi$/u.test(name)) return "vi";
  if (/(?:^|_)EN(?:_|$)|[a-z]En$/u.test(name)) return "en";
  return undefined;
}

function sentencesOf(file: string): { file: string; locale: Locale; text: string }[] {
  const path = fileURLToPath(new URL(`../src/${file}`, import.meta.url));
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const found: { file: string; locale: Locale; text: string }[] = [];
  const read = (node: ts.Node, locale: Locale): void => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && isSaid(node)) {
      found.push({ file, locale, text: node.text });
    }
    ts.forEachChild(node, (child) => read(child, locale));
  };
  for (const statement of source.statements) {
    const declared = ts.isVariableStatement(statement)
      ? [...statement.declarationList.declarations]
      : ts.isFunctionDeclaration(statement) ? [statement] : [];
    for (const declaration of declared) {
      const locale = declaration.name === undefined ? undefined : localeOf(declaration.name.getText(source));
      if (locale !== undefined) read(declaration, locale);
    }
  }
  return found;
}

/** The words themselves: without `/commands`, commands to type in backticks and the names of environment variables. */
const spoken = (text: string): string => text.replace(/`[^`]*`/gu, " ").replace(/(^|\s)\/[a-z-]+/gu, " ").replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/gu, " ");

const sentences = CATALOGUES.flatMap(sentencesOf);
const namesAPart = (sentence: { locale: Locale; text: string }): string | undefined =>
  INTERNAL[sentence.locale].exec(spoken(sentence.text))?.[0];
const allowance = (text: string): string | undefined => Object.keys(ALLOWED).find((piece) => text.includes(piece));

describe("the words the server writes", () => {
  it("reads both languages of every catalogue", () => {
    for (const file of CATALOGUES) {
      for (const locale of ["vi", "en"] as const) {
        expect(sentences.some((sentence) => sentence.file === file && sentence.locale === locale), `${file} ${locale}`).toBe(true);
      }
    }
  });

  it("names no internal part", () => {
    const naming = sentences.flatMap((sentence) => {
      const word = allowance(sentence.text) === undefined ? namesAPart(sentence) : undefined;
      return word === undefined ? [] : [`${sentence.file} ${sentence.locale}: "${word}" in "${sentence.text}"`];
    });
    expect(naming).toEqual([]);
  });

  it("allows only sentences that still need it", () => {
    const needed = new Set(sentences.flatMap((sentence) => (namesAPart(sentence) === undefined ? [] : [allowance(sentence.text)])));
    expect(Object.keys(ALLOWED).filter((piece) => !needed.has(piece))).toEqual([]);
  });
});
