import type { ScriptProvider, TranscriptionProvider, VisionProvider, VoiceProvider } from "@veyso/core";
import { AnthropicScriptProvider } from "./llm/anthropic.js";
import { MockScriptProvider } from "./llm/mock.js";
import { DecisionsCutProvider } from "./llm/decisions.js";
import { OpenAIScriptProvider } from "./llm/openai.js";
import { MockTranscriptionProvider } from "./transcription/mock.js";
import { OpenAITranscriptionProvider } from "./transcription/openai.js";
import { ElevenLabsVoiceProvider } from "./voice/elevenlabs.js";
import { MockVoiceProvider } from "./voice/mock.js";
import { HeuristicVisionProvider } from "./vision/heuristic.js";
import { MockVisionProvider } from "./vision/mock.js";

export interface ProviderBundle {
  transcription: TranscriptionProvider;
  script: ScriptProvider;
  /**
   * Who plans cuts.
   *
   * The same object as `script` unless configured otherwise, which is the point
   * of it being a separate field: writing narration rewards a stronger model,
   * deciding which silences to drop very likely does not, and finding that out
   * should be a change to configuration rather than to code.
   */
  cut: ScriptProvider;
  voice: VoiceProvider;
  vision: VisionProvider;
}

/**
 * Everything the providers need, from wherever the caller got it.
 *
 * This package used to read `process.env` itself. The resolving now belongs to
 * the caller, which is what lets a stored value — a key saved before keys moved
 * to the environment — still take precedence over one in the environment, and
 * what keeps this package testable without a process to configure.
 */
export interface ProviderConfig {
  providerMode?: "individual" | "openrouter";
  geminiApiKey?: string;
  geminiModel?: string;
  anthropicModel?: string;
  openrouterApiKey?: string;
  openrouterVideoModel?: string;
  openrouterScriptModel?: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
  elevenLabsModel?: string;
  elevenLabsFormat?: string;
  /** The script model. An Anthropic id — Anthropic is the only writer. */
  scriptModel?: string;
  /** Falls back to the script model when unset. */
  cutModel?: string;
  transcriptionModel?: string;
}

const isMockMode = () => process.env.PROVIDERS === "mock" || process.env.NODE_ENV === "test";

const pick = (given: string | undefined, envName: string): string | undefined => {
  const value = given?.trim() || process.env[envName]?.trim();
  return value ? value : undefined;
};

/**
 * Builds the providers, falling back to mocks wherever a key is absent. That is
 * what lets `pnpm test` and CI run the full pipeline with no credentials, and
 * it means a partial configuration degrades to something working rather than
 * crashing at the first pipeline step.
 */
export function createProviders(config: ProviderConfig = {}): ProviderBundle {
  if (isMockMode()) {
    return {
      transcription: new MockTranscriptionProvider(),
      script: new MockScriptProvider(),
      cut: new MockScriptProvider(),
      voice: new MockVoiceProvider(),
      vision: new MockVisionProvider(),
    };
  }

  const openaiKey = pick(config.openaiApiKey, "OPENAI_API_KEY");
  const anthropicKey = pick(config.anthropicApiKey, "ANTHROPIC_API_KEY");
  const elevenKey = pick(config.elevenLabsApiKey, "ELEVENLABS_API_KEY");
  const elevenVoice = pick(config.elevenLabsVoiceId, "ELEVENLABS_VOICE_ID");
  // `OPENAI_MODEL` is deliberately not consulted any more: it names a GPT id,
  // and a GPT id sent to Anthropic is a 404 three steps into someone's upload.
  const scriptModel = pick(config.scriptModel, "SCRIPT_MODEL") ?? pick(config.anthropicModel, "ANTHROPIC_MODEL");
  const cutModel = pick(config.cutModel, "CUT_MODEL");
  const transcriptionModel =
    pick(config.transcriptionModel, "TRANSCRIPTION_MODEL") ?? pick(undefined, "OPENAI_TRANSCRIPTION_MODEL");

  const script = createScriptProvider(anthropicKey, scriptModel);

  return {
    transcription: openaiKey
      ? new OpenAITranscriptionProvider(openaiKey, transcriptionModel)
      : new MockTranscriptionProvider(),
    script,
    // Built separately only when it would differ. Sharing the instance keeps
    // one client, one set of retries and one thing to reason about in the
    // common case where nobody has asked for anything else.
    cut:
      process.env.CUT_PROVIDER || cutModel
        ? createCutProvider(openaiKey, anthropicKey, cutModel ?? scriptModel)
        : script,
    // The key alone is enough to have a client. Requiring a narrator here meant
    // nothing could list the voices to choose one from, so a configured key
    // stayed on the mock for ever. Synthesis still refuses without a narrator —
    // that is where one is actually needed.
    voice: elevenKey
      ? new ElevenLabsVoiceProvider(
          elevenKey,
          elevenVoice,
          pick(config.elevenLabsModel, "ELEVENLABS_MODEL_ID"),
          pick(config.elevenLabsFormat, "ELEVENLABS_OUTPUT_FORMAT"),
        )
      : new MockVoiceProvider(),
    vision: process.env.VISION_PROVIDER === "mock" ? new MockVisionProvider() : new HeuristicVisionProvider(),
  };
}

/**
 * Who rewrites the transcript into a script.
 *
 * Anthropic, or nothing. OpenAI used to be able to do this too, chosen by a
 * `SCRIPT_PROVIDER` variable that no part of the interface could set — which
 * meant the vendor writing the narration was decided by which key happened to
 * be present, and saving an Anthropic key looked like a choice and was not.
 * One writer is a setting nobody has to find.
 *
 * The mock is still returned when there is no key, because that is what lets
 * the pipeline be exercised offline; `unconfiguredProviders` is what stops it
 * reaching a real project.
 *
 * Cut planning is a separate job with its own function — see
 * `createCutProvider`. It is high-volume, mechanical, and has no business
 * being tied to whoever writes the words.
 */
