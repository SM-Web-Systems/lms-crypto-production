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
  /** Present only while the account is paused or has a pause scheduled. */
  accessPause?: { status: 'paused' | 'scheduled'; from: string | null; until: string | null };
}

interface UsersResponse {
  users: UserDirectoryItem[];
}

export const usersService = {
  /** GET /users (admin only). Returns all users with courseCodes. */
  async getUsers(): Promise<UserDirectoryItem[]> {
    const response = await api.get<ApiResponse<UsersResponse>>('/users');
    const data = assertApiSuccess(response, 'Could not load users.');
    return data.users;
  },

  /** PATCH /users/:id (admin only). Set courseCodes for a user. */
  async patchUserCourseCodes(userId: string, courseCodes: string[]): Promise<{ id: string; courseCodes: string[] }> {
    const response = await api.patch<ApiResponse<{ id: string; courseCodes: string[] }>>(`/users/${userId}`, {
      courseCodes,
    });
    return assertApiSuccess(response, 'Could not update course access for that user.');
  },
};
