import { describe, expect, it } from "vitest";

import {
  NODE_ENVIRONMENT_VERSION,
  SIGN_IN_CODE_ALPHABET,
  SIGN_IN_CODE_LENGTH,
  environmentVersionFit,
  formatSignInCode,
  isPersonOnlyRoute,
  normalizeSignInCode,
  webSessionProtocolFit,
  workspaceScopeIdSchema,
} from "../src/index.ts";

/** What a page and a node agree on before either trusts the other's version. */
describe("a sign-in code", () => {
  const code = SIGN_IN_CODE_ALPHABET.slice(0, SIGN_IN_CODE_LENGTH);

  it("survives being shown and typed back", () => {
    expect(formatSignInCode(code)).toBe("0123-4567-89AB-CDEF");
    for (const typed of [formatSignInCode(code), code.toLowerCase(), " o1234567 89ab-cdef ", "0L23-4567-89AB-CDEF"]) {
      expect([typed, normalizeSignInCode(typed)]).toEqual([typed, code]);
    }
  });

  it("is not anything of another length or alphabet", () => {
    for (const typed of ["", "0123", `${code}0`, "0123-4567-89AB-CDEU", "<script>alert(1)"]) {
      expect([typed, normalizeSignInCode(typed)]).toEqual([typed, undefined]);
    }
  });
});

describe("two builds that were not made together", () => {
  it("name the side that is behind", () => {
    expect(webSessionProtocolFit({ min: 1, max: 2 }, { min: 2, max: 3 })).toBe("ok");
    expect(webSessionProtocolFit({ min: 1, max: 1 }, { min: 2, max: 3 })).toBe("page-too-old");
    expect(webSessionProtocolFit({ min: 4, max: 4 }, { min: 2, max: 3 })).toBe("node-too-old");
    expect(environmentVersionFit(NODE_ENVIRONMENT_VERSION)).toBe("ok");
    expect(environmentVersionFit(NODE_ENVIRONMENT_VERSION + 1)).toBe("node-newer");
  });
});

describe("a workspace id", () => {
  it("is an opaque name, never a path", () => {
    expect(workspaceScopeIdSchema.safeParse("default").success).toBe(true);
    for (const id of ["", "../other", "a/b", "a b"]) expect([id, workspaceScopeIdSchema.safeParse(id).success]).toEqual([id, false]);
  });
});

describe("letting a browser in or shutting one out", () => {
  it("is a person's decision, and reading the list is not", () => {
    expect(isPersonOnlyRoute("POST", "/web-sessions/codes")).toBe(true);
    expect(isPersonOnlyRoute("DELETE", "/web-sessions")).toBe(true);
    expect(isPersonOnlyRoute("DELETE", "/web-sessions/web_1")).toBe(true);
    expect(isPersonOnlyRoute("POST", "/web-session")).toBe(true);
    expect(isPersonOnlyRoute("GET", "/web-sessions")).toBe(false);
  });
});
