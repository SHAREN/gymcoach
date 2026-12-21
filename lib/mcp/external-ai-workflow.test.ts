import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { tx, db } = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    mcpMutation: { findUnique: vi.fn(), create: vi.fn() },
    exercise: { findMany: vi.fn() },
    session: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
    set: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    gymEquipment: { findFirst: vi.fn() },
  };
  return { tx, db: { $transaction: vi.fn(), mcpMutation: { findUnique: vi.fn() } } };
});

vi.mock('@/lib/db', () => ({ db }));

import { importOrUpdateWorkoutData } from '@/lib/mcp/external-ai-workflow';

const START = '2026-09-05T04:00:00.000Z';
const END = '2026-09-05T04:45:00.000Z';
const SET_TIME = '2026-09-05T04:15:00.000Z';
const PATCH = {
  operationId: 'session-reps-only',
  sessionId: 'session-1',
  sets: [{ id: 'set-1', reps: 9 }],
};

function seed() {
  const session = {
    id: 'session-1',
    gymId: 'gym-1',
    startedAt: new Date(START),
    finishedAt: new Date(END) as Date | null,
    notes: 'Session notes',
  };
  const set = {
    id: 'set-1',
    sessionId: session.id,
    exerciseId: 'exercise-1',
    gymEquipmentId: 'machine-1',
    equipmentNameSnapshot: 'Machine at the time',
    equipmentLoadSnapshot: { version: 1 },
    setNumber: 1,
    weight: 75,
    reps: 8,
    rir: 2.5,
    notes: 'Set notes',
    isWarmup: true,
    isDropSet: true,
    completedAt: new Date(SET_TIME),
  };
  // Prisma leaves undefined fields alone but stores explicit null and false.
  const defined = (data: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
  tx.exercise.findMany.mockResolvedValue([{ id: set.exerciseId }]);
  tx.session.findFirst.mockResolvedValue(session);
  tx.session.update.mockImplementation(async ({ data }) => ({ ...session, ...defined(data) }));
  tx.set.findFirst.mockResolvedValue(set);
  tx.set.update.mockImplementation(async ({ data }) => ({ ...set, ...defined(data) }));
  return { session, set };
}

describe('MCP workout patch', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.mcpMutation.findUnique.mockResolvedValue(null);
    tx.mcpMutation.findUnique.mockResolvedValue(null);
    db.$transaction.mockImplementation(async (run) => run(tx));
  });

  it('updates just the reps and preserves RIR, note, flags, time, duration and historical equipment', async () => {
    const { session, set } = seed();
    await importOrUpdateWorkoutData('user', 'token', PATCH);
    expect(await tx.session.update.mock.results[0]!.value).toEqual(session);
    expect(await tx.set.update.mock.results[0]!.value).toEqual({ ...set, reps: 9 });
    expect(tx.gymEquipment.findFirst).not.toHaveBeenCalled();
  });

  it('preserves omission even when the caller uses the older required-fields request shape', async () => {
    const { session, set } = seed();
    await importOrUpdateWorkoutData('user', 'token', {
      ...PATCH,
      startedAt: START,
      sets: [{ ...PATCH.sets[0]!, exerciseId: set.exerciseId, setNumber: set.setNumber, weight: set.weight }],
    });
    expect(await tx.session.update.mock.results[0]!.value).toEqual(session);
    expect(await tx.set.update.mock.results[0]!.value).toEqual({ ...set, reps: 9 });
  });

  it('applies explicit null, false, RIR zero and replacement timestamps without clearing other fields', async () => {
    const { session, set } = seed();
    await importOrUpdateWorkoutData('user', 'token', {
      ...PATCH,
      finishedAt: null,
      notes: null,
      sets: [{ id: set.id, completedAt: START, rir: 0, notes: null, isWarmup: false, isDropSet: false, gymEquipmentId: null }],
    });
    expect(await tx.session.update.mock.results[0]!.value).toEqual({ ...session, finishedAt: null, notes: null });
    expect(await tx.set.update.mock.results[0]!.value).toMatchObject({
      weight: set.weight, reps: set.reps, rir: 0, notes: null, isWarmup: false, isDropSet: false,
      completedAt: new Date(START), gymEquipmentId: null, equipmentNameSnapshot: null,
    });
    await importOrUpdateWorkoutData('user', 'token', { ...PATCH, sets: [{ id: set.id, rir: null }] });
    expect(await tx.set.update.mock.results[1]!.value).toMatchObject({ rir: null, isWarmup: true, isDropSet: true });
  });

  it('keeps ongoing sessions ongoing when the finish time is omitted', async () => {
    const { session } = seed();
    session.finishedAt = null;
    await importOrUpdateWorkoutData('user', 'token', PATCH);
    expect(await tx.session.update.mock.results[0]!.value).toEqual(session);
  });

  it('retains the defaults on create and requires the identity, load and reps for new sets', async () => {
    tx.exercise.findMany.mockResolvedValue([{ id: 'exercise-1' }]);
    tx.session.create.mockResolvedValue({ id: 'session-1', gymId: null });
    tx.set.create.mockResolvedValue({ id: 'set-1' });
    const creation = {
      operationId: 'create-workout-001', startedAt: START,
      sets: [{ exerciseId: 'exercise-1', setNumber: 1, weight: 0, reps: 1 }],
    };
    await importOrUpdateWorkoutData('user', 'token', creation);
    expect(tx.session.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ startedAt: new Date(START), finishedAt: new Date(START) }) }),
    );
    expect(tx.set.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ weight: 0, rir: null, isWarmup: false, isDropSet: false, completedAt: new Date(START) }) }),
    );
    await expect(importOrUpdateWorkoutData('user', 'token', { ...creation, startedAt: undefined }))
      .rejects.toThrow('startedAt is required');
    await expect(importOrUpdateWorkoutData('user', 'token', { ...creation, sets: [{ ...creation.sets[0]!, weight: undefined }] }))
      .rejects.toThrow('setNumber, weight and reps are required');
  });

  it('rejects a finish earlier than the existing start and a set from another session', async () => {
    seed();
    await expect(importOrUpdateWorkoutData('user', 'token', { ...PATCH, finishedAt: '2026-09-05T03:59:00Z' }))
      .rejects.toThrow('finishedAt must not be earlier');
    tx.set.findFirst.mockResolvedValue(null);
    tx.set.findUnique.mockResolvedValue({ id: 'set-1' });
    await expect(importOrUpdateWorkoutData('user', 'token', PATCH)).rejects.toThrow('Set ID belongs to another session');
    expect(tx.set.update).not.toHaveBeenCalled();
  });

  it('replays legacy entries with omitted flags instead of writing a second time', async () => {
    const oldOp = { operationId: 'legacy-create-01', startedAt: START, sets: [{ exerciseId: 'exercise-1', setNumber: 1, weight: 75, reps: 8 }] };
    const previousShape = { ...oldOp, sets: [{ ...oldOp.sets[0]!, isWarmup: false, isDropSet: false }] };
    const payloadHash = createHash('sha256').update(JSON.stringify(previousShape)).digest('hex');
    db.mcpMutation.findUnique.mockResolvedValue({ payloadHash, result: { sessionId: 'original-1' } });
    await expect(importOrUpdateWorkoutData('user', 'token', oldOp))
      .resolves.toEqual({ sessionId: 'original-1', idempotentReplay: true });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('distinguishes omitted and explicit false in newly written journal entries', async () => {
    seed();
    await importOrUpdateWorkoutData('user', 'token', PATCH);
    const journal = tx.mcpMutation.create.mock.calls[0]![0].data;
    db.mcpMutation.findUnique.mockResolvedValue(journal);
    await expect(importOrUpdateWorkoutData('user', 'token', PATCH))
      .resolves.toMatchObject({ idempotentReplay: true });
    await expect(importOrUpdateWorkoutData('user', 'token', { ...PATCH, sets: [{ ...PATCH.sets[0]!, isWarmup: false }] }))
      .rejects.toThrow('different payload');
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });
});
