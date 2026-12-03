import {
  hasUsableSpeech,
  limits,
  narrationWordBudget,
  SPEAKING_WORDS_PER_SECOND,
  purposeGuidance,
  type AnalysedScene,
  type CutCandidate,
  type NarrationWindowInput,
  type ScriptInput,
  type TranscriptSegment,
} from "@veyso/core";

export const SCRIPT_SYSTEM_PROMPT = `You rewrite raw screen-recording transcripts into clean narration for a product demo video.

Rules:
- Keep the same order of events as the recording. Never invent steps that are not in the transcript.
- Split the narration into scenes that line up with what is happening on screen.
- Each scene's sourceStart/sourceEnd must fall inside the recording and must not overlap the next scene.
- Keep each scene to one or two sentences a narrator can read in the time available. A word budget is given below; treat it as a limit rather than a target, because narration that overruns the recording is cut short mid-sentence.
- Return JSON only, matching the requested schema exactly.

Use "you" (never "I" or "we"). Write in plain, conversational language — like you're talking to someone, not writing a document. Keep sentences short. Cut filler words, repetition, and any rambling.

Do not add an introduction or conclusion unless the original transcript already includes one. Do not include step numbers. Do not change the meaning or leave out any actual steps or instructions.

The output should sound natural when read aloud.

Say each thing once. People narrating their own screen circle back and restate
what they just did — "it generates the report" three or four times over a
minute. Those are one beat, not three. Merge them into a single scene spanning
the whole stretch the idea is on screen, and never tell the viewer something
they have already been told. Prefer fewer, longer scenes over many short ones;
read the finished scenes back in order and make sure they sound like one person
talking, not a list.

Also name the video. Return "cards" with a short title for the opening card, an
optional line under it, and a closing line — written from what the recording
actually shows, not from its filename. A title is a few words, not a sentence.
If the recording does not tell you enough to write one honestly, leave the field
out; an empty card someone finishes is better than a confident wrong one.`;

/** The JSON Schema handed to the model. Kept in sync with `generatedScriptSchema`. */
export const SCRIPT_JSON_SCHEMA = {
  type: "object",
  properties: {
    scenes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Stable id, e.g. scene-1" },
          script: { type: "string", description: "Narration for this scene" },
          sourceStart: { type: "number", description: "Seconds into the recording" },
          sourceEnd: { type: "number", description: "Seconds into the recording" },
        },
        required: ["id", "script", "sourceStart", "sourceEnd"],
        additionalProperties: false,
      },
    },
    cards: {
      type: "object",
      description:
        "Words for the title and closing cards. Omit any you cannot write honestly from what you were given.",
      properties: {
        headTitle: { type: "string", description: "What this video is, in a few words" },
        headSubtitle: { type: "string", description: "One short line under it" },
        endTitle: { type: "string", description: "A closing line" },
      },
      additionalProperties: false,
    },
  },
  required: ["scenes"],
  additionalProperties: false,
} as const;

/**
 * Builds the user turn. Segments are trimmed to the transcript limit so a long
 * recording cannot blow past the model's context or the configured ceiling.
 */
/**
 * Writing for a recording nobody spoke over.
 *
 * A separate prompt rather than a clause in the other one, because the two ask
 * for genuinely different work: the first rewrites words that exist, and its
 * central rule — never invent a step that is not in the transcript — is what
 * keeps it honest. Handed no transcript it correctly produces nothing, which
 * is why a silent recording ended with no narration at all.
 *
 * This one writes from what the screen was seen to do, and carries the same
 * rule pointed at the descriptions instead. Everything else is deliberately
 * identical, so the two cannot drift into two different house styles.
 */
export const SCREEN_SCRIPT_SYSTEM_PROMPT = `You write narration for a screen recording that has no commentary on it, from a description of what happens on screen.

Rules:
- Keep the same order of events as the recording. Never invent a step that is not in the descriptions.
- Write one or two sentences per scene. Say what the viewer is watching happen, in the present tense.
- A word budget is given below. Treat it as a limit rather than a target: narration that overruns the recording is cut short mid-sentence.
- Address the viewer directly where it reads naturally, the way a person demonstrating something would.
- Do not describe the description. "The user clicks Generate" is a caption; "Click Generate, and it starts building the report" is narration.
- Do not mention the recording, the screen, or the fact that this is a demo.
- Each scene's sourceStart/sourceEnd must be the times of the scene it was written from.
- Say nothing about a stretch you were told nothing about.`;

