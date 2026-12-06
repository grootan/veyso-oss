import { QUICK_START, README_URL, SECURITY_URL } from "../links";

/**
 * Which key does what, the same facts as the README's Providers table.
 * A narrated run needs OpenAI, Anthropic and ElevenLabs (plus a narrator
 * voice id); Gemini is optional. To try the whole flow with no keys, set
 * PROVIDERS=mock in .env.
 */
const KEYS: Array<[string, string]> = [
  ["Anthropic", "writes the script."],
  ["OpenAI", "transcribes what you said."],
  ["ElevenLabs", "narrates, and needs a voice id (ELEVENLABS_VOICE_ID)."],
  ["Gemini", "reads the screen, and is optional."],
];

export function RunItYourself() {
  return (
    <section className="section wrap rule-top" id="run">
      <h2>{"Run it yourself"}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {"Four commands and Docker. Then open http://localhost:8080."}
      </p>

      <pre className="code" tabIndex={0} style={{ marginTop: "var(--space-xl)" }}>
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
            {
              " A narrated video needs OpenAI, Anthropic and ElevenLabs. To try the whole flow with no keys, set PROVIDERS=mock in .env."
            }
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
