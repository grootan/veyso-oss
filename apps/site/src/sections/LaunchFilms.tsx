import { Showcase } from "../components/Showcase";
import { LaunchViz } from "../viz/ShowViz";

/**
 * The second kind of project: a film made without a recording.
 *
 * Checked against the code — the two ways in in `apps/api/src/routes/brand.ts`,
 * the ten styles in `packages/core/src/launch-template.ts`, the lengths in
 * `apps/web/src/launch/LengthPicker.tsx`, five kept versions in
 * `packages/core/src/launch-versions.ts`.
 */
export function LaunchFilms() {
  return (
    <Showcase
      id="launch"
      heading={"No recording? Make a launch film."}
      lede={
        "Give Veyso your website, or a few sentences about the product. It writes the voice-over first, then an animated film around it — in your logo, your colours and your typeface."
      }
      art={<LaunchViz />}
      points={[
        [
          "Ten styles, 16 to 70 seconds",
          "Neon, Studio, Kinetic type, Cinematic minimal and six more — from a 16-second teaser to a 70-second film, rendered at 1080p.",
        ],
        [
          "Edit the script, or just ask",
          "Rewrite a line, or say what to change in plain words. Each change makes a new version, and the last five stay side by side to switch between.",
        ],
        [
          "Only what you told it",
          "From a website it works from what the page says. From a description, only claims you made can end up in the film.",
        ],
        [
          "Made when you ask",
          "A new version is made when you ask for it, on your own keys. The last five stay side by side, so asking again never loses the one you had.",
        ],
      ]}
    />
  );
}
