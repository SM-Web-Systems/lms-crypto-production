import type { RoleSummary } from '@/types/api';

/**
 * Role names for display only. Mirrors LMS-Frontend/src/utils/rolePresentation.ts so the app bundles on its own
 * (an EAS build or a checkout without the web folder); role-presentation.test.ts keeps the two in step.
 * Never infer access or a workspace from an assignment name.
 */
export interface RolePresentation {
  roleSummaries?: RoleSummary[];
  rbacRoles?: string[];
}

export function roleLabels(subject: RolePresentation | null | undefined): string[] {
  if (Array.isArray(subject?.roleSummaries)) return subject.roleSummaries.map(role => role.label || role.name);
  return [...new Set(subject?.rbacRoles ?? [])];
}

export function rolesText(subject: RolePresentation | null | undefined): string {
  if (!Array.isArray(subject?.roleSummaries) && !Array.isArray(subject?.rbacRoles)) return 'Roles unavailable';
  return roleLabels(subject).join(', ') || 'No roles assigned';
}

/** Discard old single-role hints on every verified session replacement. */
export function currentSessionUser<T extends { role?: string }>(user: T): Omit<T, 'role'> {
  const { role: _legacyHint, ...current } = user;
  return current;
}
