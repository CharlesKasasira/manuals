import { ForbiddenException } from "@nestjs/common";
import { Role } from "@prisma/client";
import { AssetsService } from "./assets.service";

describe("File deletion permissions", () => {
  it.each([
    [Role.manager, "owner", 0, true],
    [Role.manager, "other", 0, false],
    [Role.manager, "other", 1, true],
    [Role.admin, "other", 0, true]
  ] as const)("matches the delete endpoint for %s, uploader %s and %i editable links", async (role, uploadedById, count, allowed) => {
    const user = { id: "owner", role };
    const file = { id: "file", uploadedById, storagePath: "/private/path" };
    const asset = {
      findMany: jest.fn().mockResolvedValue([{ ...file, _count: { usages: count } }]),
      findUnique: jest.fn().mockResolvedValue({ ...file, usages: count ? [{ id: "link" }] : [] })
    };
    const service = new AssetsService({ asset } as never, {} as never, {} as never, { readableManualWhere: () => ({}) } as never);
    const [listed] = await service.list(user);
    expect(listed.canDelete).toBe(allowed);
    expect(listed).not.toHaveProperty("storagePath");
    const check = service.requireAssetWritable(user, file.id);
    if (allowed) await expect(check).resolves.toMatchObject({ id: "file" });
    else await expect(check).rejects.toThrow(ForbiddenException);
    expect(asset.findUnique.mock.calls[0][0].include.usages.where)
      .toEqual(asset.findMany.mock.calls[0][0].include._count.select.usages.where);
  });
});
