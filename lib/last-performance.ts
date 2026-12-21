import { db } from '@/lib/db';
import { blockKey, blockSetWhere, equipmentPerformanceKey } from '@/lib/exercise-blocks';

export interface LastPerformance {
  exerciseId: string;
  sessionId: string;
  sessionStartedAt: Date;
  gymId: string | null;
  gymEquipmentId: string | null;
  equipmentName: string | null;
  sets: { weight: number; reps: number; rir: number | null }[];
  maxWeight: number;
  repsAtMaxWeight: number;
  cardio: { durationSec: number; distanceM: number; avgHr: number | null } | null;
}

export interface EquipmentPerformanceTarget {
  exerciseId: string;
  gymId: string | null;
  gymEquipmentId: string | null;
  block?: number;
  occurrences?: number;
}

interface EquipmentTargetGym {
  id: string;
  equipment?: Array<{
    id: string;
    exerciseLinks: Array<{ exerciseId: string }>;
  }>;
}

export function buildEquipmentPerformanceTargets(
  exerciseIds: string[],
  gym: EquipmentTargetGym | null | undefined,
): EquipmentPerformanceTarget[] {
  return exerciseIds.flatMap<EquipmentPerformanceTarget>((exerciseId) => {
    const linkedEquipment =
      gym?.equipment?.filter((equipment) =>
        equipment.exerciseLinks.some((link) => link.exerciseId === exerciseId),
      ) ?? [];
    if (linkedEquipment.length > 0) {
      return linkedEquipment.map((equipment) => ({
        exerciseId,
        gymId: gym?.id ?? null,
        gymEquipmentId: equipment.id,
      }));
    }
    return [{ exerciseId, gymId: gym?.id ?? null, gymEquipmentId: null }];
  });
}

// Fetches the previous performances for a list of exerciseIds, excluding the
// current session. For each exercise, we take the most recent session that
// contains it, then pull up all of its non-warmup sets.
//
// `blocks` (issue #429) adds one entry per block of a deliberately repeated
// exercise, keyed by blockKey(exerciseId, block): the last session's sets of
// that block only, so a 5x10 BBB block is not suggested from the heavy 5/3/1
// sets. Block 0 also reads sets stored without a block (written before the
// column existed, or in a workout holding the exercise once) and, when the
// caller passes the workout's occurrence count, sets whose stored block points
// past the last row (a row removed since), like effectiveSetBlock. The plain
// per-exercise entries are unchanged.
export async function getLastPerformances(
  userId: string,
  exerciseIds: string[],
  excludeSessionId: string | null,
  blocks: readonly { exerciseId: string; block: number; occurrences?: number }[] = [],
  equipmentTargets: EquipmentPerformanceTarget[] = [],
): Promise<Map<string, LastPerformance>> {
  if (exerciseIds.length === 0 && blocks.length === 0 && equipmentTargets.length === 0) return new Map();

  const result = new Map<string, LastPerformance>();
  const lookups: {
    key: string;
    exerciseId: string;
    block: number | null;
    occurrences?: number;
  }[] = [
    ...exerciseIds.map((exerciseId) => ({ key: exerciseId, exerciseId, block: null })),
    ...blocks.map(({ exerciseId, block, occurrences }) => ({
      key: blockKey(exerciseId, block),
      exerciseId,
      block,
      occurrences,
    })),
  ];

  // For each exercise: find the most recent set (excluding the current session,
  // excluding warmups), get its sessionId, then all the sets of that session
  // for this exercise.
  await Promise.all(
    lookups.map(async ({ key, exerciseId, block, occurrences }) => {
      const blockWhere = block == null ? {} : blockSetWhere(block, occurrences);
      const lastSet = await db.set.findFirst({
        where: {
          exerciseId,
          isWarmup: false,
          ...blockWhere,
          ...(excludeSessionId ? { sessionId: { not: excludeSessionId } } : {}),
          session: { userId },
        },
        orderBy: { completedAt: 'desc' },
        include: { session: { select: { startedAt: true, id: true, gymId: true } } },
      });
      if (!lastSet) return;

      const rows = await db.set.findMany({
        where: {
          sessionId: lastSet.sessionId,
          exerciseId,
          isWarmup: false,
          ...blockWhere,
        },
        orderBy: { setNumber: 'asc' },
        select: {
          weight: true,
          reps: true,
          rir: true,
          durationSec: true,
          distanceM: true,
          avgHr: true,
        },
      });

      const sets = rows.map(({ weight, reps, rir }) => ({ weight, reps, rir }));

      const maxWeight = Math.max(...sets.map((s) => s.weight));
      const repsAtMaxWeight = Math.max(
        ...sets.filter((s) => s.weight === maxWeight).map((s) => s.reps),
      );

      // Cardio totals (issue #176): a cardio set carries durationSec != null.
      // Sum duration/distance over the session's cardio sets and average the
      // heart rate across the sets that recorded one. Null when there are no
      // cardio sets (a strength exercise), so the UI branches cleanly.
      const cardioRows = rows.filter((r) => r.durationSec != null);
      let cardio: LastPerformance['cardio'] = null;
      if (cardioRows.length > 0) {
        const durationSec = cardioRows.reduce((acc, r) => acc + (r.durationSec ?? 0), 0);
        const distanceM = cardioRows.reduce((acc, r) => acc + (r.distanceM ?? 0), 0);
        const hrRows = cardioRows.filter((r) => r.avgHr != null);
        const avgHr =
          hrRows.length > 0
            ? Math.round(hrRows.reduce((acc, r) => acc + (r.avgHr ?? 0), 0) / hrRows.length)
            : null;
        cardio = { durationSec, distanceM, avgHr };
      }

      result.set(key, {
        exerciseId,
        sessionId: lastSet.sessionId,
        gymId: lastSet.session.gymId,
        gymEquipmentId: lastSet.gymEquipmentId,
        equipmentName: lastSet.equipmentNameSnapshot,
        sessionStartedAt: lastSet.session.startedAt,
        sets,
        maxWeight,
        repsAtMaxWeight,
        cardio,
      });
    }),
  );
  await Promise.all(equipmentTargets.map(async (target) => {
    const row = await getLastPerformance(userId, target, excludeSessionId);
    if (!row) return;
    const block = target.block == null ? target.exerciseId : blockKey(target.exerciseId, target.block);
    result.set(equipmentPerformanceKey(block, target.gymEquipmentId), row);
  }));
  return result;
}