/**
 * Which set of writing rules this recording needs.
 *
 * A hand-written prompt always wins; otherwise the source decides. Kept here
 * rather than in each provider so the three cannot answer it differently.
 */
export function scriptSystemPrompt(input: ScriptInput): string {
  // Somebody who wrote their own instructions has said what they want. Adding
  // ours underneath would be overruling them quietly.
  const custom = input.systemPrompt?.trim();
  if (custom) return custom;

  const base = spokenOver(input) ? SCRIPT_SYSTEM_PROMPT : SCREEN_SCRIPT_SYSTEM_PROMPT;

  // Appended to the house style rather than mixed into the user turn: what kind
  // of video this is changes *how* to write, which is what the system prompt is
  // for. A bare "Purpose: walkthrough" in the context would be a category the
  // model has to interpret; this is the direction that category implies.
  const guidance = purposeGuidance(input.purpose);
  return guidance ? `${base}\n\n${guidance}` : base;
}

/**
 * Whether anybody actually talked over this recording.
 *
 * Not `segments.length > 0`. A transcriber handed a silent screen recording
 * returns confident nonsense rather than nothing — eleven segments of Chinese
 * across a 6:33 take, the same two characters seven times — and that cleared a
 * length check easily. The rewrite prompt was then asked to rewrite noise, and
 * its one honest option, "never invent steps that are not in the transcript",
 * had nothing to hold on to.
 *
 * Both callers ask the same way, so the prompt and the words it is given can
 * never come from different answers to this question.
 */
function spokenOver(input: ScriptInput): boolean {
  return hasUsableSpeech(input.transcript.segments, input.durationSeconds ?? 0);
}

export function buildScriptPrompt(input: ScriptInput): string {
  const maxScenes = Math.min(input.maxScenes ?? 40, limits.maxScenes);
  const lines: string[] = [
    `Project: ${input.projectName}`,
    input.tone ? `Tone: ${input.tone}` : "Tone: clear and friendly",
    input.audience ? `Audience: ${input.audience}` : "Audience: someone new to the product",
    `Produce at most ${maxScenes} scenes.`,
  ];

  /**
   * The budget, in the units the writing is done in.
   *
   * Seconds are the constraint but words are the lever, so both are given: the
   * seconds so the figure can be sanity-checked against the timestamps below,
   * and the words because that is what a writer can actually count.
   *
   * Left out when the length is unknown rather than guessed at — an invented
   * budget would be obeyed just as carefully as a real one.
   */
  if (input.durationSeconds && input.durationSeconds > 0) {
    lines.push(
      `Recording length: ${input.durationSeconds.toFixed(1)} seconds. The narration is spoken over it and ` +
        `cannot be longer than it is.`,
      `At ${SPEAKING_WORDS_PER_SECOND} words a second that is about ${narrationWordBudget(input.durationSeconds)} ` +
        `words in total, across all scenes. Going over means the last lines are cut off.`,
    );
  }

  if (input.instructions) lines.push(`Extra instructions from the user: ${input.instructions}`);

  // No transcript means the descriptions are the source, not the context, so
  // they lead — and the "Transcript" heading is left out rather than printed
  // over an empty list, which reads as a transcript that failed to arrive.
  const spoken = spokenOver(input);
  if (!spoken) {
    lines.push("", "What happens on screen:");
    for (const scene of (input.visualScenes ?? []).slice(0, 80)) {
      const actions = scene.actions.length > 0 ? ` Actions: ${scene.actions.join("; ")}.` : "";
      lines.push(`[${scene.start.toFixed(2)} - ${scene.end.toFixed(2)}] ${scene.description}${actions}`);
    }
    return lines.join("\n");
  }

  lines.push("", "Transcript with timestamps:");
  let budget = limits.maxTranscriptLength;
  for (const segment of input.transcript.segments) {
    const line = `[${segment.start.toFixed(2)} - ${segment.end.toFixed(2)}] ${segment.text.trim()}`;
    if (budget - line.length < 0) {
      lines.push("… transcript truncated to stay within limits …");
      break;
    }
    budget -= line.length;
    lines.push(line);
  }

  if (input.removedSpeech && input.removedSpeech.length > 0) {
    lines.push(
      "",
      "Also said over footage that has been cut from the video. Background only: do not describe it as " +
        "happening on screen, but keep any advice it gives if it still helps the viewer.",
    );
    for (const segment of input.removedSpeech) lines.push(`- "${segment.text.trim()}"`);
  }

  return lines.join("\n");
}

