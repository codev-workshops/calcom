import type { Prisma } from "@calcom/prisma/client";

export function buildUserWhere({
  username,
  userId,
}: {
  username?: string;
  userId?: number;
}): Prisma.UserWhereInput {
  const where: Prisma.UserWhereInput = {};
  if (username) where.username = username;
  if (userId) where.id = userId;
  return where;
}
