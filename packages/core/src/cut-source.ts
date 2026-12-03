import { readFrameJudgement } from "./frame-judgement.js";

/**
 * Where a project's cuts come from: the screen, or the transcript.
 *
 * Frames replace transcript cuts only while the presenter's own voice is off.
 * Frame cuts remove waits whether or not someone talks over them, which is the
 * point when narration replaces the audio and a broken sentence when it does not.
 */
export type CutSource = "frames" | "transcript";

/**
 * `CUT_SOURCE`, read once.
 *
 * `transcript` exists as an explicit value because a blank variable is not
 * always a way to turn something off: some deploy tooling skips blank values
 * rather than clearing one. `CUT_SOURCE=transcript` says it outright.
 *
 * Here rather than in the worker because the API needs the same answer: a voice
 * switch with frames off changes nothing, and must not queue a paid re-plan.
 */
export function readCutSourceSetting(env: Record<string, string | undefined> = process.env): CutSource {
  const raw = env.CUT_SOURCE?.trim().toLowerCase() ?? "";
  if (raw === "" || raw === "transcript") return "transcript";
  if (raw === "frames") return "frames";
  throw new Error(`CUT_SOURCE must be frames or transcript — got "${env.CUT_SOURCE}"`);
}

/**
 * Whether this project's cuts can come from the screen: frames switched on, and
 * scores saved for it.
 *
 * Never throws. The worker refuses a bad `CUT_SOURCE` at startup; a request
 * handler is the wrong place to find out, so here it reads as "not frames".
 */
export function frameCutsAvailable(
  frameJudgement: unknown,
  env: Record<string, string | undefined> = process.env,
): boolean {
  try {
    if (readCutSourceSetting(env) !== "frames") return false;
  } catch {
    return false;
  }
  return readFrameJudgement(frameJudgement) !== null;
}

/**
 * Whether switching the original voice on or off changes the cut.
 *
 * Only for a project that is cut and could be cut from frames: everywhere else
 * the cut follows the transcript either way, and re-planning it would spend a
 * model call to arrive at the same answer.
 */
export function voiceSwitchRecuts(
  project: { cutPlan: unknown; frameJudgement: unknown },
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(project.cutPlan) && frameCutsAvailable(project.frameJudgement, env);
}
