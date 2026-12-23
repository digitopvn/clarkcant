import { describe, expect, it } from "vitest";

import { driverUsable, probePlatformCapabilities } from "../src/index.ts";

const probe = (platform: NodeJS.Platform, hasDisplayEnv = false) =>
  probePlatformCapabilities({ platform, hasDisplayEnv, containerRuntimeAvailable: false });

describe("what a host says it is", () => {
  it("names Windows as Windows, with the desktop every Windows session has", () => {
    // `DISPLAY` is how Linux says there is a screen. Windows has none of it and is not a web page for that.
    expect(probe("win32")).toMatchObject({ os: "windows", hasDisplay: true, accessibilityPermission: "not-applicable" });
    expect(probe("darwin").os).toBe("macos");
    expect(probe("linux").os).toBe("linux");
  });

  it("says it does not know a system rather than calling it a browser", () => {
    expect(probe("freebsd")).toMatchObject({ os: "unknown", hasDisplay: false });
    expect(driverUsable(probe("freebsd", true), "computer-linux-desktop").usable).toBe(false);
  });

  it("offers the drivers of another system nowhere", () => {
    for (const platform of ["win32", "darwin"] as const) {
      expect(driverUsable(probe(platform, true), "computer-linux-desktop").usable).toBe(false);
    }
    for (const platform of ["win32", "linux"] as const) {
      expect(driverUsable(probe(platform, true), "computer-macos").usable).toBe(false);
    }
    expect(driverUsable(probe("linux", true), "computer-linux-desktop").usable).toBe(true);
    expect(driverUsable(probe("win32"), "browser-playwright").usable).toBe(true);
  });
});
