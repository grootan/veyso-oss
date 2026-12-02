import { writeFileSync } from "node:fs";
import { buildLaunchPagePrompt, launchPageSystemPrompt, launchTemplates, type LaunchLogo } from "@veyso/core";

/** The exact prompt, for two looks, so what varies is visible rather than described. */
const logo: LaunchLogo = {
  kind: "wordmark",
  text: "Veyso",
  family: "Space Grotesk",
  matched: true,
  wanted: "Space Grotesk Variable",
};
const product = {
  name: "Veyso",
  url: "veyso.io",
  description: "upload a rough screen recording and Veyso cuts the dead air, writes the script and narrates it",
};

for (const template of [launchTemplates[2], launchTemplates[3]]) {
  writeFileSync(
    `${process.argv[2]}/prompt-${template.id}.txt`,
    buildLaunchPagePrompt({ product, template, logo, fonts: [] }),
  );
}
writeFileSync(`${process.argv[2]}/prompt-system.txt`, launchPageSystemPrompt());
console.info("written");
