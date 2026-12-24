import { describe, expect, it } from "vitest";

import type { ModelPool, UserModelProfile } from "@clarkcant/contracts";

import {
  type CandidateFilterInput,
  allowedDataClassesForModel,
  filterBackgroundCandidates,
  routeBackgroundModel,
  toolCallsIn,
} from "../src/model-router.ts";

/**
 * Routing background work.
 *
 * Two properties matter and both are about not failing: the policy layer is only ever shown models that can actually
 * run, and a worker starts even when it says nothing. The filters are deterministic on purpose — every one of them is
 * a fact the node can check, so nothing here depends on a model's opinion about itself.
 */
function profile(overrides: Partial<UserModelProfile> = {}): UserModelProfile {
  return {
    modelProfileId: `profile_${overrides.alias ?? "fast"}`,
    alias: "fast",
    provider: "anthropic",
    modelId: "sonnet",
    enabled: true,
    roles: ["background"],
    priority: 10,
    ...overrides,
  };
}

const pool = (...profiles: UserModelProfile[]): ModelPool => ({ profiles });

function filterInput(overrides: Partial<CandidateFilterInput> = {}): CandidateFilterInput {
  return {
    pool: pool(profile()),
    hasCredential: () => true,
    isHealthy: () => true,
    contextWindowFor: () => 200_000,
    supportsTools: () => true,
    needsTools: false,
    ...overrides,
  };
}

describe("the profiles a background job could run on", () => {
  it("keeps the ones that are on and asked for this role", () => {
    const outcome = filterBackgroundCandidates(
      filterInput({
        pool: pool(
          profile({ alias: "on", priority: 20 }),
          profile({ alias: "off", priority: 10, enabled: false }),
          profile({ alias: "foreground-only", roles: ["foreground"], priority: 5 }),
        ),
      }),
    );
    expect(outcome.eligible.map((entry) => entry.alias)).toEqual(["on"]);
    expect(outcome.rejected.map((entry) => entry.alias)).toEqual(["off", "foreground-only"]);
  });

  it("runs anyway when no profile declares the role, because the alternative is doing nothing", () => {
    /*
     * The shape almost every node is in: a pool whose owner gave no thought to roles. Refusing here would withdraw
     * background work — sending a passage to a worker, which is a core thing this node does — for a reason nobody can
     * see on screen. Capability still decides, so an unusable profile is still left out.
     */
    const outcome = filterBackgroundCandidates(
      filterInput({
        pool: pool(
          profile({ alias: "only-one", roles: ["foreground"], priority: 10 }),
          profile({ alias: "broken", roles: ["foreground"], priority: 5, provider: "broken-provider", modelId: "gone" }),
        ),
        hasCredential: (provider) => provider !== "broken-provider",
      }),
    );
    expect(outcome.eligible.map((entry) => entry.alias)).toEqual(["only-one"]);
  });

  it("still says why when the role was required and nothing matched", () => {
    // The reasons are what a settings panel shows; a relaxed pass that found nothing must not replace them with
    // silence, or the panel lists nothing and explains nothing.
    const outcome = filterBackgroundCandidates(
      filterInput({
        pool: pool(profile({ alias: "off", roles: ["background"], enabled: false })),
      }),
    );
    expect(outcome.eligible).toEqual([]);
    expect(outcome.rejected.map((entry) => entry.reason)).toEqual(["đang tắt"]);
  });

  it("orders the survivors by priority, not by the order the store returned", () => {
    const outcome = filterBackgroundCandidates(
      filterInput({ pool: pool(profile({ alias: "slow", priority: 30 }), profile({ alias: "quick", priority: 1 })) }),
    );
    expect(outcome.eligible.map((entry) => entry.alias)).toEqual(["quick", "slow"]);
  });

  it("leaves out a provider with no credential, and says which one", () => {
    const outcome = filterBackgroundCandidates(
      filterInput({
        pool: pool(profile({ alias: "openai", provider: "openai" }), profile({ alias: "anthropic" })),
        hasCredential: (provider) => provider === "anthropic",
      }),
    );
    expect(outcome.eligible.map((entry) => entry.alias)).toEqual(["anthropic"]);
    expect(outcome.rejected[0]?.reason).toContain("chưa có khóa");
  });

  it("leaves out a provider that is not healthy", () => {
    const outcome = filterBackgroundCandidates(filterInput({ isHealthy: () => false }));
    expect(outcome.eligible).toEqual([]);
    expect(outcome.rejected[0]?.reason).toContain("đang gặp sự cố");
  });

  it("leaves out a model that cannot call tools, but only when tools are needed", () => {
    const noTools = { supportsTools: () => false };
    expect(filterBackgroundCandidates(filterInput({ ...noTools, needsTools: true })).eligible).toEqual([]);
    // The same model is fine for work that does not call tools: the filter is about the job, not the model.
    expect(filterBackgroundCandidates(filterInput({ ...noTools, needsTools: false })).eligible).toHaveLength(1);
  });

  it("lets an unknown tool capability through, because filtering it would empty a thin catalogue", () => {
    const outcome = filterBackgroundCandidates(
      filterInput({ supportsTools: () => undefined, needsTools: true }),
    );
    expect(outcome.eligible).toHaveLength(1);
  });

  it("leaves out a context window too small for the work, and keeps an unknown one", () => {
    const small = filterBackgroundCandidates(filterInput({ contextWindowFor: () => 8_000, neededContextWindow: 100_000 }));
    expect(small.eligible).toEqual([]);
    expect(small.rejected[0]?.reason).toContain("context");

    const unknown = filterBackgroundCandidates(filterInput({ contextWindowFor: () => undefined, neededContextWindow: 100_000 }));
    expect(unknown.eligible).toHaveLength(1);
  });

  it("leaves out a profile whose token ceiling is below what the work may spend", () => {
    const outcome = filterBackgroundCandidates(
      filterInput({ pool: pool(profile({ maxTokens: 1_000 })), neededTokens: 5_000 }),
    );
    expect(outcome.eligible).toEqual([]);
    expect(outcome.rejected[0]?.reason).toContain("token");
  });
});

