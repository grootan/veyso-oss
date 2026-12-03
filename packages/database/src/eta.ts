import { Prisma } from "@prisma/client";
import type { Typical } from "@veyso/core";
import { prisma } from "./client.js";

/** How many recent jobs a median is taken over, and how few is too few to trust. */
const RECENT = 20;
const ENOUGH = 3;

/**
 * How long recent jobs of each kind took, for working out time left.
 *
 * Medians, so one job that sat behind a provider outage does not make every
 * estimate after it pessimistic. Processing and renders scale with the video,
 * so for those it is seconds of work per second of video. A browser export is
 * stored as a finished render that took no time here, so it is left out, as is
 * any job with no measurable length. `projectIds` narrows
 * the history for tests, which share a database with other tests' jobs.
 */
export async function typicalDurations(options: { projectIds?: string[] } = {}): Promise<Typical> {
  const scope =
    options.projectIds && options.projectIds.length > 0
      ? Prisma.sql`AND j."projectId" IN (${Prisma.join(options.projectIds)})`
      : Prisma.empty;

  const fixed = await prisma.$queryRaw<{ type: string; median: number; n: bigint }[]>`
    SELECT type::text AS type, percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) AS median, COUNT(*) AS n
    FROM (
      SELECT j.type, EXTRACT(EPOCH FROM (j."completedAt" - j."startedAt"))::float8 AS secs,
             ROW_NUMBER() OVER (PARTITION BY j.type ORDER BY j."completedAt" DESC) AS rn
      FROM "Job" j
      WHERE j.status = 'completed'::"JobStatus"
        AND j."startedAt" IS NOT NULL AND j."completedAt" IS NOT NULL
        AND j."completedAt" > j."startedAt"
        AND COALESCE(j.payload->>'renderedBy', '') <> 'browser'
        AND j.type IN ('launch'::"JobType", 'translate'::"JobType", 'language_voice'::"JobType")
        ${scope}
    ) recent
    WHERE rn <= ${RECENT}
    GROUP BY type`;

  const scaled = await prisma.$queryRaw<{ type: string; median: number; n: bigint }[]>`
    SELECT type::text AS type, percentile_cont(0.5) WITHIN GROUP (ORDER BY rate) AS median, COUNT(*) AS n
    FROM (
      SELECT j.type,
             EXTRACT(EPOCH FROM (j."completedAt" - j."startedAt"))::float8 / a."durationSeconds" AS rate,
             ROW_NUMBER() OVER (PARTITION BY j.type ORDER BY j."completedAt" DESC) AS rn
      FROM "Job" j
      JOIN LATERAL (
        SELECT v."durationSeconds" FROM "VideoAsset" v
        WHERE v."projectId" = j."projectId" AND v.kind = 'source'::"AssetKind" AND v."durationSeconds" > 0
        ORDER BY v."createdAt" DESC LIMIT 1
      ) a ON true
      WHERE j.status = 'completed'::"JobStatus"
        AND j."startedAt" IS NOT NULL AND j."completedAt" IS NOT NULL
        AND j."completedAt" > j."startedAt"
        AND COALESCE(j.payload->>'renderedBy', '') <> 'browser'
        AND j.type IN ('process'::"JobType", 'render'::"JobType")
        ${scope}
    ) recent
    WHERE rn <= ${RECENT}
    GROUP BY type`;

  const typical: Typical = { seconds: {}, perVideoSecond: {} };
  for (const row of fixed) if (Number(row.n) >= ENOUGH) typical.seconds[row.type] = Number(row.median);
  for (const row of scaled) if (Number(row.n) >= ENOUGH) typical.perVideoSecond[row.type] = Number(row.median);
  return typical;
}
