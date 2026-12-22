import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Role } from "@prisma/client";
import { AssetsService } from "./assets.service";

describe("Files", () => {
  it.each([
    [Role.manager, "owner", 0, true],
    [Role.manager, "other", 0, false],
    [Role.manager, "owner", 1, false],
    [Role.admin, "other", 1, false],
    [Role.admin, "other", 0, true]
  ] as const)("checks both ownership and all references for %s / %s / %i", async (role, uploadedById, count, allowed) => {
    const user = { id: "owner", role };
    const file = { id: "file", uploadedById, storagePath: "/private/path" };
    const asset = {
      findMany: jest.fn().mockResolvedValue([{ ...file, usages: [], _count: { usages: count } }]),
      findUnique: jest.fn().mockResolvedValue(file),
      deleteMany: jest.fn().mockResolvedValue({ count: count ? 0 : 1 })
    };
    const service = new AssetsService({ asset } as never, {} as never, { record: jest.fn() } as never);
    const [listed] = await service.list(user);
    expect(listed.canDelete).toBe(allowed);
    expect(listed).not.toHaveProperty("storagePath");
    const result = service.remove(user, file.id);
    if (allowed) await expect(result).resolves.toEqual({ ok: true });
    else await expect(result).rejects.toThrow(count ? ConflictException : ForbiddenException);
    if (count) expect(asset.deleteMany).toHaveBeenCalledWith({ where: { id: file.id, usages: { none: {} } } });
  });
});
