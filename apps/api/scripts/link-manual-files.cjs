// Run once after building the API. Dry run unless --apply is supplied.
const { PrismaClient } = require("@prisma/client");
const { fileIds, syncFiles, workingPages } = require("../dist/src/manuals/document");
const { publishedContent, readerInclude } = require("../dist/src/manuals/publication");

const prisma = new PrismaClient();
async function linkFiles() {
  const apply = process.argv.includes("--apply");
  const manuals = await prisma.manual.findMany({ select: { id: true } });
  for (const { id } of manuals) {
    await prisma.$transaction(async tx => {
      const manual = await tx.manual.findUniqueOrThrow({
        where: { id }, include: { ...readerInclude(null), pages: true, assets: true }
      });
      if (manual.assets.length) return;
      const draft = fileIds(workingPages(manual.pages));
      const version = manual.publishedVersionId && await tx.manualVersion.findFirstOrThrow({
        where: { id: manual.publishedVersionId, manualId: id }, select: { snapshot: true }
      });
      const live = manual.publishedAt || manual.status === "published"
        ? fileIds(publishedContent(manual, version ? version.snapshot : undefined).pages) : new Set();
      const ids = [...new Set([...draft, ...live])];
      if (!ids.length) return;
      const files = await tx.asset.findMany({ where: { id: { in: ids } }, select: { id: true, visibility: true } });
      console.log(manual.slug, files, apply ? "linking" : "dry run");
      if (!apply) return;
      await syncFiles(tx, id, draft, null, live);
      // Legacy editor uploads copied the manual's visibility. Let the live
      // manual determine access instead, including after future changes.
      await tx.asset.updateMany({ where: { id: { in: ids } }, data: { visibility: "private" } });
    });
  }
}
linkFiles().finally(() => prisma.$disconnect());
