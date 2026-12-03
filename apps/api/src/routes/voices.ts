import type { FastifyInstance } from "fastify";
import { AppError } from "@veyso/core";
import { resolveProviderSettings } from "@veyso/database";

/**
 * The narrators this account can actually use.
 *
 * Listed rather than typed in. A voice is a 20-character opaque id, and a
 * settings field asking for one is a field nobody can fill without leaving for
 * another website — so the only people who ever set it were the ones who
 * already knew the id by heart.
 *
 * Read from ElevenLabs, which is the only thing that knows: the set depends on
 * the account, because a voice somebody cloned is theirs and appears in nobody
 * else's list.
 */
export interface Narrator {
  id: string;
  name: string;
  /** "british, middle_aged, narrative_story" — whatever the account has tagged. */
  description: string;
  previewUrl: string | null;
}

/**
 * An hour.
 *
 * The list changes when somebody adds a voice, which is rare and never
 * urgent, and this is called every time a settings page opens. A request to
 * somebody else's API on every page load is a cost with no matching benefit.
 */
const CACHE_MS = 60 * 60 * 1000;
let cached: { at: number; key: string; narrators: Narrator[] } | null = null;

export async function listNarrators(apiKey: string): Promise<Narrator[]> {
  // Keyed on the credential as well as the clock: a deployment that changes
  // its key is pointing at a different account, and serving the old account's
  // voices from cache would be both wrong and confusing.
  if (cached && cached.key === apiKey && Date.now() - cached.at < CACHE_MS) return cached.narrators;

  const response = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": apiKey } });
  if (!response.ok) {
    throw new AppError(
      response.status === 401
        ? "ElevenLabs refused that API key"
        : `ElevenLabs could not list voices (${response.status})`,
      502,
      "voices_unavailable",
    );
  }

  const body = (await response.json()) as {
    voices?: { voice_id: string; name: string; labels?: Record<string, string>; preview_url?: string }[];
  };

  const narrators = (body.voices ?? []).map((voice) => ({
    id: voice.voice_id,
    // The name carries the character — "George - Warm, Captivating
    // Storyteller" — and splitting it to tidy the list throws that away.
    name: voice.name,
    description: Object.values(voice.labels ?? {}).join(", "),
    previewUrl: voice.preview_url ?? null,
  }));

  cached = { at: Date.now(), key: apiKey, narrators };
  return narrators;
}

export async function registerVoiceRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/voices", async () => {
    const settings = await resolveProviderSettings();
    const apiKey = settings.elevenLabsApiKey?.trim();
    if (!apiKey) throw new AppError("No ElevenLabs key is configured", 400, "no_voice_provider");

    return { narrators: await listNarrators(apiKey) };
  });
}
