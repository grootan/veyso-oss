/**
 * Settings the install supplies at run time, from `/config.js`.
 *
 * The web app ships as one static bundle, so a key compiled in at `vite build`
 * would tie the image to one environment. The server writes `config.js` from
 * its own environment instead, and `public/config.js` is the empty default for
 * `vite dev`.
 */
declare global {
  interface Window {
    VEYSO_CONFIG?: {
      posthogKey?: string;
      posthogHost?: string;
    };
  }
}

/**
 * Where analytics reports to, if anywhere.
 *
 * Null unless both the key and the host are set: half a configuration is not a
 * working one, and a client pointed at the wrong host fails quietly. A fresh
 * install sets neither, so analytics is off.
 */
export function analyticsConfig(): { key: string; host: string } | null {
  const usable = (value: string | undefined) => {
    const trimmed = value?.trim();
    // envsubst leaves the literal `${...}` behind for anything outside its
    // filter, and that is not a key.
    return trimmed && !trimmed.startsWith("${") ? trimmed : null;
  };

  const key = usable(window.VEYSO_CONFIG?.posthogKey);
  const host = usable(window.VEYSO_CONFIG?.posthogHost);
  return key && host ? { key, host } : null;
}