export function createScriptProvider(anthropicKey?: string, model?: string): ScriptProvider {
  if (process.env.SCRIPT_PROVIDER?.trim().toLowerCase() === "mock") return new MockScriptProvider();
  return anthropicKey ? new AnthropicScriptProvider(anthropicKey, model) : new MockScriptProvider();
}

/**
 * Who decides which stretches of the recording to keep.
 *
 * Unlike the script, this one may still be OpenAI: it is a mechanical judgement
 * over a transcript, made far more often than a script is written, and a small
 * model does it for a fraction of the price. `CUT_PROVIDER` names the vendor
 * and `CUT_MODEL` the model; with neither set the caller shares the script
 * provider rather than building a second client.
 *
 * An explicit choice with no key behind it is a misconfiguration, not a cue to
 * quietly do something else — falling through to another vendor here would bill
 * the wrong account.
 */
export function createCutProvider(openaiKey?: string, anthropicKey?: string, model?: string): ScriptProvider {
  const requested = process.env.CUT_PROVIDER?.trim().toLowerCase();

  if (requested === "openai") {
    if (!openaiKey) {
      throw new Error("CUT_PROVIDER=openai but no OpenAI key is configured — set OPENAI_API_KEY.");
    }
    return new OpenAIScriptProvider(openaiKey, model);
  }
  // OpenAI's Decisions API: a probability per stretch rather than a chat
  // model's pick. Only `CUT_MODEL` names its model — the `model` passed in
  // falls back to the script's, which is a Claude id OpenAI would reject.
  if (requested === "decisions") {
    if (!openaiKey) {
      throw new Error("CUT_PROVIDER=decisions but no OpenAI key is configured — set OPENAI_API_KEY.");
    }
    return new DecisionsCutProvider(openaiKey, process.env.CUT_MODEL);
  }
  if (requested === "anthropic") {
    if (!anthropicKey)
      throw new Error("CUT_PROVIDER=anthropic but no Anthropic key is configured — set ANTHROPIC_API_KEY.");
    return new AnthropicScriptProvider(anthropicKey, model);
  }
  if (requested === "mock") return new MockScriptProvider();
  if (requested) throw new Error(`CUT_PROVIDER must be openai, decisions, anthropic or mock — got "${requested}"`);

  return anthropicKey ? new AnthropicScriptProvider(anthropicKey, model) : new MockScriptProvider();
}

/** Which providers are live, for the status endpoint. Never exposes key values. */
export function describeProviders(bundle: ProviderBundle) {
  return {
    transcription: bundle.transcription.name,
    script: bundle.script.name,
    cut: bundle.cut.name,
    voice: bundle.voice.name,
    vision: bundle.vision.name,
  };
}

/**
 * The providers that invent content when they are missing.
 *
 * `cut` is absent because it shares the script provider, and `vision` because
 * its fallback is the heuristic analyser — simpler than a model, but it does
 * look at the actual recording. These three are the ones whose mocks describe
 * a video nobody watched.
 */
const CONTENT_PROVIDERS = ["transcription", "script", "voice"] as const;

export type ContentProvider = (typeof CONTENT_PROVIDERS)[number];

/**
 * Which content providers fell back to a mock.
 *
 * Falling back is silent by design, so that the pipeline can be exercised
 * offline — but the mocks are convincing. A missing transcription key yields
 * six fluent sentences about this application's own dashboard, and the script
 * written from them reads like a real script for someone else's video. Callers
 * use this to refuse the work rather than produce that.
 *
 * Empty in deliberate mock mode: `PROVIDERS=mock` is someone asking for the
 * mocks on purpose, and refusing them would break what they are for.
 */
export function unconfiguredProviders(bundle: ProviderBundle, config: ProviderConfig = {}): ContentProvider[] {
  if (isMockMode()) return [];

  return CONTENT_PROVIDERS.filter((provider) => {
    if (bundle[provider].name === "mock") return true;
    // A real voice client with no narrator chosen cannot speak. The provider
    // name alone stopped being enough to answer this once the client became
    // constructible from a key, which it had to be so the narrator could be
    // chosen at all.
    if (provider === "voice") return !pick(config.elevenLabsVoiceId, "ELEVENLABS_VOICE_ID");
    return false;
  });
}

/**
 * What to tell someone whose run was refused.
 *
 * Each gap names the thing to do, not just the thing that is missing. The voice
 * case is why: a saved ElevenLabs key with no narrator chosen still yields the
 * mock, because `createProviders` needs both. Telling that person to add a key
 * sends them looking for one they already have.
 */
export function providerGapMessage(missing: ContentProvider[], config: ProviderConfig): string {
  const remedy = (provider: ContentProvider): string => {
    switch (provider) {
      case "transcription":
        return "transcription — add an OpenAI key as OPENAI_API_KEY";
      case "script":
        return "the script model — add an Anthropic key as ANTHROPIC_API_KEY";
      case "voice":
        return pick(config.elevenLabsApiKey, "ELEVENLABS_API_KEY")
          ? "narration — an ElevenLabs key is set but no narrator is chosen, so set ELEVENLABS_VOICE_ID"
          : "narration — add an ElevenLabs key as ELEVENLABS_API_KEY";
    }
  };

  const gaps = missing.map(remedy);
  const list = gaps.length === 1 ? gaps[0] : `${gaps.slice(0, -1).join("; ")}; and ${gaps[gaps.length - 1]}`;
  return `This would produce placeholder content rather than your recording. Not configured: ${list}.`;
}
