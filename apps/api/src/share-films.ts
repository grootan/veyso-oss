import { languageByCode, type CaptionCue } from "@veyso/core";
import { prisma } from "@veyso/database";
import { toLanguageView } from "./routes/languages.js";

export interface ShareFilm {
  code: string;
  nativeName: string;
  direction: "ltr" | "rtl";
  /** What the player loads: the file, not a download of it. */
  video: string;
  cues: CaptionCue[];
}

export interface Playable {
  title: string;
  poster: string | null;
  durationSeconds: number;
  /** The launch version played; null for a demo. */
  version: { id: string; number: number } | null;
  /** The English first, then each exported language in the order they were made. */
  films: ShareFilm[];
}

/**
 * What a share plays, worked out now rather than copied at publish time: a
 * demo follows its latest export, a launch film its shared version — or the
 * newest ready one when that version is gone. Null when there is no English
 * film to play, which the public routes answer as "not available".
 */
export async function playable(share: { projectId: string; launchVersionId: string | null }): Promise<Playable | null> {
  const project = await prisma.project.findUnique({
    where: { id: share.projectId },
    select: { name: true, kind: true },
  });
  if (!project) return null;

  if (project.kind === "launch") {
    const chosen = share.launchVersionId
      ? await prisma.launchVersion.findFirst({
          where: { id: share.launchVersionId, projectId: share.projectId, status: "ready" },
        })
      : null;
    const version =
      chosen ??
      (await prisma.launchVersion.findFirst({
        where: { projectId: share.projectId, status: "ready" },
        orderBy: { number: "desc" },
      }));
    if (!version?.videoKey) return null;
    return {
      title: project.name,
      poster: version.thumbnailKey ? `/assets/${version.thumbnailKey}` : null,
      durationSeconds: version.durationSeconds ?? 0,
      version: { id: version.id, number: version.number },
      films: [english(version.videoKey), ...(await languageFilms(share.projectId, version.id))],
    };
  }

  const latest = await prisma.renderJob.findFirst({
    where: { projectId: share.projectId, output: { isNot: null } },
    orderBy: { createdAt: "desc" },
    include: { output: true },
  });
  if (!latest?.output) return null;
  return {
    title: project.name,
    poster: null,
    durationSeconds: latest.output.durationSeconds,
    version: null,
    films: [english(latest.output.key), ...(await languageFilms(share.projectId, null))],
  };
}

const english = (key: string): ShareFilm => ({
  code: "en",
  nativeName: "English",
  direction: "ltr",
  video: `/assets/${key}`,
  cues: [],
});

async function languageFilms(projectId: string, launchVersionId: string | null): Promise<ShareFilm[]> {
  const rows = await prisma.videoLanguage.findMany({
    where: { projectId, launchVersionId, videoKey: { not: null } },
    orderBy: { createdAt: "asc" },
  });
  return rows.flatMap((row): ShareFilm[] => {
    const language = languageByCode(row.language);
    if (!language || !row.videoKey) return [];
    return [
      {
        code: language.code,
        nativeName: language.nativeName,
        direction: language.direction,
        video: `/assets/${row.videoKey}`,
        cues: toLanguageView(row, null).cues,
      },
    ];
  });
}
