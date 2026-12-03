import {
  ProviderError,
  type Alignment,
  elevenLabsFormats,
  speechMarkup,
  type AvailableVoice,
  type ElevenLabsFormat,
  type GeneratedAudio,
  type TimedSpeech,
  type VoiceInput,
  type VoiceProvider,
} from "@veyso/core";

const API_ROOT = "https://api.elevenlabs.io/v1/text-to-speech";

/**
 * ElevenLabs has no official Node SDK we depend on, so this speaks the REST API
 * directly. The key never leaves the server: it is read from the environment by
 * the factory and is never returned to the client or written to the database.
 */
/**
 * Known ElevenLabs error codes, turned into something a person can act on.
 *
 * `paid_plan_required` is the one that matters: it does not mean the account is
 * out of credit, it means the *voice* is a library voice, which the free tier
 * cannot use through the API. A bare "402" reads as "top up your card" and
 * sends you looking in the wrong place — the fix is to pick a premade voice.
 */
const EXPLANATIONS: Record<string, string> = {
  paid_plan_required:
    "rejected this voice: library and professional voices need a paid plan. Choose a premade voice in the editor's narrator picker, or set ELEVENLABS_VOICE_ID to one.",
  quota_exceeded: "has no characters left this month. Wait for the quota to reset or upgrade the plan.",
  voice_not_found:
    "does not recognise this voice id. Pick the narrator again in the editor, or check ELEVENLABS_VOICE_ID.",
  invalid_api_key: "rejected the API key. Check ELEVENLABS_API_KEY.",
  missing_permissions: "says the API key lacks a permission this call needs.",
};

/**
 * Reads the error code out of the response.
 *
 * Only the provider's `code` is used — a short, bounded enum — never its message
 * or the request body, so nothing the caller sent can end up in a log or an API
 * response.
 */
async function explain(response: Response): Promise<string> {
  let code: string | undefined;
  try {
    const body = (await response.json()) as { detail?: { code?: unknown } };
    if (typeof body?.detail?.code === "string") code = body.detail.code;
  } catch {
    // Not JSON, or already consumed. The status still says something.
  }

  if (code && EXPLANATIONS[code]) return EXPLANATIONS[code];
  if (code) return `request failed (${response.status}, ${code})`;
  return `request failed (${response.status})`;
}

/** Maps the provider's alignment onto ours, or null when it is missing or its arrays disagree. */
function toAlignment(raw: unknown): Alignment | null {
  const a = raw as
    | { characters?: unknown; character_start_times_seconds?: unknown; character_end_times_seconds?: unknown }
    | null
    | undefined;
  if (!a || !Array.isArray(a.characters) || !Array.isArray(a.character_start_times_seconds)) return null;
  if (!Array.isArray(a.character_end_times_seconds)) return null;
  const { characters } = a;
  const starts = a.character_start_times_seconds as number[];
  const ends = a.character_end_times_seconds as number[];
  if (characters.length !== starts.length || characters.length !== ends.length) return null;
  return { characters: characters as string[], starts, ends };
}

export class ElevenLabsVoiceProvider implements VoiceProvider {
  readonly name = "elevenlabs";

  constructor(
    private readonly apiKey: string,
    /**
     * The narrator, when one has been chosen.
     *
     * Optional on purpose. A voice id is an argument to synthesis, not a
     * precondition for having a client — and requiring it here created a
     * deadlock: the only way to discover a voice id is `listVoices`, which
     * needs a client, which needed a voice id. A freshly saved key could never
     * escape it, and the settings page showed an empty voice list for ever.
     */
    private readonly defaultVoiceId?: string,
    private readonly model = process.env.ELEVENLABS_MODEL_ID ?? "eleven_multilingual_v2",
    /**
     * Container, sample rate and bitrate of the returned audio.
     *
     * Restricted to MP3 on purpose. ElevenLabs will also return raw PCM and
     * μ-law, but those arrive as headerless samples that the mixer and the
     * probe would both have to be told the shape of — a setting that quietly
     * breaks rendering is worse than one that is missing.
     */
    private readonly outputFormat = process.env.ELEVENLABS_OUTPUT_FORMAT ?? "mp3_44100_128",
  ) {
    if (!apiKey) throw new ProviderError("ELEVENLABS_API_KEY is not configured");
  }

  async generateSpeech(input: VoiceInput): Promise<GeneratedAudio> {
    // `[1.5s]` in a script becomes a real break in the delivery, and any markup
    // that was already in the words is stripped: this string reaches the
    // provider verbatim, and a script can come from a model.
    const text = speechMarkup(input.text);
    if (text.length === 0) throw new ProviderError("Cannot synthesise empty text");

    const response = await this.post("", { text, model_id: this.model }, "audio/mpeg", input.voiceId, input.signal);

    const audio = new Uint8Array(await response.arrayBuffer());
    if (audio.byteLength === 0) throw new ProviderError("ElevenLabs returned empty audio", true);

    return { audio, contentType: "audio/mpeg", extension: "mp3" };
  }

