import { useEffect, useRef, useState } from "react";
import { REPO_URL } from "../links";

/** The mark, drawn rather than fetched so the nav never waits on an image. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 1000 1000" aria-hidden="true">
      <defs>
        <filter id="vs-mark" x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
          <feDropShadow dx="-14" dy="13" stdDeviation="4" floodColor="#4C1F00" floodOpacity="1" />
        </filter>
      </defs>
      <rect width="1000" height="1000" fill="#FF6900" />
      <circle cx="499" cy="499" r="263" fill="#FFFFFF" filter="url(#vs-mark)" />
    </svg>
  );
}

// The middle column of each row used to be a translation key. With one language
// it was a second name for the thing beside it.
// Named for what a visitor gets from each one rather than for what the section
// is. "Features" and "Example" are labels for us; "What it can do" and "See how
// it is done" are the questions somebody scanning a nav is actually asking.
// The third field marks a link shown only on a wide screen: eight links do not
// fit beside the button at the width the rail first appears, and the six that
// were there before are the ones a narrower screen keeps.
const LINKS: Array<[string, string, boolean?]> = [
  ["#how", "How it works"],
  ["#launch", "Launch films", true],
  ["#languages", "Languages", true],
  ["#features", "What it can do"],
  ["#example", "See how it is done"],
  ["#who", "Who it is for"],
  ["#run", "Run it yourself"],
  ["#faq", "FAQ"],
];

export function Nav() {
  const [stuck, setStuck] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);

  // The hairline appears only once the page has actually moved.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const observer = new IntersectionObserver((entries) => setStuck(!entries[0]?.isIntersecting), {
      rootMargin: "-8px 0px 0px 0px",
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div ref={sentinel} aria-hidden="true" />
      <header className={`nav${stuck ? " is-stuck" : ""}`}>
        <div className="nav__inner">
          <a className="brand" href="#top" aria-label="Veyso — home">
            <Mark className="brand__mark" />
            <span>Veyso</span>
          </a>

          <nav className="nav__rail" aria-label="Sections">
            {LINKS.map(([href, label, wide]) => (
              <a className={`nav__link${wide ? " nav__link--wide" : ""}`} href={href} key={href}>
                {label}
              </a>
            ))}
          </nav>

          <div className="nav__end">
            <a className="btn btn--primary" href={REPO_URL} target="_blank" rel="noreferrer" data-cta="nav">
              {"GitHub"}
            </a>
          </div>
        </div>
      </header>
    </>
  );
}
