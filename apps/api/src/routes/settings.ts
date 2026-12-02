import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ValidationError, aiProviderIds, brandKitSchema, providerModes } from "@veyso/core";
import { describeSettings, resolveProviderSettings, saveSettings } from "@veyso/database";
import { DEFAULT_SCRIPT_MODEL, createProviders, testProviderConnection } from "@veyso/providers";

/**
 * A field the user can clear.
 *
 * Empty string means "remove what I saved and go back to the environment",
 * which is a different act from not sending the field at all. The transform
 * makes that explicit as null so the storage layer does not have to guess what
 * an empty string was supposed to mean.
 */
const clearable = z
  .string()
  .trim()
  .max(400)
  .transform((value) => (value === "" ? null : value));

const settingsUpdateSchema = z.object({
  providerMode: z.enum(providerModes).optional(),
  openaiApiKey: clearable.optional(),
  elevenLabsApiKey: clearable.optional(),
  elevenLabsVoiceId: clearable.optional(),
  elevenLabsModel: clearable.optional(),
  elevenLabsFormat: clearable.optional(),
  geminiApiKey: clearable.optional(),
  geminiModel: clearable.optional(),
  anthropicApiKey: clearable.optional(),
  anthropicModel: clearable.optional(),
  openrouterApiKey: clearable.optional(),
  openrouterVideoModel: clearable.optional(),
  openrouterScriptModel: clearable.optional(),
  transcriptionModel: clearable.optional(),
  /**
   * The whole kit or nothing. It is a document the panel edits and saves in one
   * go, and merging a partial one on the server would mean two places deciding
   * what a missing field meant.
   */
  brandKit: brandKitSchema.optional(),
});

/**
 * Models known to work with this application.
 *
 * Used when the live list cannot be fetched, and to mark the safe choices in
 * the interface. The script step sends a strict JSON schema, which not every
 * chat model supports — one that does not fails every generation with a
 * validation error. Presenting sixty-five ids as equally valid would be a trap,
 * so the ones that are known to work are marked.
 */
const RECOMMENDED = {
  /**
   * Cheapest first: a script is a short document written from a transcript
   * against a fixed schema, and the smallest current model does it well.
   * Doubles as the fallback list, so the picker is useful before the live call
   * returns and still useful if it never does.
   */
  script: ["claude-haiku-4-5", "claude-sonnet-5", "claude-opus-5"],
  /** Vision models, cheapest first, for the same reason as the script list. */
  gemini: ["gemini-2.5-flash", "gemini-2.5-pro"],
  transcription: ["whisper-1"],
};

/**
 * Rejects a key the provider will not accept.
 *
 * Probe an endpoint this application genuinely uses. Provider keys carry
 * scopes, so a general "is this account real" endpoint can fail for a key that
 * does everything this app needs — which turns key validation from a safeguard
 * into an obstacle.
 *
 * Only an authentication failure counts. A timeout, a DNS failure or a provider
 * outage must not stop someone saving a key they know is good — refusing to
 * accept configuration because a third party is down is its own kind of broken,
 * and the key is verified again by the first real call anyway.
 */
async function assertKeyWorks(
  label: string,
  url: string,
  key: string,
  header = "Authorization",
  extraHeaders: Record<string, string> = {},
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { [header]: header === "Authorization" ? `Bearer ${key}` : key, ...extraHeaders },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return;
  }

  // 400 is included for Gemini, which answers that rather than 401 for a
  // malformed credential; these URLs are simple enough that a bad request can
  // only mean the key.
  if ([400, 401, 403].includes(response.status)) {
    throw new ValidationError(`${label} rejected that key.`);
  }
}

