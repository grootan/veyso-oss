import { writeFileSync } from "node:fs";

/**
 * A real sentence from each candidate model, written to disk.
 *
 * A 200 with a body is not proof of audio — the only honest check is whether
 * ffprobe can decode what came back and for how long.
 */
const key = process.env.ELEVENLABS_API_KEY ?? "";
const out = process.argv[2];
const VOICE = "JBFqnCBsd6RMkjVDRZzb";
const LINE = "Record it rough. Veyso finishes it. A product demo in minutes, not an afternoon.";

for (const model of ["eleven_v3", "eleven_v4", "eleven_multilingual_v2"]) {
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ text: LINE, model_id: model, output_format: "mp3_44100_128" }),
  });
  if (!response.ok) {
    console.info(`${model}: ${response.status} ${(await response.text()).slice(0, 100)}`);
    continue;
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  writeFileSync(`${out}/${model}.mp3`, bytes);
  console.info(`${model}: ${bytes.length} bytes written`);
}
