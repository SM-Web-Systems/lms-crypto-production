import { query } from '../config/database.js';
import {
  canWorkAdministrativeQueue, courseSupportRole, eligibleSupportUser, supportActor,
  type SupportActor, type SupportScope,
} from './supportAccessService.js';

function matchingTier(scope: SupportScope, level: number, actor: SupportActor): boolean {
  if (scope.queue === 'course' && level < 3) return courseSupportRole(actor, scope) !== null;
  if (!canWorkAdministrativeQueue(actor, scope)) return false;
  if (scope.queue === 'course') return actor.adminTier === 'admin-2' || actor.adminTier === 'super-admin';
  if (scope.queue === 'billing') return actor.adminTier === (level === 1 ? 'admin-2' : 'super-admin');
  return actor.adminTier === (['admin', 'admin-2', 'super-admin'] as const)[level - 1];
}

function candidates(scope: SupportScope, level: number): string[] {
  if (scope.queue === 'course' && level < 3) {
    const table = level === 1 ? 'course_tas' : 'course_lecturers';
    return query<{ user_id: string }>(
      'SELECT user_id FROM ' + table + ' WHERE course_id = ? ORDER BY assigned_at, user_id', [scope.course_id],
    ).map(row => row.user_id);
  }
  return query<{ id: string }>(
    `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
     WHERE ur.role_id IN ('role_admin', 'role_admin2', 'role_super_admin') ORDER BY u.id`,
  ).map(row => row.id);
}

export function supportQueueRecipients(scope: SupportScope, level: number, requesterId: string | null): string[] {
  const staff = candidates(scope, level)
    .filter(id => id !== requesterId && eligibleSupportUser(id))
    .map(id => supportActor(id))
    .filter(actor => matchingTier(scope, level, actor));
  if (scope.queue === 'course' && level === 3) {
    const extended = staff.filter(actor => actor.adminTier === 'admin-2');
    return (extended.length ? extended : staff).map(actor => actor.id);
  }
  return staff.map(actor => actor.id);
}

export function firstStaffedSupportLevel(scope: SupportScope, from: number, requesterId: string | null) {
  for (let level = from; level <= 3; level += 1) {
    const recipients = supportQueueRecipients(scope, level, requesterId);
    if (recipients.length) return { level, assigneeId: recipients[0] };
  }
  return null;
}
