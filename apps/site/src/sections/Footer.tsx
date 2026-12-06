import { Mark } from "./Nav";
import { REPO_URL } from "../links";
import { COMPANY, SITE_VERSION, SUPPORT_EMAIL } from "../legal/content";

const LEGAL: Array<[string, string]> = [["/privacy", "Privacy"]];

export function Footer() {
  return (
    <footer className="foot">
      <div className="wrap">
        <div className="foot__lockup">
          <Mark className="foot__mark" />
          <p className="foot__say">{"Record it once. Ship it today."}</p>
        </div>

        <div className="foot__meta">
          <nav className="foot__links" aria-label="Legal">
            {LEGAL.map(([href, label]) => (
              <a className="foot__link" href={href} key={href}>
                {label}
              </a>
            ))}
          </nav>
          <a className="foot__link" href={REPO_URL}>
            {"GitHub"}
          </a>
          <a className="foot__link" href={`mailto:${SUPPORT_EMAIL}`}>
            {SUPPORT_EMAIL}
          </a>
        </div>

        {/* The year is written out rather than taken from the clock. A footer
            that reads 2027 on the first of January because a visitor's laptop
            says so is claiming a copyright date nobody set. */}
        <p className="foot__legal">{`Copyright © 2026 ${COMPANY} All Rights Reserved. · ${SITE_VERSION}`}</p>
      </div>
    </footer>
  );
}
