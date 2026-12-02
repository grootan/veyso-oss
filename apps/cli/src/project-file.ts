import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { actionSchema, generatedSceneSchema, timelineSchema, transcriptSchema } from "@veyso/core";

/**
 * The CLI's unit of state.
 *
 * Everything the pipeline produces is written back into one JSON file next to
 * the recording, so each command can be run on its own and re-run without
 * repeating work. The database is not involved — the CLI has to work for
 * someone who has not stood up Postgres.
 */
export const cliProjectSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().min(1).max(120),
  /** Storage key of the recording; the CLI's storage root holds the file. */
  source: z.object({
    key: z.string(),
    durationSeconds: z.number().positive(),
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
    hasAudio: z.boolean(),
    /** The extracted audio, which becomes the timeline's original-audio layer. */
    audioKey: z.string().optional(),
  }),
  tone: z.string().max(120).optional(),
  audience: z.string().max(120).optional(),
  transcript: transcriptSchema.optional(),
  scenes: z.array(generatedSceneSchema).optional(),
  actions: z.array(actionSchema).default([]),
  voice: z
    .array(z.object({ sceneId: z.string(), assetKey: z.string(), duration: z.number().nonnegative() }))
    .default([]),
  timeline: timelineSchema.optional(),
});

export type CliProject = z.infer<typeof cliProjectSchema>;

export async function readProject(path: string): Promise<CliProject> {
  const raw = await readFile(resolve(path), "utf8");
  return cliProjectSchema.parse(JSON.parse(raw));
}

export async function writeProject(path: string, project: CliProject): Promise<void> {
  await writeFile(resolve(path), `${JSON.stringify(project, null, 2)}\n`, "utf8");
}