describe("choosing among the survivors", () => {
  const eligible = [
    { alias: "fast", provider: "anthropic", modelId: "haiku", priority: 10 },
    { alias: "smart", provider: "anthropic", modelId: "sonnet", priority: 20 },
  ];
  const verify = () => true;

  it("takes the policy layer's choice when it is one of the candidates", async () => {
    const routed = await routeBackgroundModel({
      eligible,
      decide: async () => ({ status: "chosen", alias: "smart" }),
      verify,
    });
    expect(routed).toMatchObject({ via: "jev", alias: "smart", provider: "anthropic", modelId: "sonnet" });
  });

  it("refuses a choice outside the set it offered, and falls back", async () => {
    // The filters are authoritative: a selector that names something it was not offered has not made a decision.
    const routed = await routeBackgroundModel({
      eligible,
      decide: async () => ({ status: "chosen", alias: "not-offered" }),
      verify,
    });
    expect(routed?.via).toBe("first-eligible");
    expect(routed?.alias).toBe("fast");
  });

  it("re-checks the chosen profile, because a pool can change while a selector is thinking", async () => {
    const routed = await routeBackgroundModel({
      eligible,
      decide: async () => ({ status: "chosen", alias: "smart" }),
      verify: (alias) => alias !== "smart",
    });
    expect(routed?.via).toBe("first-eligible");
  });

  it("does not fail the job when the policy layer is unavailable", async () => {
    const routed = await routeBackgroundModel({
      eligible,
      decide: async () => ({ status: "unavailable", reason: "429 from the provider" }),
      verify,
    });
    // A worker still starts, and the reason travels with the choice rather than disappearing.
    expect(routed?.alias).toBe("fast");
    expect(routed?.reason).toContain("429");
  });

  it("does not ask a selector to choose between fewer than two candidates", async () => {
    let asked = 0;
    const routed = await routeBackgroundModel({
      eligible: [eligible[0]!],
      decide: async () => {
        asked += 1;
        return { status: "chosen", alias: "fast" };
      },
      verify,
    });
    expect(asked).toBe(0);
    expect(routed?.via).toBe("first-eligible");
  });

  it("falls back in the stated order: background default, then foreground, then the first eligible", async () => {
    const unavailable = async (): Promise<{ status: "unavailable"; reason: string }> => ({
      status: "unavailable",
      reason: "nope",
    });

    const byDefault = await routeBackgroundModel({
      eligible,
      decide: unavailable,
      backgroundDefaultAlias: "smart",
      foregroundAlias: "fast",
      verify,
    });
    expect(byDefault?.via).toBe("background-default");

    const byForeground = await routeBackgroundModel({
      eligible,
      decide: unavailable,
      foregroundAlias: "smart",
      verify,
    });
    expect(byForeground?.via).toBe("foreground");

    const firstEligible = await routeBackgroundModel({ eligible, decide: unavailable, verify });
    expect(firstEligible?.via).toBe("first-eligible");
  });

  it("ignores a fallback that names a profile which is no longer usable", async () => {
    const routed = await routeBackgroundModel({
      eligible,
      backgroundDefaultAlias: "gone",
      verify: (alias) => alias !== "gone",
    });
    expect(routed?.via).toBe("first-eligible");
  });

  it("returns nothing when no profile survived the filters, so the caller can report why", async () => {
    expect(await routeBackgroundModel({ eligible: [], verify })).toBeUndefined();
  });
});

