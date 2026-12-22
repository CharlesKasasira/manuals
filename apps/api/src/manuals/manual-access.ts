import { PermissionAction, Prisma, Role, Visibility } from "@prisma/client";

export type Actor = { id: string; role: Role } | null;

export function grantTarget(actor: NonNullable<Actor>): Prisma.PermissionGrantWhereInput {
  return { OR: [
    { userId: actor.id }, { role: actor.role },
    { team: { isActive: true, members: { some: { userId: actor.id } } } }
  ] };
}

export function workingWhere(actor: Actor, actions: PermissionAction[] = ["contribute", "review", "publish"]): Prisma.ManualWhereInput {
  if (actor?.role === Role.admin) return {};
  if (actor?.role !== Role.manager) return { id: { in: [] } };
  return { OR: [
    { ownerId: actor.id },
    { permissions: { some: { ...grantTarget(actor), action: { in: [...actions, "administer"] } } } }
  ] };
}

export const releasedWhere: Prisma.ManualWhereInput = {
  deletedAt: null, status: { not: "archived" },
  OR: [{ publishedAt: { not: null } }, { status: "published" }]
};

export function publishedWhere(actor: Actor): Prisma.ManualWhereInput {
  if (!actor) return { ...releasedWhere, visibility: Visibility.public };
  if (actor.role === Role.admin) return releasedWhere;
  return { AND: [releasedWhere, { OR: [
    { visibility: { in: ["public", "internal"] } },
    { permissions: { some: { ...grantTarget(actor), action: "read" } } },
    workingWhere(actor)
  ] }] };
}

// The query selects only this actor's grants. Never return the grants themselves.
export function capabilities(actor: Actor, manual: { ownerId: string; permissions?: { action: PermissionAction }[] }) {
  const grants = new Set(manual.permissions?.map(grant => grant.action));
  const allows = (action: PermissionAction) => actor?.role === Role.admin ||
    (actor?.role === Role.manager && (manual.ownerId === actor.id || grants.has("administer") || grants.has(action)));
  return { edit: allows("contribute"), review: allows("review"), publish: allows("publish") };
}
