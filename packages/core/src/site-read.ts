/** Why a site could not be read, as the launch wizard words it. */

/** Statuses that bot protection answers with; the site is up, it just won't talk to us. */
export const BLOCKED_STATUSES: ReadonlySet<number> = new Set([401, 403, 429, 503]);

/** The address itself is wrong, so there was nothing to read or look up. */
export const BAD_ADDRESS_CODES: ReadonlySet<string> = new Set([
  "site_unreachable",
  "bad_url",
  "bad_scheme",
  "not_public",
  "unresolvable",
]);
