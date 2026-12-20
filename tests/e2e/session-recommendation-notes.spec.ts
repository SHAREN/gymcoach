import { expect, test, type Page } from '@playwright/test';

async function seedSession(page: Page): Promise<string> {
  const exerciseResponse = await page.request.post('/api/exercises', {
    data: {
      name: 'E2E Compact Squat',
      muscleGroup: 'QUADS',
      category: 'COMPOUND',
      notes: 'Technique cue belongs on exercise detail only',
    },
  });
  expect(exerciseResponse.ok()).toBeTruthy();
  const exercise = await exerciseResponse.json();

  const programResponse = await page.request.post('/api/programs', {
    data: { name: 'E2E Recommendation Program', phase: 'Base' },
  });
  expect(programResponse.ok()).toBeTruthy();
  const program = await programResponse.json();

  const workoutResponse = await page.request.post('/api/programs/' + program.id + '/workouts', {
    data: { name: 'Recommendation day' },
  });
  expect(workoutResponse.ok()).toBeTruthy();
  const workout = await workoutResponse.json();

  const programmedResponse = await page.request.post(
    '/api/workouts/' + workout.id + '/program-exercises',
    {
      data: {
        exerciseId: exercise.id,
        targetSets: 3,
        targetRepsMin: 6,
        targetRepsMax: 12,
        targetRIR: 2,
        restSec: 90,
        notes: [
          'Alpha prescription: 3 sets; 12 reps',
          'Keep knees tracking over toes.',
          'Alpha metadata: Superset 1',
        ].join(String.fromCharCode(10)),
      },
    },
  );
  expect(programmedResponse.ok()).toBeTruthy();

  const sessionResponse = await page.request.post('/api/sessions', {
    data: { workoutId: workout.id },
  });
  expect(sessionResponse.ok()).toBeTruthy();
  const session = await sessionResponse.json();
  return session.id as string;
}

test('recommendation is explicit and reusable while the live card stays compact', async ({
  page,
}) => {
  const registerResponse = await page.request.post('/api/auth/register', {
    headers: { 'x-forwarded-for': '10.111.0.34' },
    data: {
      displayName: 'Recommendation E2E',
      email: 'e2e-recommendation-' + Date.now() + '@test.dev',
      password: 'supersecret',
    },
  });
  expect(registerResponse.ok()).toBeTruthy();

  const sessionId = await seedSession(page);
  await page.goto('/session/' + sessionId);

  const logger = page.getByTestId('full-set-input');
  await expect(page.getByRole('button', { name: 'Set 1 weight in KG' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Set 1 repetitions' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Set 1 reps in reserve' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm set 1' })).toBeVisible();
  await expect(logger.getByLabel('Quick entry')).toBeVisible();

  await expect(page.getByText('Technique cue belongs on exercise detail only')).toBeVisible();
  await page.getByRole('button', { name: /notes/i }).click();
  await expect(page.getByText('Keep knees tracking over toes.')).toBeVisible();
  await expect(page.getByText(/Alpha prescription/)).toHaveCount(0);
  await expect(page.getByText(/Alpha metadata/)).toHaveCount(0);

  await logger.getByLabel('Quick entry').fill('100x12@8');
  await logger.getByRole('button', { name: /log the set/i }).click();
  await page.getByRole('button', { name: 'Skip' }).click();

  const apply = page.getByRole('button', { name: 'Apply recommendation to set 2' });
  const reps = page.getByRole('button', { name: 'Set 2 repetitions' });
  await expect(apply).toBeVisible();
  await expect(reps).toHaveText('12');
  await expect(apply).toBeEnabled();

  await apply.click();
  await expect(apply).toBeDisabled();
  const recommendedReps = Number(await reps.textContent());
  expect(recommendedReps).not.toBe(12);

  await reps.click();
  await page.getByRole('dialog').getByRole('spinbutton').fill(String(recommendedReps + 1));
  await page.getByRole('button', { name: 'Apply value' }).click();
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(apply).toBeDisabled();

  await page.getByRole('button', { name: 'Undo set 1' }).click();
  await expect(page.getByRole('button', { name: 'Undo set 1' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirm set 1' })).toBeVisible();
});
