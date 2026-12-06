import { Footer } from "../sections/Footer";
import { Mark } from "../sections/Nav";
import { REPO_URL } from "../links";

/**
 * What GitHub Pages serves for an address the site does not have.
 *
 * Set like a policy page, reusing its layout and styles: a short header, a
 * plain explanation and two ways out.
 */
export function NotFound() {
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
        <h1>Page not found</h1>
        <p className="legal__sum">
          There is no page at this address. It may have moved, or the link may have a typo in it. Veyso is an
          open-source tool that turns a rough screen recording into a finished product video, and everything about it is
          on the home page and in the repository.
        </p>

        <p className="legal__back">
          <a href="/">← Back to veyso.io</a>
        </p>
        <p className="legal__back">
          <a href={REPO_URL}>Veyso on GitHub</a>
        </p>
      </main>

      <Footer />
    </>
  );
}
