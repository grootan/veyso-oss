import { voiceTimeline, type VoiceTimeline } from "@veyso/core";
import type { ElevenLabsVoiceProvider } from "@veyso/providers";

export interface LaunchVoice {
  generateTimedSpeech: ElevenLabsVoiceProvider["generateTimedSpeech"];
  generateSpeech: ElevenLabsVoiceProvider["generateSpeech"];
}

/**
 * A launch film's voice, with when each line of it is spoken.
 *
 * The timed call is what lets the picture follow the voice. It is not allowed
 * to cost the film its voice: if it fails, the plain call is made and the film
 * is timed as before, by the prompt's estimate. Either way a voice with no
 * timeline is warned of, naming `label` (the project), since the picture is
 * then placed by estimate and this is the only record of why.
 */
export async function speakLaunchScript(
  voice: LaunchVoice,
  script: string,
  model: string,
  voiceId?: string,
  label = "launch",
): Promise<{ audio: Uint8Array; extension: string; timeline: VoiceTimeline | null }> {
  try {
    const timed = await voice.generateTimedSpeech({ text: script, voiceId, languageCode: "en", model });
    const timeline = voiceTimeline(script, timed.alignment);
    if (!timeline)
      console.warn(`[launch] ${label} voiced with no timeline: its timings could not be matched to the script`);
    return { audio: timed.audio, extension: timed.extension, timeline };
  } catch (error) {
    console.warn(`[launch] ${label} timed voice failed, voicing without timings: ${(error as Error).message}`);
    const spoken = await voice.generateSpeech({ text: script });
    return { audio: spoken.audio, extension: spoken.extension, timeline: null };
  }
}
