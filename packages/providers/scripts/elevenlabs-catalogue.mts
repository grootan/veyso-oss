/**
 * What ElevenLabs actually offers this account.
 *
 * Models and voices both, because a model id that does not exist fails at
 * synthesis time inside a background job, which is the worst place to find out.
 */
const key = process.env.ELEVENLABS_API_KEY ?? "";
if (!key) throw new Error("ELEVENLABS_API_KEY is not set");

/** Each endpoint on its own: a key may hold one permission and not the other. */
const get = async (path: string): Promise<unknown | null> => {
  const response = await fetch(`https://api.elevenlabs.io/v1/${path}`, { headers: { "xi-api-key": key } });
  if (response.ok) return response.json();
  const body = (await response.text()).slice(0, 200);
  console.info(`  ${path}: ${response.status} — ${body}`);
  return null;
};

console.info("MODELS");
const models = (await get("models")) as { model_id: string; name: string; can_do_text_to_speech?: boolean }[] | null;
if (models) {
  for (const model of models) {
    console.info(`  ${model.model_id.padEnd(34)} ${model.can_do_text_to_speech ? "tts" : "   "}  ${model.name}`);
  }
}

console.info("\nVOICES");
const voices = (await get("voices")) as {
  voices: { voice_id: string; name: string; labels?: Record<string, string> }[];
} | null;
if (voices) {
  console.info(`  ${voices.voices.length} available`);
  for (const voice of voices.voices.slice(0, 24)) {
    const labels = Object.values(voice.labels ?? {}).join(", ");
    console.info(`  ${voice.voice_id.padEnd(22)} ${voice.name.padEnd(18)} ${labels}`);
  }
}
