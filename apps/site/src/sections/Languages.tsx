import { LANGUAGES, type Language } from "@veyso/core";
import { Showcase } from "../components/Showcase";
import { LanguagesViz } from "../viz/ShowViz";

/**
 * Languages, for a demo or a launch film.
 *
 * Checked against `packages/core/src/languages.ts` (the eleven targets and the
 * seven that take the whole video) and `packages/core/src/keep-terms.ts`. The
 * product's own screens are recorded footage and are never translated: the
 * seven are "everything Veyso adds" rather than "the whole video", which read
 * as including them, and the note says so too.
 */
/**
 * Every language a video can be made in, read from the list the product uses,
 * so the page cannot offer one the app does not or miss one it adds.
 */
const TARGETS = LANGUAGES.filter((language) => language.code !== "en");
const GROUPS: Array<[string, Language[]]> = [
  ["Everything Veyso adds", TARGETS.filter((language) => language.wholeVideo)],
  ["Voice and subtitles", TARGETS.filter((language) => !language.wholeVideo)],
];

function LanguageList() {
  return (
    <div className="langs" role="group" aria-label="Languages supported">
      <p className="langs__from">
        {"From "}
        <b>English</b>
        {", into:"}
      </p>
      {GROUPS.map(([label, languages]) => (
        <div className="langs__group" key={label}>
          <h3>{label}</h3>
          <ul>
            {languages.map((language) => (
              <li key={language.code}>
                <span lang={language.code} dir={language.direction}>
                  {language.nativeName}
                </span>
                <small>{language.name}</small>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function Languages() {
  return (
    <Showcase
      id="languages"
      heading={"Ship the same demo in German, Japanese or Hindi without recording it again."}
      lede={
        "Eleven languages, from English. The narration is translated and spoken again, and the subtitles follow it word by word."
      }
      art={<LanguagesViz />}
      points={[
        [
          "Everything Veyso adds, or just the voice",
          "German, French, Spanish, Japanese, Korean, Thai and Turkish get everything Veyso adds: the voice, subtitles, cards, captions and callouts, and every word in a launch film. Arabic, Hindi, Tamil and Telugu get the voice and subtitles.",
        ],
        [
          "Your names stay your names",
          "Your product's name is never translated, and neither are the names Veyso finds in the script — brands, models, acronyms. The list is yours to change.",
        ],
        [
          "Read it before it is spoken",
          "Each translated line sits under its English. Change any of them, then voice it. Only a line you fix is revoiced.",
        ],
        [
          "Added when you want it",
          "A language is translated and spoken on your own keys when you ask for it, and exports as its own MP4 — or all of them at once.",
        ],
      ]}
      note={"Your product's own screens are footage, and stay as you recorded them."}
    >
      <LanguageList />
    </Showcase>
  );
}
