declare global {
  interface Window {
    VEYSO_SITE_CONFIG?: {
      posthogKey?: string;
      posthogHost?: string;
    };
  }
}

/**
 * Where analytics reports to, if anywhere.
 *
 * Read from `window.VEYSO_SITE_CONFIG` at run time rather than compiled in, so
 * a key is never tied to one build.
 *
 * Null when either half is missing. Half a configuration is not a working one,
 * and a client pointed at the wrong host fails quietly rather than loudly.
 */
export function analyticsConfig(): { key: string; host: string } | null {
  const usable = (value: string | undefined) => {
    const trimmed = value?.trim();
    return trimmed && !trimmed.startsWith("${") ? trimmed : null;
  };

  const key = usable(window.VEYSO_SITE_CONFIG?.posthogKey);
  const host = usable(window.VEYSO_SITE_CONFIG?.posthogHost);
  return key && host ? { key, host } : null;
}
