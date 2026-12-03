import type { LaunchPromptInput } from "./launch-prompt.js";
import type { LaunchJobPayload } from "./launch-template.js";
import { hasUsablePageText } from "./page-text.js";

/**
 * What the prompt is told about the product, from what the job carries.
 *
 * A described brief goes in as the description: it is somebody's own sentence
 * (or a summary they read and accepted), not a landing page's stripped
 * markup, and the prompt's page branch says otherwise about it. A scraped
 * page keeps the shell filter it has always had.
 */
export function launchProductFor(
  payload: Pick<LaunchJobPayload, "name" | "website" | "pageText" | "pageSource">,
): LaunchPromptInput["product"] {
  if (payload.pageSource === "described") {
    const description = payload.pageText.trim();
    return { name: payload.name, url: payload.website, ...(description ? { description } : {}) };
  }
  return {
    name: payload.name,
    url: payload.website,
    // Empty rather than absent, so the prompt takes its "nothing is known"
    // branch instead of quietly describing a loading spinner.
    pageText: hasUsablePageText(payload.pageText) ? payload.pageText : undefined,
  };
}
