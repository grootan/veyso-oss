import { decodeEntities } from "./brand-scrape.js";

/**
 * A landing page reduced to the words a person would read.
 *
 * This exists because the meta description is not good enough to build a video
 * on. That tag is written for search engines, is frequently absent, and is as
 * often a keyword list as a sentence — and the one line describing the product
 * is the single most load-bearing input the whole feature has. Everything else
 * can be wrong and the film is still about the right thing; get this wrong and
 * it is a well-made video about nothing.
 *
 * So the body is read instead. Not parsed — stripped. A real parser would be
 * better at this and is not worth a dependency in a package the browser also
 * loads, because the output is going to a language model that is entirely
 * capable of reading slightly messy prose.
 */

/**
 * Elements whose contents are not prose, removed wholly.
 *
 * `script` and `style` are the obvious ones. `svg` matters more than it looks:
 * an icon set inlined into the page can be tens of kilobytes of path data with
 * the occasional `<title>` in it, which survives tag-stripping as a drift of
 * disconnected words.
 */
const STRIPPED = ["script", "style", "noscript", "template", "svg", "iframe", "head"];

/** How much of a page is worth sending. Roughly a thousand tokens. */
export const maxPageTextChars = 4000;

/**
 * Below this, the page had nothing to say.
 *
 * Not a hypothetical: a landing page that renders entirely in JavaScript
 * serves a markup shell with no prose at all, and veyso.io itself did exactly
 * that until recently. The caller needs to know the difference between "the
 * product is described here" and "this page is a loading spinner", because the
 * second one must not become a video about a loading spinner.
 */
export const minUsefulPageTextChars = 120;

export function readablePageText(html: string, limit: number = maxPageTextChars): string {
  let text = html;

  for (const tag of STRIPPED) {
    text = text.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}\\s*>`, "gi"), " ");
    // An unclosed one takes the rest of the document with it, which is what a
    // browser would do too.
    text = text.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*$`, "i"), " ");
  }

  text = text.replace(/<!--[\s\S]*?-->/g, " ");

  /**
   * Block elements become breaks before the tags go.
   *
   * Without this a heading runs into the paragraph beneath it and two separate
   * claims arrive as one ungrammatical sentence — "Ship faster than everWe
   * cut your demo" — which reads to a model as a typo rather than as structure.
   */
  text = text.replace(/<\/(p|div|section|h[1-6]|li|tr|article|header|footer|main|nav|blockquote)\s*>/gi, "\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");

  text = text.replace(/<[^>]+>/g, " ");
  text = decodeEntities(text);

  // Collapse, but keep paragraph breaks: they are the only structure left.
  text = text
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();

  if (text.length <= limit) return text;

  // Cut at a line end rather than mid-sentence, so the model is not handed a
  // fragment it has to guess the end of.
  const cut = text.slice(0, limit);
  const lastBreak = cut.lastIndexOf("\n");
  return (lastBreak > limit * 0.6 ? cut.slice(0, lastBreak) : cut).trim();
}

/** Whether a page said enough to describe the product from. */
export function hasUsablePageText(text: string): boolean {
  return text.trim().length >= minUsefulPageTextChars;
}
