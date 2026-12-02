import type { LaunchBrief } from "./launch.js";

/**
 * The words on a template film's picture: the brief Veyso's own template drew
 * it from, read field by field and put back translated. (A page the model
 * wrote is never edited: its words are read off the screen and swapped as it
 * draws — see `screenWordsCore`.)
 */

const LETTER = /\p{L}/u;

/** Where a brief's words are, by path; the product's name and address are not words to translate. */
function briefPaths(brief: LaunchBrief): { id: string; english: string }[] {
  const out: { id: string; english: string }[] = [{ id: "brief:tagline", english: brief.product.tagline }];
  brief.hook.forEach((line, i) => out.push({ id: `brief:hook.${i}`, english: line.text }));
  brief.problem.forEach((line, i) => out.push({ id: `brief:problem.${i}`, english: line.text }));
  out.push({ id: "brief:turn", english: brief.turn.text });
  brief.steps.forEach((step, i) => {
    out.push({ id: `brief:steps.${i}.label`, english: step.label });
    out.push({ id: `brief:steps.${i}.caption`, english: step.caption });
  });
  brief.proof.forEach((point, i) => {
    if (point.stat) out.push({ id: `brief:proof.${i}.stat`, english: point.stat });
    out.push({ id: `brief:proof.${i}.label`, english: point.label });
  });
  out.push({ id: "brief:close", english: brief.close });
  return out.filter((one) => LETTER.test(one.english));
}

export function briefTextSlots(brief: LaunchBrief): { id: string; english: string }[] {
  return briefPaths(brief);
}

/**
 * The brief with its words translated. An accent the model marked in a line
 * is a word of the English; a translated line has no accent rather than a
 * wrong one.
 */
export function withBriefTexts(brief: LaunchBrief, texts: ReadonlyMap<string, string>): LaunchBrief {
  const pick = (id: string, english: string, max: number) => {
    const text = texts.get(id)?.trim();
    return text ? [...text].slice(0, max).join("") : english;
  };
  const line = (id: string, value: LaunchBrief["turn"]) => {
    const text = pick(id, value.text, 90);
    return text === value.text ? value : { ...value, text, accent: undefined };
  };
  return {
    ...brief,
    product: { ...brief.product, tagline: pick("brief:tagline", brief.product.tagline, 70) },
    hook: brief.hook.map((one, i) => line(`brief:hook.${i}`, one)),
    problem: brief.problem.map((one, i) => line(`brief:problem.${i}`, one)),
    turn: line("brief:turn", brief.turn),
    steps: brief.steps.map((step, i) => ({
      label: pick(`brief:steps.${i}.label`, step.label, 24),
      caption: pick(`brief:steps.${i}.caption`, step.caption, 60),
    })),
    proof: brief.proof.map((point, i) => ({
      ...(point.stat ? { stat: pick(`brief:proof.${i}.stat`, point.stat, 12) } : {}),
      label: pick(`brief:proof.${i}.label`, point.label, 44),
    })),
    close: pick("brief:close", brief.close, 50),
  };
}
