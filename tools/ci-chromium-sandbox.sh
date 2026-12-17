#!/usr/bin/env bash
# Only a disposable Linux runner may grant user namespaces to Playwright's headless shell.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || exit 1

probe() {
  node --input-type=module -e '
    import { chromium } from "@playwright/test";
    const browser = await chromium.launch({ chromiumSandbox: true });
    await browser.close();
  '
}
if probe; then exit 0; fi
grep -qx 1 /proc/sys/kernel/apparmor_restrict_unprivileged_userns
shell=$(find "$HOME/.cache/ms-playwright" -type f -name chrome-headless-shell -print)
[[ "$shell" =~ ^/home/runner/\.cache/ms-playwright/chromium_headless_shell-[0-9]+/[a-z0-9_-]+/chrome-headless-shell$ ]]
sudo apparmor_parser -r <<EOF
abi <abi/4.0>,
include <tunables/global>
profile clarkcant-pw-shell $shell flags=(unconfined) {
  userns,
}
EOF
probe
