import { BeforeAfter } from "../components/BeforeAfter";

/**
 * A real recording and the real video it became, full width, directly under the
 * claim.
 *
 * No heading above it. The two pane labels and the caption already say what it
 * is, and a section heading here would put a third piece of furniture between
 * the headline and the one thing on the page that proves it.
 */
export function DemoCompare() {
  return (
    <section className="compare wrap" id="compare">
      <BeforeAfter />
    </section>
  );
}
