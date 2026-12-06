import { useState } from "react";

/**
 * The five jobs this is bought to do.
 *
 * It replaces "Who this is not for", which qualified by exclusion — a good
 * device, but it asked a visitor to rule themselves out before anything had
 * told them what the thing was for. Naming the five teams that record a screen
 * for a living does the same qualifying work from the other side: somebody who
 * is not one of them can see that just as quickly, and somebody who is finds
 * their own job on the page.
 *
 * Each has a video slot rather than a video. The player renders only once
 * `video` is set — the same arrangement WorkedExample uses, and for the same
 * reason: a `<video>` with no source draws an opaque black box with dead
 * chrome, which looks like a bug rather than like something still to come.
 */
interface Audience {
  id: string;
  who: string;
  /** What they make with it — concrete enough to recognise, not a category. */
  what: string;
  /** The thing that is true of their recordings specifically. */
  why: string;
  video: string | null;
  poster: string | null;
}

const AUDIENCES: Audience[] = [
  {
    id: "education",
    who: "Customer education",
    what: "The how-to library nobody has time to re-record",
    why: "A help centre ages the moment the interface moves. Re-recording one take is an afternoon; re-cutting fifty is why the library stopped being true.",
    video: null,
    poster: null,
  },
  {
    id: "marketing",
    who: "Product marketing",
    what: "A launch video for every release, not just the big ones",
    why: "The feature that shipped on a Tuesday gets a changelog entry and no video, because a video means booking someone. This removes the booking.",
    video: null,
    poster: null,
  },
  {
    id: "sales",
    who: "Sales enablement",
    what: "The demo that answers the question this buyer asked",
    why: "A generic walkthrough covers everything and lands nothing. One recording per objection is only worth it when a recording costs minutes.",
    video: null,
    poster: null,
  },
  {
    id: "learning",
    who: "Learning and development",
    what: "Internal training that survives the next process change",
    why: "Onboarding material is written once and rots quietly. What keeps it honest is being cheap enough to redo when the process actually changes.",
    video: null,
    poster: null,
  },
  {
    id: "success",
    who: "Customer success",
    what: "A walkthrough for the customer, not for the market",
    why: "The answer to “how do we do this in our setup” is a two-minute recording. Typing it out instead is how the same question comes back next quarter.",
    video: null,
    poster: null,
  },
];

export function WhoFor() {
  const [openId, setOpenId] = useState(AUDIENCES[0].id);
  const open = AUDIENCES.find((a) => a.id === openId) ?? AUDIENCES[0];

  return (
    <section className="section wrap rule-top" id="who">
      <h2>{"Who it is for"}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {
          "Five teams that record a screen for a living. The work is the same shape every time — one take, too long, and nobody free to cut it."
        }
      </p>

      {/* A list that selects, rather than five stacked panels. All five names
          stay visible, which is what does the qualifying; only the one being
          read takes up the room. */}
      <div className="who">
        <ul className="who__list" role="tablist" aria-label="Who it is for">
          {AUDIENCES.map((audience) => (
            <li key={audience.id}>
              <button
                type="button"
                role="tab"
                id={`who-tab-${audience.id}`}
                aria-selected={audience.id === openId}
                aria-controls={`who-panel-${audience.id}`}
                className="who__name"
                onClick={() => setOpenId(audience.id)}
              >
                {audience.who}
              </button>
            </li>
          ))}
        </ul>

        <div className="who__panel" role="tabpanel" id={`who-panel-${open.id}`} aria-labelledby={`who-tab-${open.id}`}>
          <h3 className="who__what">{open.what}</h3>
          <p className="who__why">{open.why}</p>

          {open.video ? (
            <figure className="who__figure">
              {/* Keyed on the id so switching audiences swaps the source rather
                  than leaving the previous one playing under a new caption. */}
              <video
                key={open.id}
                controls
                playsInline
                preload="metadata"
                poster={open.poster ?? undefined}
                aria-label={`${open.who}: ${open.what}`}
              >
                <source src={open.video} type="video/mp4" />
              </video>
            </figure>
          ) : null}
        </div>
      </div>
    </section>
  );
}