describe("routing work that needs tools, by what the catalogue states", () => {
  // One provider whose catalogue states yes for one model, no for another, and nothing for a third.
  const catalogue = [
    {
      id: "acme",
      models: [
        { id: "can-call", toolCalls: true },
        { id: "cannot-call", toolCalls: false },
        { id: "never-said" },
      ],
    },
  ];
  const mixedPool = pool(
    profile({ alias: "no", provider: "acme", modelId: "cannot-call", priority: 1 }),
    profile({ alias: "yes", provider: "acme", modelId: "can-call", priority: 2 }),
    profile({ alias: "unknown", provider: "acme", modelId: "never-said", priority: 3 }),
    profile({ alias: "unlisted", provider: "elsewhere", modelId: "anything", priority: 4 }),
  );
  const toolWork = filterInput({
    pool: mixedPool,
    supportsTools: (provider, modelId) => toolCallsIn(catalogue, provider, modelId),
    needsTools: true,
  });

  it("reads only what the catalogue states, and nothing for a model it does not list", () => {
    expect(toolCallsIn(catalogue, "acme", "can-call")).toBe(true);
    expect(toolCallsIn(catalogue, "acme", "cannot-call")).toBe(false);
    expect(toolCallsIn(catalogue, "acme", "never-said")).toBeUndefined();
    expect(toolCallsIn(catalogue, "acme", "missing")).toBeUndefined();
    expect(toolCallsIn(catalogue, "elsewhere", "anything")).toBeUndefined();
  });

  it("excludes the model known to lack tool calling and keeps the known and unknown ones", () => {
    const outcome = filterBackgroundCandidates(toolWork);
    expect(outcome.eligible.map((entry) => entry.alias)).toEqual(["yes", "unknown", "unlisted"]);
    expect(outcome.rejected).toEqual([{ alias: "no", reason: "model không gọi được tool" }]);
  });

  it("never routes tool work to a known no, even when it is the background default or what foreground runs", async () => {
    const { eligible } = filterBackgroundCandidates(toolWork);
    const verify = (alias: string) => mixedPool.profiles.some((entry) => entry.alias === alias);
    const asDefault = await routeBackgroundModel({ eligible, backgroundDefaultAlias: "no", verify });
    const asForeground = await routeBackgroundModel({ eligible, foregroundAlias: "no", verify });
    // Priority put the known no first; with it gone, the first eligible is the known yes.
    expect(asDefault).toMatchObject({ via: "first-eligible", alias: "yes" });
    expect(asForeground).toMatchObject({ via: "first-eligible", alias: "yes" });
  });

  it("routes to an unknown model when it is the only one left, because unknown is not no", async () => {
    const outcome = filterBackgroundCandidates({
      ...toolWork,
      pool: pool(
        profile({ alias: "no", provider: "acme", modelId: "cannot-call", priority: 1 }),
        profile({ alias: "unknown", provider: "acme", modelId: "never-said", priority: 2 }),
      ),
    });
    const routed = await routeBackgroundModel({ eligible: outcome.eligible, verify: () => true });
    expect(routed?.alias).toBe("unknown");
  });

  it("routes nowhere when every model is known to lack tool calling", async () => {
    const outcome = filterBackgroundCandidates({
      ...toolWork,
      pool: pool(profile({ alias: "no", provider: "acme", modelId: "cannot-call" })),
    });
    expect(outcome.eligible).toEqual([]);
    expect(await routeBackgroundModel({ eligible: outcome.eligible, verify: () => true })).toBeUndefined();
  });
});