export async function registerSettingsRoutes(app: FastifyInstance): Promise<void> {
  /** Masked keys and provenance. Never the key itself — see `describeSettings`. */
  app.get("/api/settings", async () => describeSettings());

  app.put("/api/settings", async (request) => {
    const update = settingsUpdateSchema.parse(request.body ?? {});

    // Checked before it is stored, because a saved key takes precedence over
    // the environment the moment it lands. A typo would not fail here — it
    // would fail three steps later, during someone's next upload, as a
    // transcription error with nothing to connect it back to this page.
    if (update.openaiApiKey) await assertKeyWorks("OpenAI", "https://api.openai.com/v1/models", update.openaiApiKey);
    if (update.anthropicApiKey) {
      await assertKeyWorks("Anthropic", "https://api.anthropic.com/v1/models", update.anthropicApiKey, "x-api-key", {
        "anthropic-version": "2023-06-01",
      });
    }
    if (update.openrouterApiKey) {
      // `/key`, not `/models`: the models list is public and answers 200 for
      // any string at all.
      await assertKeyWorks("OpenRouter", "https://openrouter.ai/api/v1/key", update.openrouterApiKey);
    }
    if (update.geminiApiKey) {
      await assertKeyWorks(
        "Gemini",
        "https://generativelanguage.googleapis.com/v1beta/models",
        update.geminiApiKey,
        "x-goog-api-key",
      );
    }
    if (update.elevenLabsApiKey) {
      // Checked against the voices endpoint, which is one the application
      // actually calls. The obvious choice, /v1/user, needs the `user_read`
      // permission — a scope this app never uses — so a key that works
      // perfectly for listing voices and speaking text was rejected as invalid.
      // Validate the capability being depended on, not the account.
      await assertKeyWorks(
        "ElevenLabs",
        "https://api.elevenlabs.io/v2/voices?page_size=1",
        update.elevenLabsApiKey,
        "xi-api-key",
      );
    }

    // Stamped on the way in, so "has a brand been set" has an answer that does
    // not depend on guessing from the colours — somebody may deliberately pick
    // a colour that matches a default.
    const stamped = update.brandKit
      ? { ...update, brandKit: { ...update.brandKit, configuredAt: new Date().toISOString() } }
      : update;

    return saveSettings(stamped);
  });

  /**
   * Proves one provider's credentials, on demand.
   *
   * Uses whatever is saved unless the request carries a key — so a key can be
   * tested before it is stored, which is the moment it matters. The response
   * never contains the key, the request body or the provider's own error text.
   */
  app.post("/api/settings/test/:provider", async (request) => {
    const { provider } = z.object({ provider: z.enum(aiProviderIds) }).parse(request.params);
    const body = z.object({ apiKey: z.string().trim().max(400).optional() }).parse(request.body ?? {});

    const settings = await resolveProviderSettings();
    const config = body.apiKey
      ? { ...settings, [`${provider === "elevenlabs" ? "elevenLabs" : provider}ApiKey`]: body.apiKey }
      : settings;

    return testProviderConnection(provider, config, AbortSignal.timeout(15_000));
  });

  /**
   * The narrators this key can reach.
   *
   * Deliberately not the project-scoped `/projects/:id/voices`: choosing the
   * default is something you do before any project exists, and on a fresh
   * install there is no id to borrow.
   *
   * Voices are marked by whether the free tier can use them. Picking a library
   * or professional voice on a free key fails at synthesis time with a 402 that
   * reads like a billing problem, so the distinction has to be visible at the
   * moment of choosing rather than discovered later.
   */
  app.get("/api/settings/voices", async () => {
    const settings = await resolveProviderSettings();
    const provider = createProviders(settings).voice;
    if (!provider.listVoices) return { provider: provider.name, voices: [] };

    try {
      return { provider: provider.name, voices: await provider.listVoices() };
    } catch {
      // No key, a revoked key, or ElevenLabs being down. The page still has to
      // render so the key can be corrected.
      return { provider: provider.name, voices: [] };
    }
  });

  /**
   * The models this account can actually use, split by what they are for.
   *
   * Fetched live rather than hardcoded: a list baked into the source is wrong
   * within a few months, and wrong in the direction that hides the model
   * someone is paying for. When the call fails — no key, no network, a revoked
   * key — the known-good lists come back with `live: false`, so the interface
   * can say the list may be incomplete rather than appearing empty.
   */
  /**
   * The models the script step can be pointed at.
   *
   * Anthropic's, because Anthropic is what writes. This used to ask OpenAI
   * unconditionally and hand back GPT ids that the provider about to be called
   * would reject. Transcription is still OpenAI's and is not affected.
   */
  app.get("/api/settings/script-models", async () => {
    const settings = await resolveProviderSettings();
    const { anthropicApiKey, providerMode } = settings;

    /**
     * What "Default script model" actually resolves to.
     *
     * The picker offered a "Default script model" option and then could not say
     * which model that was — so the one thing you needed to know in order to
     * decide whether to override it was the one thing it would not tell you.
     * Resolved the same way `createProviders` does, so the label cannot drift
     * from what the worker really runs.
     */
    const defaultScriptModel =
      settings.scriptModel ??
      settings.anthropicModel ??
      process.env.SCRIPT_MODEL ??
      process.env.ANTHROPIC_MODEL ??
      DEFAULT_SCRIPT_MODEL;

    const transcription = { recommended: RECOMMENDED.transcription, models: RECOMMENDED.transcription };
    const fallback = {
      live: false,
      defaultScriptModel,
      script: { recommended: RECOMMENDED.script, models: RECOMMENDED.script },
      transcription,
    };

    // In OpenRouter mode the script model is typed in by hand — OpenRouter's
    // catalogue is thousands of ids from every vendor, which is a list nobody
    // can pick from.
    if (providerMode === "openrouter" || !anthropicApiKey) return fallback;

    try {
      const response = await fetch("https://api.anthropic.com/v1/models?limit=100", {
        headers: { "x-api-key": anthropicApiKey, "anthropic-version": "2023-06-01" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return fallback;

      const body = (await response.json()) as { data?: Array<{ id?: string }> };
      const models = (body.data ?? [])
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === "string")
        .sort();
      if (models.length === 0) return fallback;

      return {
        live: true,
        defaultScriptModel,
        script: {
          // Only claim a model is recommended if the account can reach it — but
          // match by prefix, because the list comes back holding dated
          // snapshots (`claude-haiku-4-5-20251001`) while the id worth offering
          // is the undated alias that keeps working across them.
          recommended: RECOMMENDED.script.filter((id) => models.some((live) => live.startsWith(id))),
          models,
        },
        transcription,
      };
    } catch {
      // A model list is a convenience; failing to fetch it must not stop
      // someone saving a key or typing an id in by hand.
      return fallback;
    }
  });

  /**
   * The saved key, in full, only when it is asked for.
   *
   * Not returned by `GET /api/settings`, which is what every open Settings tab
   * fetches: a key that arrives on page load is in the DOM every time the page
   * is opened, including while this very product is recording the screen. This
   * is a second, deliberate request — one click, one key, nothing sitting
   * around waiting to be captured.
   *
   * It stops at the same door as everything else here, which is to say it does
   * not have one. The dashboard has no login, so this is a convenience for a
   * self-hosted install and not a secret-management feature; anyone who can
   * reach this page could already spend the key, and now can also read it.
   */
  app.get("/api/settings/key/:provider", async (request) => {
    const { provider } = z.object({ provider: z.enum(aiProviderIds) }).parse(request.params);
    const settings = await resolveProviderSettings();

    const key = {
      gemini: settings.geminiApiKey,
      anthropic: settings.anthropicApiKey,
      openai: settings.openaiApiKey,
      elevenlabs: settings.elevenLabsApiKey,
      openrouter: settings.openrouterApiKey,
    }[provider];

    if (!key) throw new ValidationError("No key is saved for that provider");
    return { key };
  });

  /**
   * What can be chosen for one model field.
   *
   * One field per request rather than everything at once: each answer costs a
   * call to a different vendor, and the panel only ever shows one card's worth
   * at a time. It also makes "load it once there is a key" fall out for free —
   * the request is simply not made until there is something to send.
   *
   * Every branch degrades to a written-down list rather than an error. A model
   * picker is a convenience; failing to reach a catalogue must not stop someone
   * saving a key.
   */
  app.get("/api/settings/models/:field", async (request) => {
    const { field } = z
      .object({ field: z.enum(["gemini", "anthropic", "openrouterScript", "openrouterVideo"]) })
      .parse(request.params);
    const settings = await resolveProviderSettings();

    const offer = (models: string[], recommended: string[] = [], live = true) => ({
      live,
      models,
      // Only claim a model is recommended if the account can reach it, and
      // match by prefix: catalogues come back holding dated snapshots
      // (`claude-haiku-4-5-20251001`) while the id worth offering is the
      // undated alias that keeps working across them.
      recommended: recommended.filter((id) => models.some((live_) => live_.startsWith(id))),
    });

    try {
      if (field === "gemini") {
        if (!settings.geminiApiKey) return offer(RECOMMENDED.gemini, RECOMMENDED.gemini, false);
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models?key=${settings.geminiApiKey}&pageSize=200`,
          { signal: AbortSignal.timeout(10_000) },
        );
        if (!response.ok) return offer(RECOMMENDED.gemini, RECOMMENDED.gemini, false);
        const body = (await response.json()) as {
          models?: { name?: string; supportedGenerationMethods?: string[] }[];
        };
        const models = (body.models ?? [])
          // Only the ones that can answer a prompt. The catalogue also lists
          // embedding and token-counting models, which would be offered here as
          // if they could describe a video.
          .filter((entry) => (entry.supportedGenerationMethods ?? []).includes("generateContent"))
          .map((entry) => entry.name?.replace(/^models\//, ""))
          .filter((id): id is string => Boolean(id))
          .sort();
        return models.length ? offer(models, RECOMMENDED.gemini) : offer(RECOMMENDED.gemini, RECOMMENDED.gemini, false);
      }

      if (field === "anthropic") {
        if (!settings.anthropicApiKey) return offer(RECOMMENDED.script, RECOMMENDED.script, false);
        const response = await fetch("https://api.anthropic.com/v1/models?limit=100", {
          headers: { "x-api-key": settings.anthropicApiKey, "anthropic-version": "2023-06-01" },
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return offer(RECOMMENDED.script, RECOMMENDED.script, false);
        const body = (await response.json()) as { data?: { id?: string }[] };
        const models = (body.data ?? [])
          .map((entry) => entry.id)
          .filter((id): id is string => typeof id === "string")
          .sort();
        return models.length ? offer(models, RECOMMENDED.script) : offer(RECOMMENDED.script, RECOMMENDED.script, false);
      }

      // OpenRouter fronts hundreds of models from every vendor, which as one
      // list is unpickable. Filtered by what the field actually needs — a
      // script needs text, video analysis needs images — it becomes a list a
      // person can read, and the video one is short.
      if (!settings.openrouterApiKey) return offer([], [], false);
      const response = await fetch("https://openrouter.ai/api/v1/models", {
        headers: { Authorization: `Bearer ${settings.openrouterApiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return offer([], [], false);
      const body = (await response.json()) as {
        data?: { id?: string; architecture?: { input_modalities?: string[] } }[];
      };
      const wanted = field === "openrouterVideo" ? "image" : "text";
      const models = (body.data ?? [])
        .filter((entry) => (entry.architecture?.input_modalities ?? ["text"]).includes(wanted))
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === "string")
        .sort();
      return offer(models);
    } catch {
      const fallback = field === "gemini" ? RECOMMENDED.gemini : field === "anthropic" ? RECOMMENDED.script : [];
      return offer(fallback, fallback, false);
    }
  });
}
