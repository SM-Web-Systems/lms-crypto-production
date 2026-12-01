/**
 * Account access pause (staff holidays, internal team breaks). Admin levels with user.suspend.
 * A paused account can't sign in and its open sessions stop working; access returns by itself at the end.
 */
import api from './api';
import { assertApiSuccess } from '../utils/apiError';

export type PauseStatus = 'active' | 'paused' | 'scheduled';

export interface AccountPause {
  status: PauseStatus;
  /** UTC, 'YYYY-MM-DD HH:MM:SS' */
  from: string | null;
  until: string | null;
  reason: string | null;
  pausedByName?: string | null;
  setAt?: string | null;
  canManage?: boolean;
  cannotReason?: string | null;
}

export interface PauseRequest {
  /** ISO date-time; omit to start now */
  from?: string;
  /** ISO date-time; omit to pause until someone resumes it */
  until?: string;
  reason: string;
}

type Envelope<T> = { success: boolean; data: T };

export const accountAccessService = {
  async get(userId: string): Promise<AccountPause> {
    const res = await api.get<Envelope<AccountPause>>(`/admin/users/${userId}/access`);
    return assertApiSuccess(res, 'Could not load account access.');
  },
  async pause(userId: string, body: PauseRequest): Promise<AccountPause> {
    const res = await api.put<Envelope<AccountPause>>(`/admin/users/${userId}/access`, body);
    return assertApiSuccess(res, 'Could not pause this account.');
  },
  async resume(userId: string): Promise<AccountPause> {
    const res = await api.delete<Envelope<AccountPause>>(`/admin/users/${userId}/access`);
    return assertApiSuccess(res, 'Could not restore access.');
  },
  async pauseMany(userIds: string[], body: PauseRequest): Promise<{ paused: number }> {
    const res = await api.post<Envelope<{ paused: number }>>('/admin/users/access/pause', { userIds, ...body });
    return assertApiSuccess(res, 'Could not pause these accounts.');
  },
};

/** '2026-12-20 00:00:00' (UTC) → local date and time for display. */
export function formatPauseTime(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value.replace(' ', 'T') + 'Z');
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Short label for a directory row, or null when the account is not paused. */
export function pauseLabel(pause: { status: PauseStatus; from: string | null; until: string | null } | undefined): string | null {
  if (!pause || pause.status === 'active') return null;
  if (pause.status === 'scheduled') return `Pause starts ${formatPauseTime(pause.from)}`;
  return pause.until ? `Paused until ${formatPauseTime(pause.until)}` : 'Paused';
}

/** A date input value ('YYYY-MM-DD') as the start of that day in the browser's time zone, ISO. */
export function startOfLocalDay(dateValue: string): string {
  return new Date(`${dateValue}T00:00:00`).toISOString();
}
