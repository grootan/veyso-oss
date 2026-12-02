/**
 * Where the application lives.
 *
 * Decided at run time rather than compiled in: the site ships as one static
 * image and nginx supplies this from its own environment, so pointing it at a
 * different app is a variable rather than a rebuild.
 *
 * The fallback is the app as Docker Compose runs it, so a site served without
 * the variable set still has buttons that go somewhere on a default install.
 */
const FALLBACK = "http://localhost:8080";

declare global {
  interface Window {
    VEYSO_SITE_CONFIG?: {
      appUrl?: string;
      /** Overrides where the interest form posts. Blank derives it from appUrl. */
      interestEndpoint?: string;
      posthogKey?: string;
      posthogHost?: string;
    };
  }
}

export function appUrl(path = "/"): string {
  const configured = window.VEYSO_SITE_CONFIG?.appUrl?.trim();
  // A template nobody substituted leaves the literal `${...}` behind.
  const base = configured && !configured.startsWith("${") ? configured : FALLBACK;
  return `${base.replace(/\/$/, "")}${path}`;
}

/**
 * Where "Make my first demo" goes.
 *
 * Straight to creating a project, not to the dashboard. Somebody who has just
 * read a page about turning a recording into a demo has already decided; a
 * dashboard in between is a screen they have to work out before they can do the
 * thing they came for. Signing in happens on the way if they are not already.
 */
export function startUrl(): string {
  return appUrl("/projects/new");
}

/**
 * Where the self-hosting interest form posts.
 *
 * Derived from the application's address rather than configured beside it. The
 * portal's nginx already proxies /api/ to the API, so the endpoint is reachable
 * the moment the site knows where the portal is — and it already does, because
 * every button on the page needs that. Configuring it separately would be a
 * second address for one endpoint, and the two would disagree the first time
 * either moved to its own domain.
 *
 * The explicit variable still wins, for sending the form somewhere else
 * entirely — a form service, say. What it must not be is the destination
 * itself: it is served to every visitor inside /config.js, so a webhook named
 * there is published. The real destination is a secret on the API, which
 * forwards.
 */
export function interestEndpoint(): string {
  const configured = window.VEYSO_SITE_CONFIG?.interestEndpoint?.trim();
  if (configured && !configured.startsWith("${")) return configured;
  return appUrl("/api/interest");
}

/**
 * Where analytics reports to, if anywhere.
 *
 * Run time, like everything else here. The site ships as one static image and a
 * key compiled in at `vite build` would tie that image to one PostHog project;
 * nginx writes this from its own environment instead.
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
