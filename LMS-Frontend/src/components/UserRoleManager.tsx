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
 */

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardTitle } from './Card';
import { Button } from './Button';
import { Users, Shield, Search, AlertCircle, Loader2, Info, X } from 'lucide-react';
import { usersService, type UserDirectoryItem } from '../services/usersService';
import { rbacService, type RbacRole, type UserRole, type RoleManagementOptions } from '../services/rbacService';
import { RoleBadges } from './RoleBadges';
import { roleLabels } from '../utils/rolePresentation';
import { RoleRequestQueue } from './RoleRequestQueue';
import { getErrorMessage } from '../utils/apiError';
import { AuthContext } from '../context/authSession';
import { AccountPausePanel, PauseForm } from './AccountPause';
import { accountAccessService, pauseLabel, type PauseRequest } from '../services/accountAccessService';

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
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');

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

  // ── Account access pause (holidays, team breaks) ───────────────────────
  const auth = useContext(AuthContext);
  const canPause = !!auth?.user?.permissions?.includes('user.suspend');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState<{ ok: boolean; text: string } | null>(null);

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
      const usersData = await usersService.getUsers();
      setUsers(usersData);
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

  // ── Pause several accounts (team break) ────────────────────────────────
  const togglePicked = useCallback((id: string) => {
    setPicked(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const handleBulkPause = useCallback(async (body: PauseRequest) => {
    const ids = [...picked];
    setBulkBusy(true);
    setBulkMessage(null);
    try {
      const { paused } = await accountAccessService.pauseMany(ids, body);
      setBulkMessage({ ok: true, text: `${paused} account${paused === 1 ? '' : 's'} paused.` });
      setBulkOpen(false);
      setPicked(new Set());
      await loadData();
    } catch (err) {
      setBulkMessage({ ok: false, text: getErrorMessage(err) });
    } finally {
      setBulkBusy(false);
    }
  }, [picked, loadData]);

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
      if (!q) return true;
      return u.name.toLowerCase().includes(q)
        || (u.email ?? '').toLowerCase().includes(q)
        || labels.some(label => label.toLowerCase().includes(q))
        || (u.rbacRoles ?? []).some(name => name.toLowerCase().includes(q));
    });
  }, [users, search, roleFilter]);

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
              </div>
              {canPause && listState === 'data' && (picked.size > 0 || bulkMessage) && (
                <div className="mb-3 space-y-2">
                  {picked.size > 0 && !bulkOpen && (
                    <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-700">
                      <span>{picked.size} selected</span>
                      <Button size="sm" variant="outline" onClick={() => { setBulkOpen(true); setBulkMessage(null); }}>
                        Pause access for {picked.size} selected
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setPicked(new Set())}>Clear</Button>
                    </div>
                  )}
                  {bulkOpen && (
                    <PauseForm subject={`${picked.size} account${picked.size === 1 ? '' : 's'}`} busy={bulkBusy}
                      onCancel={() => setBulkOpen(false)} onSubmit={handleBulkPause} />
                  )}
                  {bulkMessage && (
                    <p role={bulkMessage.ok ? 'status' : 'alert'}
                      className={`rounded border p-2 text-sm ${bulkMessage.ok ? 'border-green-200 bg-green-50 text-green-700' : 'border-red-200 bg-red-50 text-red-700'}`}>
                      {bulkMessage.text}
                    </p>
                  )}
                </div>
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
                            {canPause && <th className="pb-2 pr-2 font-medium"><span className="sr-only">Select</span></th>}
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
                              {canPause && (
                                <td className="block sm:table-cell sm:py-2 sm:pr-2">
                                  {!u.restricted && (
                                    <input type="checkbox" checked={picked.has(u.id)} onChange={() => togglePicked(u.id)}
                                      aria-label={`Select ${u.name}`} className="h-4 w-4" />
                                  )}
                                </td>
                              )}
                              <td className="block font-medium [overflow-wrap:anywhere] sm:table-cell sm:py-2 sm:pr-3">
                                {u.name}
                                {pauseLabel(u.accessPause) && (
                                  <span className="ml-2 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-xs font-normal text-amber-800"
                                    data-testid="user-pause-badge">
                                    {pauseLabel(u.accessPause)}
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

                  {canPause && (
                    <AccountPausePanel key={selectedUser.id} userId={selectedUser.id} userName={selectedUser.name}
                      onChanged={(pause) => setUsers(current => current.map(u => u.id === selectedUser.id
                        ? { ...u, accessPause: pause.status === 'active' ? undefined : { status: pause.status, from: pause.from, until: pause.until } }
                        : u))} />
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
