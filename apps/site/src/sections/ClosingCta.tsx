import { QUICK_START, REPO_URL } from "../links";

export function ClosingCta() {
  return (
    <section className="section wrap rule-top" id="start">
      <div className="close">
        <h2>{"You already have the recording."}</h2>
        <p className="lede">
          {
            "Run Veyso, upload it and see what comes back. It takes less time than trimming the first thirty seconds by hand."
          }
        </p>
        <pre className="code" aria-label="Quick start">
          <code>{QUICK_START.join("\n")}</code>
        </pre>
        <a className="btn btn--primary btn--lg" href={REPO_URL} target="_blank" rel="noreferrer" data-cta="closing">
          {"Get it on GitHub"}
        </a>
      </div>
    </section>
  );
}
