// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyCoachingProfilePatch, emptyCoachingProfile } from '@/lib/schemas/coaching-profile';
import { CoachingProfileSection } from './coaching-profile-section';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CoachingProfileSection', () => {
  it('renders every structured group and saves safety fields as a partial patch', async () => {
    const profile = emptyCoachingProfile();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          coachingProfile: { ...profile, updatedAt: '2026-07-18T10:00:00.000Z' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(<CoachingProfileSection initial={profile} />);

    expect(screen.getByRole('heading', { name: 'Coaching profile' })).toBeInTheDocument();
    expect(screen.getByText('Safety and feasible schedule')).toBeInTheDocument();
    expect(screen.getByText('Current limitations')).toBeInTheDocument();
    expect(screen.getByText('Priorities and preferences')).toBeInTheDocument();
    expect(screen.getByText('Baseline recovery context')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save safety and schedule' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const init = fetchMock.mock.calls[0]?.[1];
    const body = JSON.parse(String(init?.body)) as { coachingProfile: Record<string, unknown> };
    expect(Object.keys(body.coachingProfile).sort()).toEqual([
      'availableWeekdays',
      'healthStatus',
      'maximumSessionDurationMin',
      'trainingLevel',
    ]);
    expect(body.coachingProfile.healthStatus).toEqual({ state: 'UNKNOWN', value: null });
  });

  it('shows conservative medical-clearance copy', () => {
    const profile = applyCoachingProfilePatch(
      null,
      { healthStatus: { state: 'KNOWN', value: 'MEDICAL_CLEARANCE_REQUIRED' } },
      new Date('2026-07-18T10:00:00.000Z'),
    );

    render(<CoachingProfileSection initial={profile} />);

    expect(
      screen.getByText(
        /Treat this as a hard safety flag until an appropriate qualified professional clears ordinary training/u,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/GymCoach does not diagnose/u)).toBeInTheDocument();
  });

  it('gives every repeated structured-profile select an accessible name', () => {
    const profile = applyCoachingProfilePatch(
      null,
      {
        limitations: {
          state: 'KNOWN',
          value: {
            entries: [
              {
                kind: 'FORBIDDEN_EXERCISE',
                label: 'Request constraint',
                affectedExerciseNames: ['Bench press'],
              },
            ],
          },
        },
        outsideActivities: {
          state: 'KNOWN',
          value: [{ type: 'SPORT', name: 'Field sport', intensity: 'MODERATE' }],
        },
      },
      new Date('2026-07-18T10:00:00.000Z'),
    );

    render(<CoachingProfileSection initial={profile} />);

    expect(screen.getByRole('combobox', { name: /^Type$/u })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Activity type' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Typical intensity' })).toBeInTheDocument();
  });

  it('keeps a failed section retryable', async () => {
    const profile = emptyCoachingProfile();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            coachingProfile: { ...profile, updatedAt: '2026-07-18T10:00:00.000Z' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    render(<CoachingProfileSection initial={profile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save recovery baseline' }));

    expect(await screen.findByRole('button', { name: 'Retry save' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it('validates a cleared known average-sleep value before building the save payload', () => {
    const profile = applyCoachingProfilePatch(
      null,
      { averageSleepHours: { state: 'KNOWN', value: 7.5 } },
      new Date('2026-07-18T10:00:00.000Z'),
    );
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    render(<CoachingProfileSection initial={profile} />);

    const input = screen.getByRole('spinbutton', { name: 'Average sleep (hours)' });
    fireEvent.change(input, { target: { value: '' } });

    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Check the highlighted coaching-profile fields.',
    );
    const save = screen.getByRole('button', { name: 'Save recovery baseline' });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
