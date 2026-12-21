/**
 * UserRoleManager — Admin UI for viewing and managing RBAC user-role assignments.
 *
 * Left panel:  user directory with client-side search (name, email or role) and a role filter.
 * Right panel: selected user's RBAC roles with assign / remove actions. It stays on screen
 *              beside the list on wide screens (Layout's <main> must not be a scroll box).
 *
 * Accounts above your own level come back from the server as `restricted`: masked email and one
 * "Higher access" badge. Their roles can't be opened or changed here.
 *
 * All mutations are authoritative on the backend; the frontend shows every
 * assignable role and displays backend 403 rejections verbatim.
 *
 * Account access: admins with user.suspend can tick one or many accounts and disable them (staff on
 * holiday, a team on a break, test accounts) or enable them again. Disabled accounts show a
 * "Disabled" badge; roles are never changed by this.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardTitle } from './Card';
import { Button } from './Button';
import { Users, Shield, Search, AlertCircle, Loader2, Info, X, Ban } from 'lucide-react';
import { usersService, type UserDirectoryItem } from '../services/usersService';
import { rbacService, type RbacRole, type UserRole, type RoleManagementOptions } from '../services/rbacService';
import { RoleBadges } from './RoleBadges';
import { roleLabels } from '../utils/rolePresentation';
import { RoleRequestQueue } from './RoleRequestQueue';
import { getErrorMessage } from '../utils/apiError';
import { AccountAccessForm, type AccountAccessTarget } from './AccountAccessForm';
import { describeAccountChange } from '../utils/accountAccess';

const isDisabled = (u: UserDirectoryItem) => u.accountStatus === 'disabled';
const isScheduled = (u: UserDirectoryItem) => u.accountStatus === 'scheduled';
const dateLabel = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

// ── Types ──────────────────────────────────────────────────────────────────
type LoadState = 'idle' | 'loading' | 'error' | 'data';

// ── Component ──────────────────────────────────────────────────────────────
export function UserRoleManager() {
  // ── User list state ────────────────────────────────────────────────────
  const [users, setUsers] = useState<UserDirectoryItem[]>([]);
  const [allRoles, setAllRoles] = useState<RbacRole[]>([]);
  const [roleOptions, setRoleOptions] = useState<RoleManagementOptions | null>(null);
  const selectedId = useRef<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const [listState, setListState] = useState<LoadState>('idle');
  const [listError, setListError] = useState('');
  // ?search= prefills the directory search (the CRM's "Find in LMS" link sends an email address).
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('search')?.trim().slice(0, 200) ?? '');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'disabled' | 'scheduled'>('');

  // ── Account access (disable / enable) ──────────────────────────────────
  const [canManageAccess, setCanManageAccess] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [accessForm, setAccessForm] = useState<{ mode: 'disable' | 'enable'; targets: AccountAccessTarget[] } | null>(null);
  const [accessMessage, setAccessMessage] = useState('');
  const accessFormRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (accessForm) accessFormRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [accessForm]);

  // ── Selected user state ────────────────────────────────────────────────
  const [selectedUser, setSelectedUser] = useState<UserDirectoryItem | null>(null);
  const [userRoles, setUserRoles] = useState<UserRole[]>([]);
  const [rolesState, setRolesState] = useState<LoadState>('idle');
  const [rolesError, setRolesError] = useState('');

  // ── Mutation state ─────────────────────────────────────────────────────
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [assigning, setAssigning] = useState(false);
  const [removingRoleId, setRemovingRoleId] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState('');
  const [mutationSuccess, setMutationSuccess] = useState('');

  // ── Confirmation state ─────────────────────────────────────────────────
  const [confirmAction, setConfirmAction] = useState<{
    type: 'assign' | 'remove';
    roleId: string;
    roleLabel: string;
  } | null>(null);

  // ── Load users + roles ─────────────────────────────────────────────────
  const loadData = useCallback(async () => {
    setListState('loading');
    setListError('');
    try {
      const directory = await usersService.getDirectory();
      setUsers(directory.users);
      setCanManageAccess(directory.canManageAccess);
      setChecked(current => new Set([...current].filter(id => directory.users.some(u => u.id === id))));
      setSelectedUser(current => current ? directory.users.find(u => u.id === current.id) ?? current : current);
      setListState('data');
    } catch (err) {
      setListError(getErrorMessage(err));
      setListState('error');
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // ── Load selected user's RBAC roles ────────────────────────────────────
  const loadUserRoles = useCallback(async (userId: string) => {
    if (selectedId.current !== userId) return;
    setRolesState('loading');
    setRoleOptions(null);
    setAllRoles([]);
    setRolesError('');
    setMutationError('');
    setMutationSuccess('');
    try {
      const [roles, options] = await Promise.all([rbacService.getUserRoles(userId), rbacService.getRoleOptions(userId)]);
      if (selectedId.current !== userId) return;
      setUserRoles(roles);
      setUsers(current => current.map(user => user.id === userId ? {
        ...user,
        rbacRoles: roles.map(role => role.role_name),
        roleSummaries: roles.map(role => ({id: role.role_id, name: role.role_name, label: role.role_label})),
      } : user));
      setRoleOptions(options);
      setAllRoles(options.assignableRoles);
      setRolesState('data');
    } catch (err) {
      if (selectedId.current !== userId) return;
      setRolesError(getErrorMessage(err));
      setRolesState('error');
    }
  }, []);

  const handleSelectUser = useCallback(
    (user: UserDirectoryItem) => {
      selectedId.current = user.id;
      setSelectedUser(user);
      setSelectedRoleId('');
      setConfirmAction(null);
      setMutationError('');
      setMutationSuccess('');
      loadUserRoles(user.id);
      // On one-column layouts the panel sits below the list, so bring it into view. On wide
      // screens it is sticky beside the list. Either way move focus to it for keyboard and
      // screen-reader users.
      requestAnimationFrame(() => {
        const narrow = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 1023px)').matches;
        if (narrow) panelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        panelHeadingRef.current?.focus({ preventScroll: !narrow });
      });
    },
    [loadUserRoles],
  );

  // ── Assign role ────────────────────────────────────────────────────────
  const handleAssign = useCallback(async () => {
    if (!selectedUser || !confirmAction || confirmAction.type !== 'assign' || !roleOptions?.assignableRoles.some(r => r.id === confirmAction.roleId)) return;
    setAssigning(true);
    setMutationError('');
    setMutationSuccess('');
    try {
      await rbacService.assignUserRole(selectedUser.id, confirmAction.roleId);
      setMutationSuccess(`Role "${confirmAction.roleLabel}" assigned successfully.`);
      setSelectedRoleId('');
      setConfirmAction(null);
      await loadUserRoles(selectedUser.id);
    } catch (err) {
      setMutationError(getErrorMessage(err));
      setConfirmAction(null);
    } finally {
      setAssigning(false);
    }
  }, [selectedUser, confirmAction, loadUserRoles, roleOptions]);

  // ── Remove role ────────────────────────────────────────────────────────
  const handleRemove = useCallback(async () => {
    if (!selectedUser || !confirmAction || confirmAction.type !== 'remove' || !roleOptions?.revocableRoleIds.includes(confirmAction.roleId)) return;
    setRemovingRoleId(confirmAction.roleId);
    setMutationError('');
    setMutationSuccess('');
    try {
      await rbacService.removeUserRole(selectedUser.id, confirmAction.roleId);
      setMutationSuccess(`Role "${confirmAction.roleLabel}" removed successfully.`);
      setConfirmAction(null);
      await loadUserRoles(selectedUser.id);
    } catch (err) {
      setMutationError(getErrorMessage(err));
      setConfirmAction(null);
    } finally {
      setRemovingRoleId(null);
    }
  }, [selectedUser, confirmAction, loadUserRoles, roleOptions]);

  // ── Derived data ───────────────────────────────────────────────────────
  /** Every role shown in the list, with how many people hold it (for the filter). */
  const roleCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const u of users) for (const label of new Set(roleLabels(u))) counts.set(label, (counts.get(label) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      const labels = roleLabels(u);
      if (roleFilter && !labels.includes(roleFilter)) return false;
      if (statusFilter === 'disabled' && !isDisabled(u)) return false;
      if (statusFilter === 'scheduled' && !isScheduled(u)) return false;
      if (statusFilter === 'active' && (isDisabled(u) || isScheduled(u))) return false;
      if (!q) return true;
      return u.name.toLowerCase().includes(q)
        || (u.email ?? '').toLowerCase().includes(q)
        || labels.some(label => label.toLowerCase().includes(q))
        || (u.rbacRoles ?? []).some(name => name.toLowerCase().includes(q));
    });
  }, [users, search, roleFilter, statusFilter]);

  const disabledCount = useMemo(() => users.filter(isDisabled).length, [users]);
  const scheduledCount = useMemo(() => users.filter(isScheduled).length, [users]);
  const selectable = useCallback((u: UserDirectoryItem) => canManageAccess && !u.restricted, [canManageAccess]);
  const shownSelectable = useMemo(() => filteredUsers.filter(selectable), [filteredUsers, selectable]);
  const allShownChecked = shownSelectable.length > 0 && shownSelectable.every(u => checked.has(u.id));
  const toggleChecked = (id: string) => setChecked(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAllShown = () => setChecked(current => {
    const next = new Set(current);
    if (allShownChecked) shownSelectable.forEach(u => next.delete(u.id)); else shownSelectable.forEach(u => next.add(u.id));
    return next;
  });
  const openAccessForm = (mode: 'disable' | 'enable', ids: string[]) => {
    const targets = users.filter(u => ids.includes(u.id)).map(u => ({ id: u.id, name: u.name }));
    if (targets.length) { setAccessMessage(''); setAccessForm({ mode, targets }); }
  };

  const assignedRoleIds = useMemo(() => new Set(userRoles.map((r) => r.role_id)), [userRoles]);

  const assignableRoles = useMemo(
    () => allRoles.filter((r) => !assignedRoleIds.has(r.id)),
    [allRoles, assignedRoleIds],
  );

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Shield className="h-6 w-6 text-accent-teal" />
        <h1 className="text-2xl font-bold text-neutral-800">User Role Management</h1>
      </div>
      <p className="text-sm text-neutral-500" data-testid="users-account-note">
        This list shows LMS accounts. A student added on the Students page appears here after they first sign in; their course access is already waiting for them.
      </p>

      <RoleRequestQueue />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* ── Left panel: User list ─────────────────────────────────────── */}
        <div className="lg:col-span-2">
          <Card>
            <CardContent>
              <CardTitle className="flex items-center gap-2 text-base mb-4">
                <Users className="h-5 w-5" />
                Users
              </CardTitle>

              {/* Search and role filter */}
              <div className="mb-4 flex flex-col gap-2 sm:flex-row">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-400" />
                  <input
                    type="search"
                    aria-label="Search users"
                    placeholder="Search by name, email or role..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 border border-neutral-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-accent-teal focus:border-accent-teal"
                  />
                </div>
                <select
                  aria-label="Filter users by access"
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                  className="border border-neutral-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent-teal sm:w-56"
                >
                  <option value="">All roles ({users.length})</option>
                  {roleCounts.map(([label, count]) => (
                    <option key={label} value={label}>{label} ({count})</option>
                  ))}
                </select>
                {users.some(u => u.accountStatus) && (
                  <select
                    aria-label="Filter users by account status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as '' | 'active' | 'disabled' | 'scheduled')}
                    className="border border-neutral-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent-teal sm:w-44"
                  >
                    <option value="">Any status</option>
                    <option value="active">Active ({users.length - disabledCount - scheduledCount})</option>
                    <option value="disabled">Disabled ({disabledCount})</option>
                    {scheduledCount > 0 && <option value="scheduled">Disable booked ({scheduledCount})</option>}
                  </select>
                )}
              </div>

              {/* Bulk account access */}
              {canManageAccess && checked.size > 0 && !accessForm && (
                <div className="mb-3 flex flex-wrap items-center gap-2 rounded border border-neutral-200 bg-neutral-50 p-2" data-testid="account-bulk-bar">
                  <span className="text-sm text-neutral-700">{checked.size} selected</span>
                  <Button size="sm" variant="danger" onClick={() => openAccessForm('disable', [...checked])}>Disable</Button>
                  <Button size="sm" variant="outline" onClick={() => openAccessForm('enable', [...checked])}>Enable</Button>
                  <Button size="sm" variant="outline" onClick={() => setChecked(new Set())}>Clear</Button>
                </div>
              )}
              {accessForm && (
                <div className="mb-3 scroll-mt-4" ref={accessFormRef}>
                  <AccountAccessForm
                    mode={accessForm.mode}
                    targets={accessForm.targets}
                    onCancel={() => setAccessForm(null)}
                    onDone={(summary) => {
                      setAccessMessage(describeAccountChange(accessForm.mode, summary));
                      setAccessForm(null);
                      setChecked(new Set());
                      loadData();
                    }}
                  />
                </div>
              )}
              {accessMessage && (
                <p className="mb-3 text-sm text-green-800 bg-green-50 border border-green-200 rounded p-2" role="status" data-testid="account-access-result">
                  {accessMessage}
                </p>
              )}
              {listState === 'data' && (search.trim() || roleFilter) && (
                <p className="mb-2 text-xs text-neutral-500" role="status" data-testid="users-match-count">
                  {filteredUsers.length} of {users.length} users shown.
                </p>
              )}

              {/* Loading */}
              {listState === 'loading' && (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-accent-teal" />
                  <span className="ml-2 text-sm text-neutral-500">Loading users...</span>
                </div>
              )}

              {/* Error */}
              {listState === 'error' && (
                <div className="flex items-center gap-2 py-4 text-red-600" role="alert">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span className="text-sm flex-1">{listError}</span>
                  <Button variant="outline" size="sm" onClick={loadData} aria-label="Retry loading users">
                    Retry
                  </Button>
                </div>
              )}

              {/* Data */}
              {listState === 'data' && (
                <>
                  {filteredUsers.length === 0 ? (
                    <p className="text-sm text-neutral-500 py-4 text-center">
                      {search || roleFilter ? 'No users match your search.' : 'No users found.'}
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="block w-full text-sm sm:table">
                        <thead className="sr-only sm:not-sr-only">
                          <tr className="border-b text-left text-neutral-500">
                            {canManageAccess && (
                              <th className="pb-2 pr-2 font-medium w-8">
                                <input
                                  type="checkbox"
                                  aria-label="Select all shown users"
                                  checked={allShownChecked}
                                  onChange={toggleAllShown}
                                  disabled={shownSelectable.length === 0}
                                />
                              </th>
                            )}
                            <th className="pb-2 font-medium">Name</th>
                            <th className="pb-2 font-medium">Email</th>
                            <th className="pb-2 font-medium">RBAC roles</th>
                            <th className="pb-2 font-medium">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="block space-y-3 sm:table-row-group sm:space-y-0">
                          {filteredUsers.map((u) => (
                            <tr
                              key={u.id}
                              className={[
                                'grid grid-cols-1 gap-2 rounded-lg border p-3 sm:table-row sm:rounded-none sm:border-0 sm:border-b sm:p-0 sm:last:border-0',
                                selectedUser?.id === u.id ? 'bg-accent-teal/5' : '',
                              ].join(' ')}
                            >
                              {canManageAccess && (
                                <td className="block sm:table-cell sm:py-2 sm:pr-2">
                                  {selectable(u) && (
                                    <input
                                      type="checkbox"
                                      aria-label={`Select ${u.name}`}
                                      checked={checked.has(u.id)}
                                      onChange={() => toggleChecked(u.id)}
                                    />
                                  )}
                                </td>
                              )}
                              <td className="block font-medium [overflow-wrap:anywhere] sm:table-cell sm:py-2 sm:pr-3">
                                {u.name}
                                {isDisabled(u) && (
                                  <span
                                    className="ml-2 inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700"
                                    title={u.disabledReason ?? undefined}
                                    data-testid={`disabled-badge-${u.id}`}
                                  >
                                    <Ban className="h-3 w-3" aria-hidden="true" />
                                    Disabled{u.disabledUntil ? ` until ${dateLabel(u.disabledUntil)}` : ''}
                                  </span>
                                )}
                                {isScheduled(u) && u.disabledFrom && (
                                  <span
                                    className="ml-2 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800"
                                    title={u.disabledReason ?? undefined}
                                    data-testid={`scheduled-badge-${u.id}`}
                                  >
                                    <Ban className="h-3 w-3" aria-hidden="true" />
                                    Disabled from {dateLabel(u.disabledFrom)}{u.disabledUntil ? ` to ${dateLabel(u.disabledUntil)}` : ''}
                                  </span>
                                )}
                              </td>
                              <td className="block text-neutral-500 [overflow-wrap:anywhere] sm:table-cell sm:py-2 sm:pr-3">{u.email}</td>
                              <td className="block sm:table-cell sm:py-2 sm:pr-3">
                                <RoleBadges subject={u} />
                              </td>
                              <td className="block sm:table-cell sm:py-2">
                                {u.restricted ? (
                                  <span className="text-xs text-neutral-500" title="This account is above your level.">
                                    Above your level
                                  </span>
                                ) : (
                                  <Button
                                    variant={selectedUser?.id === u.id ? 'primary' : 'outline'}
                                    size="sm"
                                    className="w-full sm:w-auto"
                                    onClick={() => handleSelectUser(u)}
                                    aria-label={`Manage roles for ${u.name}`}
                                  >
                                    Manage Roles
                                  </Button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* ── Right panel: Role management ──────────────────────────────── */}
        <div ref={panelRef} className="lg:col-span-1 lg:sticky lg:top-4 lg:self-start lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto scroll-mt-4" aria-label="Role management">
          <Card>
            <CardContent>
              {!selectedUser ? (
                <div className="text-center py-8 text-neutral-400">
                  <Shield className="h-10 w-10 mx-auto mb-2" />
                  <p className="text-sm">Select a user to manage their RBAC roles.</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* User header */}
                  <div className="flex items-start justify-between">
                    <div>
                      <h3 ref={panelHeadingRef} tabIndex={-1} className="font-semibold text-neutral-800 outline-none">{selectedUser.name}</h3>
                      <p className="text-sm text-neutral-500">{selectedUser.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        selectedId.current = null;
                        setSelectedUser(null);
                        setUserRoles([]);
                        setRolesState('idle');
                        setConfirmAction(null);
                        setMutationError('');
                        setMutationSuccess('');
                      }}
                      className="p-1 rounded hover:bg-neutral-100"
                      aria-label="Close role panel"
                    >
                      <X className="h-4 w-4 text-neutral-400" />
                    </button>
                  </div>

                  {/* Current roles */}
                  <div>
                    <h4 className="text-sm font-medium text-neutral-700 mb-2">Current RBAC Roles</h4>

                    {rolesState === 'loading' && (
                      <div className="flex items-center py-2">
                        <Loader2 className="h-4 w-4 animate-spin text-accent-teal" />
                        <span className="ml-2 text-sm text-neutral-500">Loading roles...</span>
                      </div>
                    )}

                    {rolesState === 'error' && (
                      <div className="text-sm text-red-600 flex items-center gap-1" role="alert">
                        <AlertCircle className="h-3 w-3" />
                        {rolesError}
                      </div>
                    )}

                    {rolesState === 'data' && userRoles.length === 0 && (
                      <p className="text-sm text-neutral-400 italic">No RBAC roles assigned.</p>
                    )}

                    {rolesState === 'data' && userRoles.length > 0 && (
                      <ul className="space-y-1">
                        {userRoles.map((r) => (
                          <li
                            key={r.role_id}
                            className="flex items-center justify-between text-sm bg-neutral-50 rounded px-3 py-1.5"
                          >
                            <span className="font-medium">{r.role_label}</span>
                            {roleOptions?.revocableRoleIds.includes(r.role_id) && <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setConfirmAction({ type: 'remove', roleId: r.role_id, roleLabel: r.role_label })
                              }
                              disabled={removingRoleId === r.role_id}
                              aria-label={`Remove ${r.role_label} role`}
                            >
                              {removingRoleId === r.role_id ? 'Removing...' : 'Remove'}
                            </Button>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Privilege boundary note */}
                  {rolesState === 'data' && (
                    <div className="flex gap-2 p-3 bg-blue-50 border border-blue-200 rounded text-xs text-blue-700">
                      <Info className="h-4 w-4 shrink-0 mt-0.5" />
                      <p>
                        {roleOptions?.reason ?? 'Only role changes available to you are shown. Access is checked again when you save.'}
                      </p>
                    </div>
                  )}

                  {/* Account access */}
                  {canManageAccess && !selectedUser.restricted && selectedUser.accountStatus && (
                    <div className="border-t pt-3" data-testid="account-access-section">
                      <h4 className="text-sm font-medium text-neutral-700 mb-1">Account access</h4>
                      {isDisabled(selectedUser) ? (
                        <>
                          <p className="text-sm text-red-700">
                            Disabled{selectedUser.disabledAt ? ` on ${dateLabel(selectedUser.disabledAt)}` : ''}
                            {selectedUser.disabledUntil ? `, back on ${dateLabel(selectedUser.disabledUntil)}` : ''}.
                          </p>
                          {selectedUser.disabledReason && <p className="text-xs text-neutral-600 [overflow-wrap:anywhere]">Reason: {selectedUser.disabledReason}</p>}
                          <Button size="sm" variant="outline" className="mt-2" onClick={() => openAccessForm('enable', [selectedUser.id])}>
                            Enable account
                          </Button>
                        </>
                      ) : isScheduled(selectedUser) && selectedUser.disabledFrom ? (
                        <>
                          <p className="text-sm text-amber-800">
                            Active until {dateLabel(selectedUser.disabledFrom)}, then disabled
                            {selectedUser.disabledUntil ? ` until ${dateLabel(selectedUser.disabledUntil)}` : ''}.
                          </p>
                          {selectedUser.disabledReason && <p className="text-xs text-neutral-600 [overflow-wrap:anywhere]">Reason: {selectedUser.disabledReason}</p>}
                          <Button size="sm" variant="outline" className="mt-2" onClick={() => openAccessForm('enable', [selectedUser.id])}>
                            Cancel booked disable
                          </Button>
                        </>
                      ) : (
                        <>
                          <p className="text-xs text-neutral-600">Active. Disable it while they are away; roles are kept.</p>
                          <Button size="sm" variant="danger" className="mt-2" onClick={() => openAccessForm('disable', [selectedUser.id])}>
                            Disable account
                          </Button>
                        </>
                      )}
                    </div>
                  )}

                  {/* Assign role */}
                  {rolesState === 'data' && roleOptions?.canModify && (
                    <div>
                      <label
                        htmlFor="assign-role-select"
                        className="block text-sm font-medium text-neutral-700 mb-1"
                      >
                        Assign Role
                      </label>
                      <div className="flex gap-2">
                        <select
                          id="assign-role-select"
                          aria-label="Select role to assign"
                          value={selectedRoleId}
                          onChange={(e) => setSelectedRoleId(e.target.value)}
                          className="flex-1 border border-neutral-300 rounded-md px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent-teal"
                        >
                          <option value="">Select a role...</option>
                          {assignableRoles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                        <Button
                          size="sm"
                          disabled={!selectedRoleId || assigning}
                          onClick={() => {
                            const role = allRoles.find((r) => r.id === selectedRoleId);
                            if (role) {
                              setConfirmAction({ type: 'assign', roleId: role.id, roleLabel: role.label });
                            }
                          }}
                          aria-label="Assign selected role"
                        >
                          Assign
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Confirmation dialog */}
                  {confirmAction && (
                    <div
                      className="border border-amber-300 bg-amber-50 rounded p-3 space-y-2"
                      role="alertdialog"
                      aria-label="Confirm action"
                    >
                      <p className="text-sm text-amber-800">
                        {confirmAction.type === 'assign'
                          ? `Assign role "${confirmAction.roleLabel}" to ${selectedUser.name}?`
                          : `Remove role "${confirmAction.roleLabel}" from ${selectedUser.name}?`}
                      </p>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant={confirmAction.type === 'remove' ? 'danger' : 'primary'}
                          onClick={confirmAction.type === 'assign' ? handleAssign : handleRemove}
                          disabled={assigning || removingRoleId !== null}
                          aria-label="Confirm"
                        >
                          Confirm
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setConfirmAction(null)}
                          aria-label="Cancel action"
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Success message */}
                  {mutationSuccess && (
                    <div className="text-sm text-green-700 bg-green-50 border border-green-200 rounded p-2" role="status">
                      {mutationSuccess}
                    </div>
                  )}

                  {/* Error message */}
                  {mutationError && (
                    <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2" role="alert">
                      {mutationError}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
