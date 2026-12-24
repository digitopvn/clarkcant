#!/usr/bin/env bash
# Only a disposable Linux runner may grant user namespaces to the browsers of Playwright: the headless shell that takes
# and checks pictures, and the full one whose window a person signs in in.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || exit 1

probe() {
  node --input-type=module -e '
    import { chromium } from "@playwright/test";
    for (const channel of [undefined, "chromium"]) {
      const browser = await chromium.launch({ chromiumSandbox: true, channel });
      await browser.close();
    }
  '
}
if probe; then exit 0; fi
grep -qx 1 /proc/sys/kernel/apparmor_restrict_unprivileged_userns
grant() {
  sudo apparmor_parser -r <<EOF
abi <abi/4.0>,
include <tunables/global>
profile $1 $2 flags=(unconfined) {
  userns,
}
EOF
}
shell=$(find "$HOME/.cache/ms-playwright" -type f -name chrome-headless-shell -print)
[[ "$shell" =~ ^/home/runner/\.cache/ms-playwright/chromium_headless_shell-[0-9]+/[a-z0-9_-]+/chrome-headless-shell$ ]] || { echo "unexpected browser path: $shell" >&2; exit 1; }
grant clarkcant-pw-shell "$shell"
full=$(find "$HOME/.cache/ms-playwright" -type f -name chrome -print)
[[ "$full" =~ ^/home/runner/\.cache/ms-playwright/chromium-[0-9]+/[a-z0-9_-]+/chrome$ ]] || { echo "unexpected browser path: $full" >&2; exit 1; }
grant clarkcant-pw-chromium "$full"
probe