/**
 * Models occasionally wrap JSON in prose or a code fence even when asked not to.
 * This pulls out the first balanced object rather than trusting the whole string.
 */
export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  const start = candidate.indexOf("{");
  if (start === -1) throw new Error("model response contained no JSON object");

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i += 1) {
    const char = candidate[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === '"') inString = !inString;
    if (inString) continue;
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return JSON.parse(candidate.slice(start, i + 1));
    }
  }
  throw new Error("model response contained an unterminated JSON object");
}

/**
 * Asks which stretches of the recording are not worth watching.
 *
 * Framed as "what would you skip" rather than "what matters", because the
 * second question invites a model to justify keeping everything. The bias is
 * deliberately conservative: a cut that removes something the viewer needed is
 * far worse than a boring second left in, and the user can always cut more.
 */
export const CUT_SYSTEM_PROMPT = `You are editing a screen recording. You are given a list of removable stretches, each with an id.

Every stretch on the list has already been checked: nothing is spoken and nothing is clicked inside any of them. They are all safe to remove. Your job is only to decide which ones a viewer would actually want skipped.

Return the id of every stretch that should go. Typically:
- Long waits while something loads, generates, uploads or saves.
- Dead air where nothing happens on screen.
- A pause after one step is finished and before the next one starts.

Keep a stretch when:
- Something on screen is worth reading, and the viewer needs the time to read it.
- It is short enough that removing it would make the video feel clipped.

You cannot invent a range of your own, and you cannot remove anything that is not on the list. If none of them should go, return an empty list.

Return JSON only, matching the requested schema exactly.`;

/** The JSON Schema for a cut plan. Kept beside the prompt that asks for it. */
export const CUT_JSON_SCHEMA = {
  type: "object",
  properties: {
    remove: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "The id of a stretch from the list" },
          reason: { type: "string", description: "Why this stretch should go, in a few words" },
        },
        required: ["id", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["remove"],
  additionalProperties: false,
} as const;

/**
 * The question, as a short multiple choice.
 *
 * Each stretch carries the words either side of it and, when the analysis has
 * run, what was on screen during it — choosing between bare timestamps is the
 * same blind guess that produced the wrong-side cuts in the first place.
 */
