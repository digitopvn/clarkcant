import { defineConfig } from "vitest/config";

/** Repository root. `import.meta.dirname` avoids a fileURLToPath dance. */
const root = `${import.meta.dirname}/`;

/**
 * Every workspace package resolves to its TypeScript source, not a build output.
 * Node 24 strips types at load time and Vite transforms them for tests, so there
 * is exactly one copy of each module in the graph.
 */
const aliases: Record<string, string> = {
  "@clarkcant/design-tokens": "packages/design-tokens/src/index.ts",
  "@clarkcant/contracts/api": "packages/contracts/src/api/index.ts",
  "@clarkcant/contracts": "packages/contracts/src/index.ts",
  "@clarkcant/storage": "packages/storage/src/index.ts",
  "@clarkcant/core": "packages/core/src/index.ts",
  "@clarkcant/pi-adapter": "packages/pi-adapter/src/index.ts",
  "@clarkcant/node-link": "packages/node-link/src/index.ts",
  "@clarkcant/capability-host": "packages/capability-host/src/index.ts",
  "@clarkcant/integration-sdk": "packages/integration-sdk/src/index.ts",
  "@clarkcant/widget-sdk": "packages/widget-sdk/src/index.ts",
  "@clarkcant/widget-host": "packages/widget-host/src/index.ts",
  "@clarkcant/mcp-adapters": "packages/mcp-adapters/src/index.ts",
  "@clarkcant/host-adapters": "packages/host-adapters/src/index.ts",
  "@clarkcant/execution-supervisor": "packages/execution-supervisor/src/index.ts",
  "@clarkcant/voice-adapters": "packages/voice-adapters/src/index.ts",
  "@clarkcant/conversation-client": "packages/conversation-client/src/index.ts",
  "@clarkcant/signal-sources": "packages/signal-sources/src/index.ts",
};

export default defineConfig({
  resolve: {
    alias: [
      // An exact match, listed first. A prefix alias for this pack would also rewrite its subpath
      // export (`@clarkcant/data-canvas/sample`), which the runtime imports, into a path that does
      // not exist. The pack is aliased at all so a test asserting catalog coverage can read the
      // definitions without every package having to depend on a pack.
      { find: /^@clarkcant\/data-canvas$/, replacement: `${root}packs/data-canvas/src/index.ts` },
      // Exact, for the same reason as the pack above: the prefix aliases below rewrite everything that *starts with*
      // a package name, so `@clarkcant/widget-host/session` would become a path under the barrel that does not exist.
      // That subpath is the browser-safe half of the package — the frame session — and it exists precisely because the
      // root also carries a digest helper that reads `node:crypto`, which a browser bundle cannot load.
      { find: /^@clarkcant\/widget-host\/session$/, replacement: `${root}packages/widget-host/src/session.ts` },
      { find: /^@clarkcant\/widget-host\/mcp-app-session$/, replacement: `${root}packages/widget-host/src/mcp-app-session.ts` },
      // Exact matches for the same reason: the catalog declares a `./preview` subpath so the Lab and
      // the CLI dev host share one preview vocabulary, and a prefix alias for the bare package name
      // would rewrite `@clarkcant/widget-catalog/preview` into a path under the barrel that does not
      // exist.
      { find: /^@clarkcant\/widget-catalog$/, replacement: `${root}packages/widget-catalog/src/index.ts` },
      { find: /^@clarkcant\/widget-catalog\/preview$/, replacement: `${root}packages/widget-catalog/src/preview.ts` },
      // Exact, as above: core's `./test-support/fake-npm-registry` subpath lets the CLI and runtime suites serve a
      // packed archive the way npm does, without a prefix alias rewriting it under core's barrel.
      {
        find: /^@clarkcant\/core\/test-support\/fake-npm-registry$/,
        replacement: `${root}packages/core/src/test-support/fake-npm-registry.ts`,
      },
      { find: /^@clarkcant\/pi-adapter\/durable-faux$/, replacement: `${root}packages/pi-adapter/src/durable-faux.ts` },
      { find: /^@clarkcant\/pi-adapter\/durable-files$/, replacement: `${root}packages/pi-adapter/src/durable-run-files.ts` },
      ...Object.entries(aliases).map(([name, rel]) => ({ find: name, replacement: `${root}${rel}` })),
    ],
  },
  test: {
    // Single-level globs on purpose: `packages/**/test/**` also matches the workspace
    // symlinks under each package's node_modules, which makes every suite run twice.
    include: [
      "packages/*/test/**/*.spec.ts",
      "packages/*/test/**/*.spec.tsx",
      "apps/*/test/**/*.spec.ts",
      "packs/*/test/**/*.spec.ts",
      // The example fixtures are executable proofs of the contracts, so their tests belong in
      // the default run rather than behind a filter nobody remembers.
      "examples/*/test/**/*.spec.ts",
      "examples/reference-apps/*/test/**/*.spec.ts",
      "tools/test/**/*.spec.ts",
    ],
    exclude: [
      "**/dist/**",
      "**/coverage/**",
      "**/node_modules/**",
      // Real-browser checks run in an isolated CI job and in verify:full, not alongside the unit-test workers.
      "packages/widget-cli/test/service-simulator-real-browser.e2e.spec.ts",
      "packages/widget-cli/test/reference-theme-preview.spec.ts",
      // The runtime module integration starts a real Vite server and runs separately to avoid worker contention.
      "packages/widget-cli/test/dev-host.spec.ts",
    ],
    environment: "node",
    /*
     * The official Marketplace is a directory source a node reads by default. A test run must never reach it: a suite
     * that exercises remote directories passes its own feed URL and a fake fetch, and every other suite reads only the
     * index file it configures, as before.
     */
    env: { CC_OFFICIAL_MARKETPLACE: "off" },
    // Corepack's first resolution of pnpm outside this repository can download a release; do it once, before the
    // workers, rather than inside whichever test happens to pack an npm archive first.
    globalSetup: ["packages/widget-cli/test/resolve-pnpm.global-setup.ts"],
    reporters: ["default"],
    testTimeout: 20_000,
    // Setup and teardown do the same real disk work as the tests — open a WAL database and migrate it, checkpoint it
    // on close, delete its directory — so they get the same budget. Vitest's 10s default for hooks is shorter than a
    // single synchronous close-and-delete can take on a loaded Windows runner, where every file handle is scanned.
    hookTimeout: 20_000,
    restoreMocks: true,
  },
});