export async function getLastPerformancesForEquipmentTargets(
  userId: string,
  targets: EquipmentPerformanceTarget[],
  excludeSessionId: string | null,
): Promise<LastPerformance[]> {
  const uniqueTargets = [
    ...new Map(
      targets.map((target) => [
        [target.exerciseId, target.gymId ?? '', target.gymEquipmentId ?? ''].join('::'),
        target,
      ]),
    ).values(),
  ];

  const performances = await Promise.all(
    uniqueTargets.map((target) => getLastPerformance(userId, target, excludeSessionId)),
  );
  return performances.filter((performance): performance is LastPerformance => performance != null);
}

async function getLastPerformance(
  userId: string,
  target: { exerciseId: string; gymId?: string | null; gymEquipmentId?: string | null; block?: number; occurrences?: number },
  excludeSessionId: string | null,
): Promise<LastPerformance | null> {
  const filtersEquipment = Object.prototype.hasOwnProperty.call(target, 'gymEquipmentId');
  const filtersGym = Object.prototype.hasOwnProperty.call(target, 'gymId');
  const block = target.block == null ? {} : blockSetWhere(target.block, target.occurrences);
  const lastSet = await db.set.findFirst({
    where: {
      exerciseId: target.exerciseId,
      isWarmup: false,
      ...block,
      ...(filtersEquipment ? { gymEquipmentId: target.gymEquipmentId ?? null } : {}),
      ...(excludeSessionId ? { sessionId: { not: excludeSessionId } } : {}),
      session: {
        userId,
        ...(filtersGym ? { gymId: target.gymId ?? null } : {}),
      },
    },
    orderBy: { completedAt: 'desc' },
    include: { session: { select: { startedAt: true, id: true, gymId: true } } },
  });
  if (!lastSet) return null;

  const rows = await db.set.findMany({
    where: {
      sessionId: lastSet.sessionId,
      exerciseId: target.exerciseId,
      isWarmup: false,
      gymEquipmentId: lastSet.gymEquipmentId,
      ...block,
    },
    orderBy: { setNumber: 'asc' },
    select: {
      weight: true,
      reps: true,
      rir: true,
      durationSec: true,
      distanceM: true,
      avgHr: true,
    },
  });

  const sets = rows.map(({ weight, reps, rir }) => ({ weight, reps, rir }));
  const maxWeight = Math.max(...sets.map((set) => set.weight));
  const repsAtMaxWeight = Math.max(
    ...sets.filter((set) => set.weight === maxWeight).map((set) => set.reps),
  );

  const cardioRows = rows.filter((row) => row.durationSec != null);
  let cardio: LastPerformance['cardio'] = null;
  if (cardioRows.length > 0) {
    const durationSec = cardioRows.reduce((acc, row) => acc + (row.durationSec ?? 0), 0);
    const distanceM = cardioRows.reduce((acc, row) => acc + (row.distanceM ?? 0), 0);
    const hrRows = cardioRows.filter((row) => row.avgHr != null);
    const avgHr =
      hrRows.length > 0
        ? Math.round(hrRows.reduce((acc, row) => acc + (row.avgHr ?? 0), 0) / hrRows.length)
        : null;
    cardio = { durationSec, distanceM, avgHr };
  }

  return {
    exerciseId: target.exerciseId,
    sessionId: lastSet.session.id,
    sessionStartedAt: lastSet.session.startedAt,
    gymId: lastSet.session.gymId,
    gymEquipmentId: lastSet.gymEquipmentId,
    equipmentName: lastSet.equipmentNameSnapshot,
    sets,
    maxWeight,
    repsAtMaxWeight,
    cardio,
  };
}
