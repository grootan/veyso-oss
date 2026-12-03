/**
 * Where this site lives, for the tags that have to say so out loud.
 *
 * Not `window.location.origin`, and that is the whole point. The same image is
 * served on veyso.io, on www.veyso.io, and on a .fly.dev hostname; a page that
 * declares itself canonical wherever it happens to be running tells a search
 * engine that three hosts are three sites, which is the duplicate it was meant
 * to prevent. nginx already redirects www to the apex — this covers the rest.
 *
 * It is a constant rather than a value from `config.js` because it is not a
 * deployment setting. `appUrl` genuinely varies: the site points at whichever
 * Veyso it belongs to. The canonical domain of the marketing site is the
 * marketing site's identity, and a staging copy that claimed a different one
 * would be claiming to be a different product.
 *
 * Stated in three places, which is two more than anyone would like:
 *
 *   - here, for `<link rel="canonical">`
 *   - `index.html`, for `og:url` and the image URLs — static tags in a static
 *     file, which no module can reach
 *   - `public/sitemap.xml`, because a `<loc>` must be absolute
 *
 * `tests/site-crawlability.test.ts` fails if any of them disagree. That test
 * exists because they did disagree: every Open Graph tag pointed at veyso.com,
 * a domain that does not resolve, for as long as the site has been up. The
 * comment above those tags even warned that they would need changing if the
 * domain ever did — and then it changed, and nothing read the comment.
 */
export const SITE_ORIGIN = "https://veyso.io";

/**
 * The canonical URL for a path on this site.
 *
 * Self-referencing per route, which is the part that matters: one canonical
 * pointing at the homepage from every page would tell a search engine the
 * policies are duplicates of it and should be dropped from the index. A wrong
 * canonical is worse than no canonical, which is why there was no canonical
 * until there was somewhere correct to point it.
 *
 * Trailing slashes are normalised away except at the root, so `/privacy/` and
 * `/privacy` — both of which nginx serves, and `policyForPath` already treats
 * as the same document — resolve to one address rather than two.
 */
export function canonicalFor(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return `${SITE_ORIGIN}${trimmed === "" ? "/" : trimmed}`;
}