export function buildCutPrompt(input: {
  durationSeconds: number;
  candidates: readonly CutCandidate[];
  transcript: { segments: TranscriptSegment[] };
  /** What the vision pass saw. The signal the cut step never used to receive. */
  visualScenes?: AnalysedScene[];
}): string {
  const lines: string[] = [`Recording length: ${input.durationSeconds.toFixed(2)} seconds.`, ""];

  if (input.candidates.length === 0) {
    lines.push("This recording has no removable stretches — there is nothing to choose from.");
    return lines.join("\n");
  }

  lines.push(
    "Removable stretches. Nothing is spoken and nothing is clicked inside any of them.",
    "Return the id of each one that should be removed.",
    "",
  );

  const segments = [...input.transcript.segments].sort((a, b) => a.start - b.start);

  for (const candidate of input.candidates) {
    lines.push(
      `${candidate.id}  ${candidate.start.toFixed(2)}-${candidate.end.toFixed(2)}  (${candidate.duration.toFixed(1)}s)`,
    );

    const before = [...segments].reverse().find((segment) => segment.end <= candidate.start + 0.01);
    const after = segments.find((segment) => segment.start >= candidate.end - 0.01);
    if (before) lines.push(`  said before: "${before.text.trim()}"`);
    if (after) lines.push(`  said after: "${after.text.trim()}"`);

    // Any scene overlapping the stretch describes what is on screen while it
    // runs, which is the whole reason a still picture can be judged at all.
    for (const scene of (input.visualScenes ?? [])
      .filter((scene) => scene.start < candidate.end && scene.end > candidate.start)
      .slice(0, 2)) {
      lines.push(`  on screen: ${scene.description}`);
    }

    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

export const WINDOW_SYSTEM_PROMPT = `You are choosing which seconds of a screen recording each line of narration should play over.

Nobody spoke over this recording, so the video is being cut down to the length of the script written for it. For each scene you are given the line, the stretch of recording that scene covers, what was on screen during it, and the moments something was clicked.

For every scene, return the start and end second of the window that line should play over.

Rules:
- The window must be inside that scene's own stretch. Never name a time outside it.
- It must be at least as long as the line takes to say, or the voice outlives the picture.
- It may be longer when the scene earns it — a stretch where several things happen deserves more room than one where nothing does. Do not stretch it just to keep footage; anything past roughly twice the line is kept rather than cut, which defeats the point.
- Start it where the thing the line describes actually begins to happen — the click landing, the panel opening, the result appearing.
- Avoid opening on a page loading, an empty state, or a spinner. A scene begins where the script decided one idea ends, which is often before anything has happened.
- End it on a settled frame rather than mid-movement, so the join to the next scene does not jump.

Give a short reason and how sure you are. Be honest; a low number is useful.

Return JSON only, matching the requested schema exactly.`;

/** The JSON Schema for a set of window choices. Kept beside the prompt asking for it. */
export const WINDOW_JSON_SCHEMA = {
  type: "object",
  properties: {
    windows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          sceneId: { type: "string", description: "The scene this window is for" },
          start: { type: "number", description: "Seconds into the recording" },
          end: { type: "number", description: "Seconds into the recording" },
          reason: { type: "string", description: "Why this moment, in a few words" },
          confidence: { type: "number", description: "0 to 1, how sure you are" },
        },
        required: ["sceneId", "start", "end", "reason", "confidence"],
        additionalProperties: false,
      },
    },
  },
  required: ["windows"],
  additionalProperties: false,
} as const;

/**
 * The question, one scene at a time.
 *
 * What is on screen leads, because it is the only thing here that says what the
 * recording actually shows — the first version of this listed descriptions under
 * each pre-computed option, where they were only ever read as labels on choices
 * somebody else had already made.
 */
export function buildWindowPrompt(input: NarrationWindowInput): string {
  const lines: string[] = [`Recording length: ${input.durationSeconds.toFixed(2)} seconds.`, ""];

  for (const scene of input.scenes) {
    lines.push(
      `${scene.id}  scene ${scene.sourceStart.toFixed(1)}-${scene.sourceEnd.toFixed(1)}`,
      `  line (${scene.narrationSeconds.toFixed(1)}s to say): "${scene.narration.trim()}"`,
    );

    const seen = (input.visualScenes ?? []).filter(
      (visual) => visual.start < scene.sourceEnd && visual.end > scene.sourceStart,
    );
    if (seen.length > 0) {
      lines.push("  on screen:");
      for (const visual of seen.slice(0, 8)) {
        const did = visual.actions.length > 0 ? ` Actions: ${visual.actions.join("; ")}.` : "";
        lines.push(`    [${visual.start.toFixed(1)}-${visual.end.toFixed(1)}] ${visual.description}${did}`);
      }
    }

    const moments = scene.moments.filter((moment) => moment.kind === "action");
    if (moments.length > 0) {
      lines.push(`  clicked at: ${moments.map((moment) => moment.at.toFixed(1)).join(", ")}`);
    }

    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

/**
 * The EDL the editor is asked for.
 *
 * `strict` structured output requires every property to be listed as required
 * and no additional ones, so there are no optionals here — the model states a
 * reason and a confidence for every scene, which is the point. A decision
 * nobody can explain afterwards is one nobody can review.
 */
export const EDL_JSON_SCHEMA = {
  type: "object",
  properties: {
    scenes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Stable id, e.g. scene_01" },
          narration: { type: "string", description: "What the narrator says over this stretch" },
          source: {
            type: "object",
            properties: {
              start: { type: "number", description: "Seconds into the recording" },
              end: { type: "number", description: "Seconds into the recording" },
            },
            required: ["start", "end"],
            additionalProperties: false,
          },
          action: { type: "string", enum: ["show", "cut", "optional"] },
          reason: { type: "string", description: "Why this scene is here, in a few words" },
          confidence: { type: "number", description: "0 to 1" },
        },
        required: ["id", "narration", "source", "action", "reason", "confidence"],
        additionalProperties: false,
      },
    },
    cuts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          start: { type: "number" },
          end: { type: "number" },
          reason: { type: "string" },
          confidence: { type: "number", description: "0 to 1" },
        },
        required: ["start", "end", "reason", "confidence"],
        additionalProperties: false,
      },
    },
    cards: {
      type: "object",
      description:
        "Words for the title and closing cards. Omit any you cannot write honestly from what you were given.",
      properties: {
        headTitle: { type: "string", description: "What this video is, in a few words" },
        headSubtitle: { type: "string", description: "One short line under it" },
        endTitle: { type: "string", description: "A closing line" },
      },
      additionalProperties: false,
    },
  },
  required: ["scenes", "cuts"],
  additionalProperties: false,
} as const;

