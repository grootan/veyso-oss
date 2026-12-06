import posthog from "posthog-js";
import { analyticsAllowed, onConsentChange } from "@veyso/core";
import { analyticsConfig } from "../siteConfig";

/**
 * Analytics for the marketing site.
 *
 * The same arrangement as the portal's, for the same reasons: the key comes
 * from `window.VEYSO_SITE_CONFIG` rather than being compiled in, a missing one
 * is not an error, and nothing starts until somebody has accepted.
 *
 * This is a separate answer from the portal's. They are different origins and
 * `localStorage` does not cross one, so a visitor who accepts here has not
 * accepted there — which is exactly what the browser is telling us, and not
 * something to work around.
 */
let started = false;

function start(): void {
  if (started) return;

  const config = analyticsConfig();
  if (!config) return;

  posthog.init(config.key, {
    api_host: config.host,
    disable_session_recording: true,
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    },
  });
  started = true;
}

if (analyticsAllowed()) start();

onConsentChange((value) => {
  if (value === "accepted") start();
  if (value === "declined" && started) posthog.opt_out_capturing();
});

/**
 * Every call site goes through this. An uninitialised client queues what it is
 * given and sends it the moment `init` runs, so capturing before consent would
 * mean the whole pre-consent visit arriving the instant somebody accepted.
 */
export function capture(event: string, properties?: Record<string, unknown>): void {
  if (!started) return;
  posthog.capture(event, properties);
}

/** Exported for tests. */
export function analyticsStarted(): boolean {
  return started;
}
