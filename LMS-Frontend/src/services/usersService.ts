/**
 * Users API: directory (admin) and setting user course codes.
 */

import api from './api';
import { ApiResponse } from '../types/api';
import { assertApiSuccess } from '../utils/apiError';
import type { RolePresentation } from '../utils/rolePresentation';

export interface UserDirectoryItem extends RolePresentation {
  id: string;
  name: string;
  email: string;
  courseCodes: string[];
  /** Account above your level: email masked, higher roles shown as one "Higher access" badge. */
  restricted?: boolean;
  /** Admin directory only. 'disabled' while an administrator has switched the account off. */
  accountStatus?: 'active' | 'disabled' | 'scheduled';
  /** Start of a booked disable (scheduled only). */
  disabledFrom?: string | null;
  /** ISO time the account comes back on by itself, or null. */
  disabledUntil?: string | null;
  disabledReason?: string | null;
  disabledAt?: string | null;
}

interface UsersResponse {
  users: UserDirectoryItem[];
  /** Whether you may disable / enable accounts (user.suspend). The server checks again on every change. */
  canManageAccess?: boolean;
}

export type AccountChangeOutcome = 'disabled' | 'scheduled' | 'updated' | 'enabled' | 'already_active' | 'refused' | 'not_found';
export interface AccountChangeResult { userId: string; name: string | null; outcome: AccountChangeOutcome; message?: string }
export interface AccountChangeSummary { results: AccountChangeResult[]; changed: number; refused: number }

export const usersService = {
  /** GET /users (admin only). Returns all users with courseCodes. */
  async getUsers(): Promise<UserDirectoryItem[]> {
    const response = await api.get<ApiResponse<UsersResponse>>('/users');
    const data = assertApiSuccess(response, 'Could not load users.');
    return data.users;
  },

  /** GET /users with whether the caller may disable / enable accounts. */
  async getDirectory(): Promise<{ users: UserDirectoryItem[]; canManageAccess: boolean }> {
    const response = await api.get<ApiResponse<UsersResponse>>('/users');
    const data = assertApiSuccess(response, 'Could not load users.');
    return { users: data.users, canManageAccess: data.canManageAccess === true };
  },

  /** POST /users/disable. Revokes their sessions now; roles are kept. `until` is an optional ISO return date. */
  async disableUsers(userIds: string[], reason: string, until?: string | null, from?: string | null): Promise<AccountChangeSummary> {
    const response = await api.post<ApiResponse<AccountChangeSummary>>('/users/disable', { userIds, reason, ...(until ? { until } : {}), ...(from ? { from } : {}) });
    return assertApiSuccess(response, 'Could not disable those accounts.');
  },

  /** POST /users/enable. Access comes back with the same roles as before. */
  async enableUsers(userIds: string[], reason?: string): Promise<AccountChangeSummary> {
    const response = await api.post<ApiResponse<AccountChangeSummary>>('/users/enable', { userIds, ...(reason ? { reason } : {}) });
    return assertApiSuccess(response, 'Could not enable those accounts.');
  },

  /** PATCH /users/:id (admin only). Set courseCodes for a user. */
  async patchUserCourseCodes(userId: string, courseCodes: string[]): Promise<{ id: string; courseCodes: string[] }> {
    const response = await api.patch<ApiResponse<{ id: string; courseCodes: string[] }>>(`/users/${userId}`, {
      courseCodes,
    });
    return assertApiSuccess(response, 'Could not update course access for that user.');
  },
};
