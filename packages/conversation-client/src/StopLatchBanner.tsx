import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { GatewayClient } from "./api.ts";
import { useT } from "./i18n/locale-context.tsx";

/** How often the node is asked whether an emergency stop still holds: a stop can come from the CLI or another screen. */
const CHECK_EVERY_MS = 10_000;

/**
 * Said for as long as an emergency stop holds back new work, with the one press that lifts it.
 *
 * Read from the node rather than remembered here. A read that failed keeps what was last known: it says nothing new
 * about the stop either way.
 */
export function StopLatchBanner({ client, refreshKey }: { client: GatewayClient; refreshKey?: string | number }): ReactElement | null {
  const t = useT();
  const [stopped, setStopped] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [failed, setFailed] = useState(false);

  const check = useCallback(() => {
    // Absent on a client that cannot ask, which shows nothing.
    client.stopState?.().then(
      (state) => setStopped(state.stopped),
      () => undefined,
    );
  }, [client]);

  useEffect(() => {
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [check, refreshKey]);

  if (!stopped) return null;
  const resume = (): void => {
    setResuming(true);
    setFailed(false);
    client.resumeAfterStop().then(
      () => {
        setResuming(false);
        setStopped(false);
      },
      () => {
        setResuming(false);
        setFailed(true);
        check();
      },
    );
  };
  return (
    <div className="cc-connection-notice" data-stop-latch="true" role="status">
      <p>{t(failed ? "stopLatch.resumeFailed" : "stopLatch.message")}</p>
      <button type="button" className="cc-action" data-stop-resume="true" disabled={resuming} onClick={resume}>
        {t("stopLatch.resume")}
      </button>
    </div>
  );
}
