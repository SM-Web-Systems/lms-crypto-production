import { query, queryOne } from '../config/database.js';
import { getUserPermissions } from '../middleware/rbac.js';
import { getCurrentAdminTier } from './administratorPolicy.js';

export type SupportQueue = 'course' | 'system' | 'billing';

export type SupportScope = {
  queue: SupportQueue;
  course_id: string | null;
  tenant_id: string | null;
};

export type SupportActor = {
  id: string;
  permissions: Set<string>;
  adminTier: ReturnType<typeof getCurrentAdminTier>;
  tenantIds: Set<string>;
  adminTenantIds: Set<string>;
};

export function supportActor(id: string, permissions = new Set(getUserPermissions(id))): SupportActor {
  const memberships = query<{ tenant_id: string; tenant_role: string }>(
    'SELECT tenant_id, tenant_role FROM tenant_users WHERE user_id = ?', [id],
  );
  return {
    id, permissions, adminTier: getCurrentAdminTier(id),
    tenantIds: new Set(memberships.map(row => row.tenant_id)),
    adminTenantIds: new Set(memberships.filter(row => row.tenant_role === 'admin').map(row => row.tenant_id)),
  };
}

export function eligibleSupportUser(id: string): boolean {
  return !!queryOne(`SELECT id FROM users WHERE id = ? AND account_status = 'active'
    AND (deletion_status IS NULL OR deletion_status = 'legal_hold')`, [id]);
}

export function courseSupportRole(actor: SupportActor, scope: SupportScope): 'ta' | 'lecturer' | null {
  if (!actor.permissions.has('support.course_queue') || !scope.course_id ||
      (scope.tenant_id !== null && !actor.tenantIds.has(scope.tenant_id))) return null;
  const assignment = queryOne<{ lecturer: number; ta: number }>(
    `SELECT EXISTS (SELECT 1 FROM course_lecturers WHERE course_id = c.id AND user_id = ?) AS lecturer,
            EXISTS (SELECT 1 FROM course_tas WHERE course_id = c.id AND user_id = ?) AS ta
     FROM courses c WHERE c.id = ? AND c.tenant_id IS ?`,
    [actor.id, actor.id, scope.course_id, scope.tenant_id],
  );
  if (assignment?.lecturer) return 'lecturer';
  return assignment?.ta ? 'ta' : null;
}

export function canWorkAdministrativeQueue(actor: SupportActor, scope: SupportScope): boolean {
  if (!actor.adminTier ||
      (scope.tenant_id !== null && !actor.permissions.has('tenant.manage') &&
       !actor.adminTenantIds.has(scope.tenant_id))) return false;
  if (scope.queue === 'system') return actor.permissions.has('support.system_queue');
  if (actor.adminTier === 'admin') return false;
  return actor.permissions.has(scope.queue === 'billing' ? 'support.billing_queue' : 'support.manage');
}

/** Staff never work a ticket they raised themselves; they use the requester side (view=own) like anyone else. */
export function canWorkTicket(actor: SupportActor, scope: SupportScope & { requester_id?: string | null }): boolean {
  if (scope.requester_id === actor.id) return false;
  return canWorkAdministrativeQueue(actor, scope) ||
    (scope.queue === 'course' && courseSupportRole(actor, scope) !== null);
}

type TicketAccess = SupportScope & { requester_id: string | null };

export function canViewTicket(actor: SupportActor, ticket: TicketAccess, view: 'own' | 'staff'): boolean {
  return view === 'own'
    ? ticket.requester_id === actor.id && actor.permissions.has('support.view_own')
    : canWorkTicket(actor, ticket);
}

export function canReplyToTicket(actor: SupportActor, ticket: TicketAccess, side: 'requester' | 'staff'): boolean {
  return canViewTicket(actor, ticket, side === 'requester' ? 'own' : 'staff');
}

export function canAddTicketNote(actor: SupportActor, ticket: TicketAccess): boolean {
  return canWorkTicket(actor, ticket);
}

export function canChangeTicketStatus(actor: SupportActor, ticket: TicketAccess): boolean {
  return canWorkTicket(actor, ticket);
}

export function canAssignTicket(actor: SupportActor, ticket: TicketAccess, assignee: SupportActor): boolean {
  if (assignee.id === ticket.requester_id || !eligibleSupportUser(assignee.id) || !canWorkTicket(assignee, ticket)) return false;
  if (canWorkAdministrativeQueue(actor, ticket)) return true;
  return ticket.queue === 'course' && courseSupportRole(actor, ticket) === 'lecturer' &&
    !!queryOne('SELECT 1 FROM course_tas WHERE course_id = ? AND user_id = ?', [ticket.course_id, assignee.id]) &&
    courseSupportRole(assignee, ticket) !== null;
}

export function canMoveTicket(actor: SupportActor, source: TicketAccess, destination: SupportScope): boolean {
  if ((source.queue === 'billing' || destination.queue === 'billing') &&
      actor.adminTier !== 'admin-2' && actor.adminTier !== 'super-admin') return false;
  return canWorkTicket(actor, source) && canWorkTicket(actor, destination);
}

export function canRateTicket(actor: SupportActor, ticket: TicketAccess): boolean {
  return canViewTicket(actor, ticket, 'own');
}

export function canReadTicketMessage(
  actor: SupportActor, ticket: TicketAccess, source: SupportScope,
  isInternal: boolean, view: 'own' | 'staff',
): boolean {
  if (!canViewTicket(actor, ticket, view)) return false;
  if (actor.id === ticket.requester_id && isInternal) return false;
  if (view === 'own') return true;
  if (source.queue === 'billing' || source.tenant_id !== ticket.tenant_id ||
      (source.queue === 'course' && source.course_id !== ticket.course_id)) {
    return canWorkTicket(actor, source);
  }
  return true;
}

export function canDownloadTicketAttachment(
  actor: SupportActor, ticket: TicketAccess, source: SupportScope,
  isInternal: boolean, view: 'own' | 'staff',
): boolean {
  return canReadTicketMessage(actor, ticket, source, isInternal, view);
}
