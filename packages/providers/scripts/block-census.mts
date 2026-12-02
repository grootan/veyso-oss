import Anthropic from "@anthropic-ai/sdk";

/**
 * What an Opus 5.5 reply is actually made of.
 *
 * The launch generation reported 32,000 output tokens for 9,124 characters of
 * text, which is impossible for prose or code — so most of the budget went
 * into blocks the provider filters out. A tiny request answers that for a few
 * cents rather than another twenty-minute page.
 */
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const response = await client.messages
  .stream({
    model: "claude-opus-5-5",
    max_tokens: 2000,
    system: "You write HTML pages.",
    messages: [{ role: "user", content: "Write a minimal HTML page with a red square. Return only the page." }],
  })
  .finalMessage();

console.info(`stop_reason : ${response.stop_reason}`);
console.info(`output      : ${response.usage?.output_tokens} tokens`);
for (const block of response.content) {
  const size = block.type === "text" ? block.text.length : JSON.stringify(block).length;
  console.info(`block       : ${block.type} (${size} chars)`);
}
const text = response.content
  .filter((b): b is Anthropic.TextBlock => b.type === "text")
  .map((b) => b.text)
  .join("");
console.info(`text kept   : ${text.length} chars`);
console.info(`ratio       : ${(text.length / (response.usage?.output_tokens ?? 1)).toFixed(2)} chars/token`);
