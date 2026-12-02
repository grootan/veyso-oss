import { launchTemplates } from "@veyso/core";
import { inlineFontFaces } from "@veyso/remotion/fonts-inline";

/** Every template's faces must actually inline, or its video is in the wrong type. */
let bad = 0;
for (const template of launchTemplates) {
  const families = Array.from(new Set(Object.values(template.fonts)));
  const css = inlineFontFaces(families, [400, 500, 700]);
  const faces = (css.match(/@font-face/g) ?? []).length;
  const missing = families.filter((family) => !css.includes(`'${family}'`) && !css.includes(`"${family}"`));
  if (missing.length) bad += 1;
  console.info(
    `${template.id.padEnd(9)} ${families.length} families -> ${faces} faces, ${Math.round(css.length / 1024)}KB` +
      (missing.length ? `  MISSING: ${missing.join(", ")}` : ""),
  );
}
process.exitCode = bad ? 1 : 0;
