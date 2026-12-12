import { query, queryOne } from '../config/database.js';
import { hasPermission } from '../middleware/rbac.js';
import { assertAccountActive } from './accountStatusService.js';
import { GitHubSourceError } from './githubCourseSource.js';

export function tenantForCreator(userId: string): string | null {
  assertAccountActive(userId);
  const user = queryOne<{ deletion_status: string | null }>('SELECT deletion_status FROM users WHERE id = ?', [userId]);
  if (!user || user.deletion_status === 'pending_deletion' || user.deletion_status === 'finalized'
    || !hasPermission(userId, 'course.create')) {
    throw new GitHubSourceError(403, 'Course creation permission is required');
  }
  if (hasPermission(userId, 'tenant.manage')) return null;
  const memberships = query<{ tenant_id: string }>('SELECT tenant_id FROM tenant_users WHERE user_id = ? LIMIT 2', [userId]);
  if (memberships.length > 1) {
    throw new GitHubSourceError(409, 'A single LMS tenant is required for this course');
  }
  return memberships[0]?.tenant_id ?? null;
}
