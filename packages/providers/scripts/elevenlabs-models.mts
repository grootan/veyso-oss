/**
 * Which TTS models this key can actually use.
 *
 * `/v1/models` needs a `models_read` permission the production key does not
 * carry, so the only honest test is to ask each one to say two words and see
 * what comes back. A model id that does not exist otherwise fails inside a
 * background job, which is the worst place to learn it.
 */
const key = process.env.ELEVENLABS_API_KEY ?? "";
if (!key) throw new Error("ELEVENLABS_API_KEY is not set");

const VOICE = "JBFqnCBsd6RMkjVDRZzb"; // George, a narrator voice.
const CANDIDATES = [
  "eleven_multilingual_v2",
  "eleven_v3",
  "eleven_v4",
  "eleven_multilingual_v4",
  "eleven_turbo_v3",
  "eleven_flash_v3",
  "eleven_turbo_v2_5",
  "eleven_flash_v2_5",
  "eleven_v3_5",
  "eleven_english_v4",
];

for (const model of CANDIDATES) {
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ text: "Ship it.", model_id: model, output_format: "mp3_44100_128" }),
  });

  if (response.ok) {
    const bytes = (await response.arrayBuffer()).byteLength;
    console.info(`  ${model.padEnd(26)} OK    ${bytes} bytes`);
    continue;
  }
  const body = (await response.text()).slice(0, 150).replace(/\s+/g, " ");
  console.info(`  ${model.padEnd(26)} ${response.status}   ${body}`);
}