  /**
   * One authenticated synthesis request, shared by plain and timed speech.
   *
   * Checked here rather than in the constructor: this is the first moment a
   * narrator is actually required, and failing at construction made the
   * settings page unable to offer one.
   */
  private async post(
    suffix: string,
    fields: Record<string, unknown>,
    accept: string,
    requestedVoiceId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    const voiceId = (requestedVoiceId ?? this.defaultVoiceId)?.trim();
    if (!voiceId)
      throw new ProviderError("No narrator is configured. Set ELEVENLABS_VOICE_ID, or choose one in the editor.");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(voiceId)) throw new ProviderError("Invalid ElevenLabs voice id");

    let response: Response;
    try {
      const format = elevenLabsFormats.includes(this.outputFormat as ElevenLabsFormat)
        ? this.outputFormat
        : "mp3_44100_128";
      response = await fetch(`${API_ROOT}/${encodeURIComponent(voiceId)}${suffix}?output_format=${format}`, {
        method: "POST",
        headers: {
          "xi-api-key": this.apiKey,
          "content-type": "application/json",
          accept,
        },
        body: JSON.stringify({ ...fields, voice_settings: { stability: 0.45, similarity_boost: 0.8 } }),
        signal,
      });
    } catch {
      throw new ProviderError("Could not reach ElevenLabs", true);
    }

    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500;
      throw new ProviderError(`ElevenLabs ${await explain(response)}`, retryable);
    }
    return response;
  }

  /**
   * Speaks one line in a given language and returns where each character
   * landed, so subtitles can be timed to the voice rather than estimated.
   * `alignment` is null when the provider gave none or gave arrays that
   * disagree in length; callers fall back to estimated timing.
   */
  async generateTimedSpeech(input: {
    text: string;
    voiceId?: string;
    languageCode: string;
    model: string;
    signal?: AbortSignal;
  }): Promise<TimedSpeech> {
    const text = speechMarkup(input.text);
    if (text.length === 0) throw new ProviderError("Cannot synthesise empty text");

    const response = await this.post(
      "/with-timestamps",
      { text, model_id: input.model, language_code: input.languageCode.split("-")[0].toLowerCase() },
      "application/json",
      input.voiceId,
      input.signal,
    );

    let body: { audio_base64?: unknown; alignment?: unknown; normalized_alignment?: unknown };
    try {
      body = await response.json();
    } catch {
      throw new ProviderError("ElevenLabs returned an unreadable response", true);
    }
    if (typeof body.audio_base64 !== "string") throw new ProviderError("ElevenLabs returned empty audio", true);
    const audio = new Uint8Array(Buffer.from(body.audio_base64, "base64"));
    if (audio.byteLength === 0) throw new ProviderError("ElevenLabs returned empty audio", true);

    return {
      audio,
      contentType: "audio/mpeg",
      extension: "mp3",
      alignment: toAlignment(body.alignment) ?? (body.alignment ? null : toAlignment(body.normalized_alignment)),
    };
  }

  /**
   * The voices this key can pick from, each marked with whether it will
   * actually work.
   *
   * `freeTier` is the point. A free key can see every library voice and is
   * refused at synthesis time with a 402 that reads like a billing failure, so
   * the list has to say which ones any account can use. It is not a hard
   * prohibition — a paid plan can use all of them — which is why the flag
   * describes the voice rather than claiming to know the subscription; this key
   * is not permitted to read the subscription at all.
   */
  async listVoices(signal?: AbortSignal): Promise<AvailableVoice[]> {
    let response: Response;
    try {
      response = await fetch("https://api.elevenlabs.io/v2/voices?page_size=100", {
        headers: { "xi-api-key": this.apiKey, accept: "application/json" },
        signal,
      });
    } catch {
      throw new ProviderError("Could not reach ElevenLabs", true);
    }

    if (!response.ok) throw new ProviderError(`ElevenLabs ${await explain(response)}`, response.status >= 500);

    const body = (await response.json()) as { voices?: { voice_id?: string; name?: string; category?: string }[] };
    return (body.voices ?? [])
      .filter((voice): voice is { voice_id: string; name: string; category?: string } =>
        Boolean(voice.voice_id && voice.name),
      )
      .map((voice) => ({
        id: voice.voice_id,
        name: voice.name,
        category: voice.category ?? "unknown",
        freeTier: voice.category === "premade",
      }));
  }
}
