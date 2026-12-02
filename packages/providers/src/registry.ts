import {
  type AiProviderId,
  type ConnectionCheck,
  type ScriptProvider,
  type TranscriptionProvider,
  type VideoAnalysisProvider,
  type VoiceProvider,
} from "@veyso/core";
import { AnthropicScriptProvider } from "./llm/anthropic.js";
import { MockScriptProvider } from "./llm/mock.js";
import { OpenRouterScriptProvider } from "./llm/openrouter.js";
import { OpenAITranscriptionProvider } from "./transcription/openai.js";
import { MockTranscriptionProvider } from "./transcription/mock.js";
import { ElevenLabsVoiceProvider } from "./voice/elevenlabs.js";
import { MockVoiceProvider } from "./voice/mock.js";
import { GeminiVideoAnalysisProvider } from "./vision/gemini.js";
import type { ProviderConfig } from "./factory.js";

/**
 * Who does what, decided once.
 *
 * The pipeline asks for a capability and gets whatever is configured — it
 * never learns which vendor answered. That is the whole point: adding a
 * provider becomes a matter of writing an adapter and one line here, rather
 * than finding every place that assumed OpenAI.
 *
 * Each getter returns `null` rather than a mock when nothing is configured.
 * Silently substituting a stub is how a pipeline produces a placeholder script
 * and a silent voiceover that both look like real output; the caller should
 * decide whether a missing provider is fatal or skippable.
 */
export interface ProviderRegistry {
  getVideoAnalyzer(): VideoAnalysisProvider | null;
  getScriptProvider(): ScriptProvider | null;
  getTranscriptionProvider(): TranscriptionProvider | null;
  getVoiceProvider(): VoiceProvider | null;
}

const trimmed = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  return text ? text : undefined;
};

export function createRegistry(config: ProviderConfig = {}): ProviderRegistry {
  const mocked = process.env.PROVIDERS === "mock" || process.env.NODE_ENV === "test";
  const openrouterMode = config.providerMode === "openrouter";

  const openaiKey = trimmed(config.openaiApiKey ?? process.env.OPENAI_API_KEY);
  const anthropicKey = trimmed(config.anthropicApiKey ?? process.env.ANTHROPIC_API_KEY);
  const geminiKey = trimmed(config.geminiApiKey ?? process.env.GEMINI_API_KEY);
  const routerKey = trimmed(config.openrouterApiKey ?? process.env.OPENROUTER_API_KEY);
  const elevenKey = trimmed(config.elevenLabsApiKey ?? process.env.ELEVENLABS_API_KEY);
  const elevenVoice = trimmed(config.elevenLabsVoiceId ?? process.env.ELEVENLABS_VOICE_ID);

  return {
    getVideoAnalyzer() {
      if (mocked) return null;
      // Only individual mode has a visual analyser today. An OpenRouter model
      // that takes images is possible, but the caller must check
      // `OpenRouterScriptProvider.capabilitiesFor` first — guessing is what
      // produces a confident description of frames nobody looked at.
      if (openrouterMode) return null;
      return geminiKey ? new GeminiVideoAnalysisProvider(geminiKey, trimmed(config.geminiModel)) : null;
    },

    getScriptProvider() {
      if (mocked) return new MockScriptProvider();
      if (openrouterMode) {
        return routerKey ? new OpenRouterScriptProvider(routerKey, trimmed(config.openrouterScriptModel)) : null;
      }
      // Individual mode: Anthropic writes, or nobody does. OpenAI is here for
      // transcription only — it used to be able to write the script too, picked
      // by an environment variable nothing in the interface could set.
      //
      // `scriptModel` before `anthropicModel` so a project's own choice, made
      // in the editor, outranks the account-wide default.
      if (!anthropicKey) return null;
      return new AnthropicScriptProvider(anthropicKey, trimmed(config.scriptModel) ?? trimmed(config.anthropicModel));
    },

    getTranscriptionProvider() {
      if (mocked) return new MockTranscriptionProvider();
      // Never routed through OpenRouter: transcription is not a chat
      // completion, and one key covering "the language work" does not extend
      // to audio.
      return openaiKey ? new OpenAITranscriptionProvider(openaiKey, trimmed(config.transcriptionModel)) : null;
    },

    getVoiceProvider() {
      if (mocked) return new MockVoiceProvider();
      return elevenKey && elevenVoice
        ? new ElevenLabsVoiceProvider(
            elevenKey,
            elevenVoice,
            trimmed(config.elevenLabsModel),
            trimmed(config.elevenLabsFormat),
          )
        : null;
    },
  };
}