/**
 * Added to the narration prompt when an EDL is wanted.
 *
 * The narration rules are not repeated here — they live in
 * `SCRIPT_SYSTEM_PROMPT` and are the part a user edits. This says only what the
 * extra fields mean, so editing the writing instructions never accidentally
 * breaks the document's shape.
 */
export const EDL_SYSTEM_SUFFIX = `
You return an edit decision list rather than plain scenes.

Also name the video. Return "cards" with a short title for the opening card, an
optional line under it, and a closing line — written from what the recording
actually shows, not from its filename. A title is a few words, not a sentence.
If the recording does not tell you enough to write one honestly, leave the field
out; an empty card someone finishes is better than a confident wrong one.

For every scene also give:
- action: "show" to keep it, "cut" to remove it, "optional" for something the video could live without.
- reason: a few words on why the scene is there.
- confidence: 0 to 1, how sure you are that this stretch belongs in the finished video. Be honest; a low number is useful.

You may also list "cuts": stretches of the recording that no scene covers and that a viewer would want skipped. Leave it empty if there are none. Cuts must not overlap each other or any scene you marked "show".`;

/** Context beyond the transcript, when the pipeline has it. */
export function buildEditorContext(input: {
  durationSeconds?: number;
  actionTimestamps?: number[];
  sceneBoundaries?: number[];
  visualScenes?: AnalysedScene[];
}): string {
  const lines: string[] = [];
  if (input.durationSeconds) lines.push(`Recording length: ${input.durationSeconds.toFixed(2)} seconds.`);
  if (input.actionTimestamps?.length) {
    lines.push(
      `Clicks and keystrokes at: ${input.actionTimestamps
        .slice(0, 200)
        .map((t) => t.toFixed(2))
        .join(", ")}`,
    );
  }
  // What was on screen, when something looked at it. The only signal that
  // describes the picture rather than the sound, so it is worth more than bare
  // boundary times — those appear only when nothing described them.
  if (input.visualScenes?.length) {
    lines.push("", "What is on screen:");
    for (const scene of input.visualScenes.slice(0, 80)) {
      const actions = scene.actions.length > 0 ? ` Actions: ${scene.actions.join("; ")}.` : "";
      lines.push(`[${scene.start.toFixed(2)} - ${scene.end.toFixed(2)}] ${scene.description}${actions}`);
    }
  } else if (input.sceneBoundaries?.length) {
    lines.push(
      `Scene changes detected at: ${input.sceneBoundaries
        .slice(0, 200)
        .map((t) => t.toFixed(2))
        .join(", ")}`,
    );
  }
  return lines.length > 0 ? lines.join("\n") + "\n\n" : "";
}
