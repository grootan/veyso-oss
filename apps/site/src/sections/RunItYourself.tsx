import { QUICK_START, README_URL, SECURITY_URL } from "../links";

/**
 * Which key does what, the same facts as the README's Providers table.
 * Nothing here is required to try it: without keys the app runs on mock
 * providers, which is enough to go through the whole flow.
 */
const KEYS: Array<[string, string]> = [
  ["Anthropic", "writes the script. Needed for real output."],
  ["OpenAI", "transcribes what you said."],
  ["ElevenLabs", "narrates."],
  ["Gemini", "reads the screen."],
];

export function RunItYourself() {
  return (
    <section className="section wrap rule-top" id="run">
      <h2>{"Run it yourself"}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {"Four commands and Docker. Then open http://localhost:8080."}
      </p>

      <pre className="code" aria-label="Quick start" style={{ marginTop: "var(--space-xl)" }}>
        <code>{QUICK_START.join("\n")}</code>
      </pre>

      <ul className="trust" style={{ marginTop: "var(--space-xl)" }}>
        <li>
          <b>{"Keys, and what each one does"}</b>
          <span>
            {KEYS.map(([name, job], i) => (
              <span key={name}>
                {i > 0 ? " " : null}
                {name} {job}
              </span>
            ))}
            {" With no keys it runs on mock providers, enough to try the whole flow."}
          </span>
        </li>
        <li>
          <b>{"What it costs"}</b>
          <span>
            {
              "The software is free. You pay the providers directly, on your own keys, and each project shows an estimate of what it spent."
            }
          </span>
        </li>
        <li>
          <b>{"No login"}</b>
          <span>
            {
              "It answers only the machine it runs on. To share it, put it behind your own authenticating proxy or VPN. "
            }
            <a href={SECURITY_URL} target="_blank" rel="noreferrer">
              {"Read the security notes."}
            </a>
          </span>
        </li>
      </ul>

      <p className="lede" style={{ marginTop: "var(--space-xl)" }}>
        <a href={README_URL} target="_blank" rel="noreferrer">
          {"The README has everything else."}
        </a>
      </p>
    </section>
  );
}
