import { CookieBanner } from "./legal/CookieBanner";
import { LegalPage } from "./legal/LegalPage";
import { NotFound } from "./legal/NotFound";
import { policyForPath } from "./legal/content";
import { StructuredData } from "./seo/StructuredData";
import { applyHead, headFor } from "./seo/head";
import { ClosingCta } from "./sections/ClosingCta";
import { DemoCompare } from "./sections/DemoCompare";
import { Faq } from "./sections/Faq";
import { Features } from "./sections/Features";
import { Footer } from "./sections/Footer";
import { Hero } from "./sections/Hero";
import { Languages } from "./sections/Languages";
import { LaunchFilms } from "./sections/LaunchFilms";
import { Nav } from "./sections/Nav";
import { RunItYourself } from "./sections/RunItYourself";
import { Share } from "./sections/Share";
import { Steps } from "./sections/Steps";
import { Trust } from "./sections/Trust";
import { WhoFor } from "./sections/WhoFor";
import { WorkedExample } from "./sections/WorkedExample";

/**
 * The page, in the order a visitor meets it: the claim, the demo that proves
 * it, how it works, what else it does, the other things it makes — a launch
 * film, the same video in other languages, a link to send — one worked example, who it is for, where
 * the footage goes, how to run it yourself, the objections, and the ask.
 */
export function App() {
  /**
   * One document beside the page, without a router.
   *
   * nginx already falls through to index.html for any path it cannot serve, so
   * a policy is a path this reads rather than a file to build. One comparison
   * is the whole of it; pulling in a routing library to answer a question with
   * two possible answers would cost more than it decides.
   *
   * Read once at render: these are real navigations, not in-page links, so
   * there is no history to listen to.
   */
  const policy = policyForPath(window.location.pathname);

  /**
   * Title, description and canonical, for this page rather than for the site.
   *
   * Read once and written once, like the path above: these are real
   * navigations, so the values cannot change without the document being
   * replaced. Not an effect — an effect fires after paint, and the prerenderer
   * takes its snapshot from the DOM.
   */
  const pathname = window.location.pathname;
  // Anything that is neither the page nor a policy. GitHub Pages serves its
  // 404.html for these, so the not-found page is a real response, not a guess.
  const home = pathname.replace(/\/+$/, "") === "" || pathname === "/index.html";
  const notFound = !policy && !home;
  applyHead(headFor(pathname, policy, notFound));
  if (notFound) return <NotFound />;
  if (policy) {
    return (
      <>
        <StructuredData pathname={pathname} />
        <LegalPage policy={policy} />
        <CookieBanner />
      </>
    );
  }

  return (
    <>
      <StructuredData pathname={pathname} />
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Nav />
      <main id="main">
        <Hero />
        <DemoCompare />
        <Steps />
        <LaunchFilms />
        <Languages />
        <Share />
        <Features />
        <WorkedExample />
        <WhoFor />
        <Trust />
        <RunItYourself />
        <Faq />
        <ClosingCta />
      </main>
      <Footer />
      <CookieBanner />
    </>
  );
}