/**
 * Proves a provider's credentials without doing any real work.
 *
 * Never returns the key, the request body or a raw provider error — a failing
 * connection check is read by whoever is holding the settings page, and the
 * useful part is "which of these two things is wrong", not a stack trace.
 */
export async function testProviderConnection(
  provider: AiProviderId,
  config: ProviderConfig,
  signal?: AbortSignal,
): Promise<ConnectionCheck> {
  const fail = (detail: string): ConnectionCheck => ({ provider, ok: false, detail });
  const pass = (detail: string): ConnectionCheck => ({ provider, ok: true, detail });

  try {
    switch (provider) {
      case "gemini": {
        const key = trimmed(config.geminiApiKey);
        if (!key) return fail("No Gemini key is configured.");
        const analyser = new GeminiVideoAnalysisProvider(key, trimmed(config.geminiModel));
        await analyser.testConnection(signal);
        return pass("Connected. The model is available.");
      }
      case "anthropic": {
        const key = trimmed(config.anthropicApiKey);
        if (!key) return fail("No Anthropic key is configured.");
        const response = await fetch("https://api.anthropic.com/v1/models", {
          headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
          signal,
        });
        if (response.status === 401 || response.status === 403) return fail("Anthropic rejected that key.");
        if (!response.ok) return fail(`Anthropic replied ${response.status}.`);
        return pass("Connected. Models are available.");
      }
      case "openai": {
        const key = trimmed(config.openaiApiKey);
        if (!key) return fail("No OpenAI key is configured.");
        const response = await fetch("https://api.openai.com/v1/models", {
          headers: { Authorization: `Bearer ${key}` },
          signal,
        });
        if (response.status === 401 || response.status === 403) return fail("OpenAI rejected that key.");
        if (!response.ok) return fail(`OpenAI replied ${response.status}.`);
        return pass("Connected. Transcription is available.");
      }
      case "openrouter": {
        const key = trimmed(config.openrouterApiKey);
        if (!key) return fail("No OpenRouter key is configured.");
        await new OpenRouterScriptProvider(key, trimmed(config.openrouterScriptModel)).testConnection(signal);

        // A key that works is not the same as a model that can do the job.
        const scriptModel = trimmed(config.openrouterScriptModel);
        if (scriptModel) {
          const capabilities = await OpenRouterScriptProvider.capabilitiesFor(key, scriptModel, signal);
          if (!capabilities.text) return fail(`"${scriptModel}" cannot take text, so it cannot write a script.`);
        }
        const videoModel = trimmed(config.openrouterVideoModel);
        if (videoModel) {
          const capabilities = await OpenRouterScriptProvider.capabilitiesFor(key, videoModel, signal);
          if (!capabilities.image && !capabilities.video) {
            return fail(`"${videoModel}" cannot take images, so it cannot analyse the recording.`);
          }
        }
        return pass("Connected. The selected models are available.");
      }
      case "elevenlabs": {
        const key = trimmed(config.elevenLabsApiKey);
        if (!key) return fail("No ElevenLabs key is configured.");
        // The voices endpoint, because that is the permission this app needs.
        const response = await fetch("https://api.elevenlabs.io/v2/voices?page_size=1", {
          headers: { "xi-api-key": key },
          signal,
        });
        if (response.status === 401 || response.status === 403) return fail("ElevenLabs rejected that key.");
        if (!response.ok) return fail(`ElevenLabs replied ${response.status}.`);
        return pass("Connected. Voices are available.");
      }
    }
  } catch (error) {
    // Whatever went wrong, the user gets a sentence — never the provider's own
    // error, which can quote the request.
    const message = error instanceof Error && error.message.length < 160 ? error.message : "The request failed.";
    return fail(message);
  }
}
