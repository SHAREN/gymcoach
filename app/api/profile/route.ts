import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { profileUpdateSchema } from '@/lib/schemas/profile';
import {
  applyCoachingProfilePatch,
  normalizeCoachingProfile,
} from '@/lib/schemas/coaching-profile';
import { Prisma } from '@/lib/prisma-client';

const MAX_PROFILE_BYTES = 128 * 1024;

const PROFILE_SELECT = {
  email: true,
  displayName: true,
  bodyweight: true,
  bodyweightGoalKg: true,
  sex: true,
  heightCm: true,
  goal: true,
  weeklyFrequency: true,
  coachNote: true,
  coachingProfile: true,
  coachingProfileUpdatedAt: true,
  unit: true,
  distanceUnit: true,
  effortScale: true,
} as const;

function profileResponse(user: NonNullable<Awaited<ReturnType<typeof findProfile>>>) {
  const { coachingProfile, coachingProfileUpdatedAt, ...base } = user;
  return {
    ...base,
    coachingProfile: normalizeCoachingProfile(coachingProfile, coachingProfileUpdatedAt),
  };
}

function findProfile(userId: string) {
  return db.user.findUnique({ where: { id: userId }, select: PROFILE_SELECT });
}

export async function GET() {
  try {
    const userId = await requireApiUserId();
    const user = await findProfile(userId);
    return NextResponse.json(user ? profileResponse(user) : null);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const userId = await requireApiUserId();
    const data = await parseJsonBody(req, profileUpdateSchema, { maxBytes: MAX_PROFILE_BYTES });
    const updated = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const current = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { coachingProfile: true },
      });
      const nextCoachingProfile = data.coachingProfile
        ? applyCoachingProfilePatch(current.coachingProfile, data.coachingProfile)
        : null;
      return tx.user.update({
        where: { id: userId },
        data: {
          ...(data.displayName !== undefined ? { displayName: data.displayName } : {}),
          ...(data.bodyweight !== undefined ? { bodyweight: data.bodyweight } : {}),
          ...(data.sex !== undefined ? { sex: data.sex } : {}),
          ...(data.heightCm !== undefined ? { heightCm: data.heightCm } : {}),
          ...(data.goal !== undefined ? { goal: data.goal } : {}),
          ...(data.weeklyFrequency !== undefined ? { weeklyFrequency: data.weeklyFrequency } : {}),
          // Empty after trim -> store null (a clear), not an empty-string note.
          ...(data.coachNote !== undefined
            ? { coachNote: data.coachNote ? data.coachNote : null }
            : {}),
          ...(nextCoachingProfile
            ? {
                coachingProfile: nextCoachingProfile as Prisma.InputJsonValue,
                coachingProfileUpdatedAt: new Date(nextCoachingProfile.updatedAt!),
              }
            : {}),
          ...(data.unit !== undefined ? { unit: data.unit } : {}),
          ...(data.bodyweightGoalKg !== undefined ? { bodyweightGoalKg: data.bodyweightGoalKg } : {}),
          ...(data.distanceUnit !== undefined ? { distanceUnit: data.distanceUnit } : {}),
          ...(data.effortScale !== undefined ? { effortScale: data.effortScale } : {}),
        },
        select: PROFILE_SELECT,
      });
    });
    return NextResponse.json(profileResponse(updated));
  } catch (err) {
    return handleApiError(err);
  }
}
