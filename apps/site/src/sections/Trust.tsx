/** The question a buyer asks before paying: where does my unreleased product
 *  footage actually go? Badges in a footer are not an answer, which is why
 *  there are none any more. */
/**
 * Only what can be pointed at in the product.
 *
 * Two claims that used to sit here are gone rather than filled in: whether
 * uploads train a model, and a retention window. Both are commitments about
 * what a company promises and what its providers' terms say — not facts about
 * this codebase — and a security section is the worst place on a page to guess.
 * They belong here once somebody can stand behind them.
 */
const POINTS: Array<[string, string]> = [
  [
    "Your recordings, in your account",
    "A project belongs to the account that made it. Nobody else's dashboard lists it, and asking for it by its address does not work either — it answers as though it were not there.",
  ],
  [
    "The models see frames, not your recording",
    "Working out what is on screen samples still frames where the picture changes, and deciding what to cut looks at one frame a second. The recording itself is never sent.",
  ],
  [
    "Served over HTTPS, start to finish",
    "The upload, the editor and the finished video all travel encrypted. Media is served through short-lived links rather than public addresses.",
  ],
  [
    "Your own provider keys — coming soon",
    "Running against your own accounts for transcription, scripting and narration, so the work happens under agreements you already hold. Not available yet; it arrives with self-hosting.",
  ],
];

export function Trust() {
  return (
    <section className="section wrap rule-top" id="trust">
      <h2>{"Where your recordings go"}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {"You are uploading a product that has not shipped yet. Reasonable of you to ask."}
      </p>
      <ul className="trust" style={{ marginTop: "var(--space-xl)" }}>
        {POINTS.map(([head, body]) => (
          <li key={head}>
            <b>{head}</b>
            <span>{body}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
