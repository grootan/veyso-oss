import { prisma } from "@veyso/database";

/** What the launch projects in this database actually look like. */
const rows = await prisma.project.findMany({
  where: { kind: "launch" },
  include: { assets: true, jobs: { where: { type: "launch" }, orderBy: { createdAt: "desc" } } },
  orderBy: { createdAt: "desc" },
  take: 6,
});

if (rows.length === 0) console.info("no launch projects in this database");
for (const p of rows) {
  console.info(
    `${p.id.slice(0, 8)}  status=${p.status.padEnd(11)} assets=[${p.assets.map((a) => a.kind).join(",") || "none"}]`,
  );
  for (const j of p.jobs) {
    console.info(
      `           job ${j.status.padEnd(9)} attempts=${j.attemptCount} ${j.error ? j.error.slice(0, 70) : ""}`,
    );
  }
}
await prisma.$disconnect();
