import { listNarrators } from "../src/routes/voices.js";

/** What the picker will actually show. */
const narrators = await listNarrators(process.env.ELEVENLABS_API_KEY ?? "");
console.info(`${narrators.length} narrators`);
for (const one of narrators.slice(0, 8)) {
  console.info(`  ${one.id.padEnd(22)} ${one.name.padEnd(42)} ${one.description}`);
}
console.info(`  preview urls: ${narrators.filter((one) => one.previewUrl).length}/${narrators.length}`);
