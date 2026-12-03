import type { ReactNode } from "react";

/**
 * A whole product rather than a polish step: a heading, the one sentence that
 * says what it is, a picture of it working, and the four facts somebody
 * deciding needs.
 *
 * Shared by the launch film, languages and sharing sections so the three read
 * as siblings. The points are a definition list because each is a claim and
 * its evidence, which is what a `dt`/`dd` pair is for.
 */
export function Showcase({
  id,
  heading,
  lede,
  art,
  points,
  note,
  children,
}: {
  id: string;
  heading: string;
  lede: string;
  art: ReactNode;
  points: Array<[string, string]>;
  note?: string;
  /** Anything that belongs under the picture and the points, such as a full list. */
  children?: ReactNode;
}) {
  return (
    <section className="section wrap rule-top" id={id}>
      <h2>{heading}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {lede}
      </p>
      <div className="show">
        {art}
        <dl className="show__points">
          {points.map(([head, body]) => (
            <div key={head}>
              <dt>{head}</dt>
              <dd>{body}</dd>
            </div>
          ))}
        </dl>
      </div>
      {children}
      {note ? <p className="show__note">{note}</p> : null}
    </section>
  );
}
