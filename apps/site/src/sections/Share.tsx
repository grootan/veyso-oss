import { Showcase } from "../components/Showcase";
import { ShareViz } from "../viz/ShowViz";

/**
 * Publishing: a page of its own and an embed.
 *
 * Checked against `packages/core/src/share.ts` (viewer-language start, the
 * quarter milestones) and the share routes. Nothing here about passwords,
 * expiry or removing the "Made with Veyso" line — none of those exist.
 */
export function Share() {
  return (
    <Showcase
      id="share"
      heading={"Send a link. Or put it on your site."}
      lede={
        "Publish a video and it gets a page of its own and an embed code to paste anywhere, for viewers who can reach your Veyso — put it behind your own authenticating proxy or VPN first. Unpublish it and both stop playing."
      }
      art={<ShareViz />}
      points={[
        [
          "It starts in the viewer's language",
          "The player has a language switch, and opens in the viewer's own language when the video has it.",
        ],
        [
          "Subtitles in every translated language",
          "Each translated language brings its subtitles, highlighted word by word, right to left in Arabic.",
        ],
        [
          "See how far they watched",
          "Views, unique viewers, and how many reached a quarter, half, three quarters and the end — by language, and by link or embed.",
        ],
        ["Ask for an email first, if you want", "Off unless you turn it on. The addresses are yours, as a CSV."],
      ]}
    />
  );
}