describe("routing by what the work carries", () => {
  it("leaves out a profile that may not receive the work's data class, in the role pass and the relaxed one", () => {
    const strict = filterBackgroundCandidates(
      filterInput({
        pool: pool(
          profile({ alias: "cloud", priority: 1 }),
          profile({ alias: "local", trustClass: "local", priority: 2 }),
          profile({ alias: "public-only", allowedDataClasses: ["public"], priority: 3 }),
        ),
        dataClass: "secret",
      }),
    );
    expect(strict.eligible.map((entry) => entry.alias)).toEqual(["local"]);
    expect(strict.rejected.find((entry) => entry.alias === "cloud")?.reason).toBe("không được nhận dữ liệu mức secret");

    // No profile declares the role, so the relaxed pass runs: the data class still applies there.
    const relaxed = filterBackgroundCandidates(
      filterInput({
        pool: pool(
          profile({ alias: "cloud", roles: ["foreground"], priority: 1 }),
          profile({ alias: "local", roles: ["foreground"], trustClass: "local", priority: 2 }),
        ),
        dataClass: "secret",
      }),
    );
    expect(relaxed.eligible.map((entry) => entry.alias)).toEqual(["local"]);
  });

  it("filters nothing for work that names no class, and an unlabelled profile takes up to confidential", () => {
    const any = filterBackgroundCandidates(filterInput({ pool: pool(profile({ alias: "cloud" })) }));
    expect(any.eligible.map((entry) => entry.alias)).toEqual(["cloud"]);
    const confidential = filterBackgroundCandidates(filterInput({ pool: pool(profile({ alias: "cloud" })), dataClass: "confidential" }));
    expect(confidential.eligible.map((entry) => entry.alias)).toEqual(["cloud"]);
  });

  it("re-checks the class after the selector, and falls back rather than land on a profile that may not receive it", async () => {
    const eligible = filterBackgroundCandidates(
      filterInput({ pool: pool(profile({ alias: "a", priority: 1 }), profile({ alias: "b", priority: 2 })) }),
    ).eligible;
    const routed = await routeBackgroundModel({
      eligible,
      decide: async () => ({ status: "chosen", alias: "b" }),
      // As if "b" were narrowed in Settings while the selector was thinking.
      verify: (alias) => alias !== "b",
    });
    expect(routed?.alias).not.toBe("b");
  });

  it("answers what a model may receive from every profile that names it, and the default when none does", () => {
    const models = pool(
      profile({ alias: "a", provider: "acme", modelId: "m1", allowedDataClasses: ["public", "internal", "confidential"] }),
      profile({ alias: "b", provider: "acme", modelId: "m1:high", allowedDataClasses: ["public", "internal"], enabled: false }),
      profile({ alias: "c", provider: "acme", modelId: "m2", trustClass: "untrusted" }),
    );
    expect(allowedDataClassesForModel(models, { provider: "acme", id: "m1" })).toEqual(["public", "internal"]);
    expect(allowedDataClassesForModel(models, { provider: "acme", id: "m2" })).toEqual(["public"]);
    expect(allowedDataClassesForModel(models, { provider: "other", id: "x" })).toEqual(["public", "internal", "confidential"]);
  });
});