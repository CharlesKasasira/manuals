import { fileIds, requireContent, syncFiles, workingPages } from "./document";

it("rejects empty rich text and accepts text or media", () => {
  expect(() => requireContent([{ draftContentHtml: "<h2>Heading</h2><br>" }])).toThrow("Add content");
  expect(() => requireContent([])).toThrow("Add content");
  expect(() => requireContent([{ draftContentHtml: "<p>&nbsp;<br>\u200b</p>", publishedContentHtml: "old" }])).toThrow("Add content");
  for (const draftContentHtml of ["Instructions", '<img src="/image.png">', '<video src="/clip.mp4"></video>']) {
    expect(() => requireContent([{ draftContentHtml }])).not.toThrow();
  }
});

it("uses the document after conversion and tracks each file once", () => {
  const doc = { slug: "__document", draftContentHtml: '<img src="/assets/one/download"><video src="/assets/one/download"></video>' };
  expect(workingPages([{ slug: "first" }, doc])).toEqual([doc]);
  expect([...fileIds([{ draftContentHtml: "<p>Example /assets/id/download</p>" }])]).toEqual([]);
  expect([...fileIds([doc])]).toEqual(["one"]);
});

it("keeps live references when replacing media in a revision", async () => {
  const tx = {
    assetUsage: { findMany: jest.fn().mockResolvedValue([{ assetId: "live", context: "both" }]), deleteMany: jest.fn(), createMany: jest.fn() },
    asset: { findMany: jest.fn().mockResolvedValue([{ id: "new" }]) }
  };
  await syncFiles(tx as never, "m", new Set(["new"]), { role: "manager", id: "author" });
  expect(tx.assetUsage.createMany).toHaveBeenCalledWith({ data: [
    { manualId: "m", assetId: "new", context: "draft" },
    { manualId: "m", assetId: "live", context: "published" }
  ] });
  tx.asset.findMany.mockResolvedValue([]);
  await expect(syncFiles(tx as never, "m", new Set(["other"]), { role: "manager", id: "author" })).rejects.toThrow("unavailable");
});
