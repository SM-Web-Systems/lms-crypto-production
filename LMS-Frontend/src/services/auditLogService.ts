import api from './api';
import type { ApiResponse } from '../types/api';
import { assertApiSuccess } from '../utils/apiError';

export interface AuditLogEntry {
  id: number;
  action: string;
  actorName: string;
  targetName: string | null;
  details: string | null;
  createdAt: string;
}

export interface AuditLogPage {
  entries: AuditLogEntry[];
  pagination: { page: number; limit: number; total: number };
}

export const auditLogService = {
  /** Role and permission changes, newest first. */
  async list(page: number, limit = 50): Promise<AuditLogPage> {
    const res = await api.get<ApiResponse<AuditLogPage>>('/admin/audit-log', { params: { page, limit } });
    return assertApiSuccess(res, 'Could not load the audit log.');
  },
};
