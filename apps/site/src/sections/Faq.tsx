import { useState } from "react";

/**
 * Exported, because the FAQPage schema is generated from this array rather than
 * written out again. Two copies of an answer is one copy that goes stale, and
 * an answer engine quoting the stale one is the whole risk being managed here.
 */
export const QUESTIONS: Array<[string, string]> = [
  [
    "Is it really free?",
    "Yes. Veyso is open source under the MIT licence, and there is no paid tier. The AI providers it calls charge you directly, on your own keys, and each project shows an estimate of what it spent. To try it with no keys at all, set PROVIDERS=mock in .env and it runs on mock providers, which costs nothing.",
  ],
  [
    "What do I need to run it?",
    "Docker, and a clone of the repository. FFmpeg, Chromium and Postgres all run in containers. A narrated video needs keys for OpenAI (transcription), Anthropic (the script) and ElevenLabs (narration, plus a narrator voice id); Gemini, which reads the screen, is optional. To walk the whole flow with no keys, set PROVIDERS=mock in .env.",
  ],
  [
    "What if it cuts something I needed?",
    "It removes dead air, mis-clicks and sections you covered twice — the parts nobody watches. When Veyso narrates, it also looks at the screen a second at a time, so a wait you talked over goes too. Nothing is decided behind your back: every cut is laid out scene by scene before it is applied, and you can nudge a window, pin a stretch so it is never dropped, or keep a whole scene. The original recording is never altered, so the worst case is asking for the cut again.",
  ],
  [
    "Does the AI voice sound like a robot?",
    "Judge it yourself rather than take our word for it — the finished video at the top of this page is one, narration and all. Drag the handle and the raw side is silent, because that is what was recorded; everything you hear on the other side was written and spoken by Veyso.",
  ],
  [
    "Do I have to record it in Chrome?",
    "No. Upload a recording you already have — MP4, MOV, WebM, MKV or AVI, up to 500MB — and the whole pipeline runs on it. The Chrome recorder is worth it if you have the choice: it captures what you clicked as well as what was on screen, which is what lets the zoom find the right thing without anyone marking it up afterwards. It is on the Chrome Web Store, and everything else works the same either way.",
  ],
  [
    "Why not just edit it myself?",
    "You can, and for one video you probably should. The arithmetic changes at the third: a ten-minute recording is roughly an hour of cutting, writing and recording narration, every time the product changes. Veyso does that pass in minutes and gives you the timeline afterwards, so editing by hand stays available — it just stops being the only option.",
  ],
  [
    "Can I make a video without recording anything?",
    "Yes — a launch film. Give Veyso your website or a few sentences about the product, pick one of ten styles and a length from 16 to 70 seconds, and it writes the voice-over and animates a film around it in your brand's logo, colours and typeface. It usually takes about ten minutes, and you do not have to wait on the page.",
  ],
  [
    "Which languages can a video be made in?",
    "The source is English, and eleven more can be added. German, French, Spanish, Japanese, Korean, Thai and Turkish get everything Veyso adds: the voice, subtitles, cards, captions and callouts, and every word in a launch film. Arabic, Hindi, Tamil and Telugu get the voice and subtitles. Your product's name, and the names Veyso finds in the script, stay as written. Recorded screens stay as recorded.",
  ],
  [
    "How do I share it?",
    "Download the MP4, or publish it. A published video gets its own page and an embed code for your site; the player switches language and starts in the viewer's own when the video has it. You can see views and how far people watched, ask for an email first if you want to, and unpublish it whenever you like. Viewers have to be able to reach your Veyso, for example behind your own authenticating proxy or a VPN.",
  ],
  [
    "Who owns the finished video?",
    "You do. Your recording, the script written from it and the finished video are yours; Veyso runs the pipeline and keeps no claim on what comes out of it.",
  ],
];

/** The panel animates on grid-template-rows rather than height, so it eases
 *  open without needing a measured pixel value. */
function Item({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`faq__item${open ? " is-open" : ""}`}>
      <button className="faq__q" type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>{q}</span>
        <span className="faq__sign" aria-hidden="true">
          +
        </span>
      </button>
      <div className="faq__a">
        <div className="faq__inner">
          <p>{a}</p>
        </div>
      </div>
    </div>
  );
}

export function Faq() {
  return (
    <section className="section wrap rule-top" id="faq">
      <h2>{"Before you ask"}</h2>
      <div className="faq" style={{ marginTop: "var(--space-xl)" }}>
        {QUESTIONS.map(([q, a]) => (
          <Item key={q} q={q} a={a} />
        ))}
      </div>
    </section>
  );
}
