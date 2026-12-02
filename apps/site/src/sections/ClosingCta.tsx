import { startUrl } from "../appUrl";

export function ClosingCta() {
  return (
    <section className="section wrap rule-top" id="start">
      <div className="close">
        <h2>{"You already have the recording."}</h2>
        <p className="lede">
          {"Upload it and see what comes back. It takes less time than trimming the first thirty seconds by hand."}
        </p>
        <a className="btn btn--primary btn--lg" href={startUrl()} data-cta="closing">
          {"Make my first demo"}
        </a>
        <p style={{ fontSize: "var(--text-sm)", color: "var(--color-ink-4)" }}>{"Your first 3 videos are on us."}</p>
      </div>
    </section>
  );
}
