import {
  launchBriefSchema,
  launchSectionFramesFrom,
  launchTemplates,
  launchVersionTimeline,
  sectionBeats,
  withBriefTexts,
  type LaunchSectionKey,
  type ScreenWord,
  type StorageProvider,
} from "@veyso/core";
import { renderGeneratedPage, renderLaunchBrief, startAssetServer } from "@veyso/renderer";
import { inlineFontFaces } from "@veyso/remotion/fonts-inline";

/**
 * A launch film's picture drawn again with its words in another language.
 *
 * A page is drawn exactly as the film was — its code is never changed — and
 * each text read off its screen is swapped for its translation as the frame
 * is drawn; a brief is drawn with its fields translated. The motion and the
 * timing are the film's, under the language's voice. Throws when it cannot
 * be drawn; the language then keeps the English picture.
 */
export type DrawPicture = (input: {
  kind: "page" | "brief";
  /** The page's HTML, or the brief's JSON, as the film was drawn from it. */
  content: string;
  /** The look it was made in, which names its fonts; null draws with the first look's. */
  templateId: string | null;
  /** A page's words as they were read off its screen; `page:<n>` is the nth. Empty for a brief. */
  screenTexts: readonly ScreenWord[];
  /** The translated words, by id (`page:<n>`, `brief:<path>`). */
  texts: ReadonlyMap<string, string>;
  /** The language's voice, stored, for the render to play under the picture. */
  narrationKey: string;
  durationSeconds: number;
  /** A brief's sections as the English voice placed them; undefined draws the brief's own. */
  sections?: BriefSections;
  outputPath: string;
  storage: StorageProvider;
}) => Promise<void>;

type BriefSections = { key: LaunchSectionKey; from: number; durationInFrames: number }[];

/**
 * A brief film's sections as its English voice placed them, from the result
 * its job kept and the film's length — so the language is cut where the
 * English was and runs as long. Undefined when no timeline was kept, or it
 * found no six parts: the brief then draws its own fixed sections.
 */
export function briefSectionsFor(result: unknown, durationSeconds: number): BriefSections | undefined {
  const timeline = launchVersionTimeline(result);
  const beats = timeline ? sectionBeats(timeline, durationSeconds) : null;
  return beats ? launchSectionFramesFrom(beats) : undefined;
}

/** A page's words as [English, translation, typed out] entries, for the frame script to swap in. */
export function pageWords(
  screenTexts: readonly ScreenWord[],
  texts: ReadonlyMap<string, string>,
): [string, string, boolean][] {
  // Every text, a kept one as itself: matched exactly, it is never mistaken for the start of another.
  return screenTexts.map((word, index) => [word.text, texts.get(`page:${index}`) ?? word.text, word.typed]);
}

export const drawTranslatedPicture: DrawPicture = async (input) => {
  const assets = await startAssetServer(input.storage);
  try {
    const narrationUrl = `${assets.baseUrl}/${input.narrationKey}`;
    if (input.kind === "page") {
      const template = launchTemplates.find((one) => one.id === input.templateId) ?? launchTemplates[0]!;
      // The same faces the film was made with; a glyph they lack (Japanese,
      // Thai) is drawn by the worker's Noto fonts rather than as a box.
      const fontFaceCss = inlineFontFaces(Object.values(template.fonts), [400, 500, 700]);
      await renderGeneratedPage({
        html: input.content,
        fontFaceCss,
        durationInSeconds: input.durationSeconds,
        outputPath: input.outputPath,
        narrationUrl,
        words: pageWords(input.screenTexts, input.texts),
      });
      return;
    }
    const brief = withBriefTexts(launchBriefSchema.parse(JSON.parse(input.content)), input.texts);
    await renderLaunchBrief({ brief, outputPath: input.outputPath, narrationUrl, sections: input.sections });
  } finally {
    await assets.close();
  }
};
