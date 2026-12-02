/** What `GET /api/public/shares/:slug` returns. */
export interface ShareLanguage {
  code: string;
  nativeName: string;
  direction: "ltr" | "rtl";
  video: string | null;
  cues: { id: string; start: number; end: number; text: string }[];
}

export interface PublicShare {
  title: string;
  poster: string | null;
  durationSeconds: number;
  startIn: "viewer" | "source";
  subtitlesWhenMuted: boolean;
  emailGate: boolean;
  madeWith: true;
  languages: ShareLanguage[];
}
