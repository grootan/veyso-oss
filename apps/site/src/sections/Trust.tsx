/** The question a visitor asks before running it: where does my unreleased product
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
    "It runs on your machine",
    "Veyso runs in containers on your own computer. Projects, recordings and finished videos stay on its disk, and nothing is sent to the Veyso team.",
  ],
  [
    "The models see frames, not your recording",
    "Working out what is on screen samples still frames where the picture changes, and deciding what to cut looks at one frame a second. The recording itself is never sent.",
  ],
  [
    "Only your providers, on your keys",
    "Transcription, scripting and narration go to the providers you configure, under the agreements you already hold. Set PROVIDERS=mock in .env and it runs on mock providers, with nothing sent.",
  ],
  [
    "Reachable from this machine only",
    "It listens on 127.0.0.1 and has no login. To share it, put it behind your own authenticating reverse proxy or a VPN.",
  ],
];

export function Trust() {
  return (
    <section className="section wrap rule-top" id="trust">
      <h2>{"Where your recordings go"}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {"You are recording a product that has not shipped yet. Reasonable of you to ask."}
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
