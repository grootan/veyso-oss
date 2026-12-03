import { useEffect } from "react";
import { Mark } from "../sections/Nav";
import { Footer } from "../sections/Footer";
import { LAST_UPDATED, type Policy } from "./content";

/**
 * One policy, set as a document rather than as a section of the marketing page.
 *
 * Narrower than the page it links from, and with its own spare header: somebody
 * here is reading, not being sold to, and the nav rail of a landing page would
 * only invite them back out of a document they came to finish.
 */
export function LegalPage({ policy }: { policy: Policy }) {
  // The title is what a bookmark and a shared link carry, so it is worth
  // setting even on a site with no router to do it.
  useEffect(() => {
    const previous = document.title;
    document.title = `${policy.title} — Veyso`;
    return () => {
      document.title = previous;
    };
  }, [policy.title]);

  return (
    <>
      <header className="legal__top">
        <div className="wrap">
          <a className="brand" href="/" aria-label="Veyso — home">
            <Mark className="brand__mark" />
            <span>Veyso</span>
          </a>
        </div>
      </header>

      <main id="main" className="legal wrap">
        <h1>{policy.title}</h1>
        <p className="legal__sum">{policy.summary}</p>
        <p className="legal__date">Last updated: {LAST_UPDATED}</p>

        {policy.clauses.map((clause) => (
          <section className="legal__clause" key={clause.heading}>
            <h2>{clause.heading}</h2>

            {clause.body.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}

            {clause.list ? (
              <ul className="legal__list">
                {clause.list.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}

            {clause.table ? (
              // Wrapped, because a two-column table of sentences is the one
              // thing on these pages that cannot be made narrow enough.
              <div className="legal__scroll">
                <table className="legal__table">
                  <thead>
                    <tr>
                      <th scope="col">{clause.table.head[0]}</th>
                      <th scope="col">{clause.table.head[1]}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clause.table.rows.map(([what, why]) => (
                      <tr key={what}>
                        <th scope="row">{what}</th>
                        <td>{why}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        ))}

        <p className="legal__back">
          <a href="/">← Back to veyso.io</a>
        </p>
      </main>

      <Footer />
    </>
  );
}
