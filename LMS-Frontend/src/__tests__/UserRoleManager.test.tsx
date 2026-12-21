/**
 * UserRoleManager.test.tsx — Admin User Role Management acceptance tests.
 *
 * URM-01 through URM-10: Written first (TDD red phase).
 * All tests should fail because UserRoleManager.tsx does not yet exist.
 */

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { UserRoleManager } from '../components/UserRoleManager';
import { usersService } from '../services/usersService';
import { rbacService } from '../services/rbacService';

// ── Mock services ──────────────────────────────────────────────────────────
const access = vi.hoisted(() => ({ canManage: false }));
vi.mock('../services/usersService', () => {
  const getUsers = vi.fn();
  return {
    usersService: {
      getUsers,
      // The Users page reads the directory plus whether Disable / Enable is allowed.
      getDirectory: vi.fn(async () => ({ users: await getUsers(), canManageAccess: access.canManage })),
      disableUsers: vi.fn(),
      enableUsers: vi.fn(),
    },
  };
});

vi.mock('../services/rbacService', () => ({
  rbacService: {
    getRoles: vi.fn(),
    getUserRoles: vi.fn(),
    getRoleOptions: vi.fn(),
    assignUserRole: vi.fn(),
    removeUserRole: vi.fn(),
  },
}));

// ── Fixtures ───────────────────────────────────────────────────────────────
const USERS = [
  { id: 'u1', name: 'Alice Admin', email: 'alice@example.com', role: 'admin' as const, courseCodes: [] },
  { id: 'u2', name: 'Bob Student', email: 'bob@example.com', role: 'student' as const, courseCodes: [] },
  { id: 'u3', name: 'Carol Lecturer', email: 'carol@example.com', role: 'lecturer' as const, courseCodes: [] },
];

const ROLES = [
  { id: 'r1', name: 'admin', label: 'Administrator', description: null, is_system: 1, created_at: '2026-01-01' },
  { id: 'r2', name: 'student', label: 'Student', description: null, is_system: 1, created_at: '2026-01-01' },
  { id: 'r3', name: 'lecturer', label: 'Lecturer', description: null, is_system: 1, created_at: '2026-01-01' },
  { id: 'r4', name: 'content-reviewer', label: 'Content Reviewer', description: 'Reviews content', is_system: 0, created_at: '2026-06-01' },
];

const BOB_ROLES = [
  { role_id: 'r2', role_name: 'student', role_label: 'Student', granted_at: '2026-02-01' },
];

function renderComponent() {
  return render(
    <MemoryRouter>
      <UserRoleManager />
    </MemoryRouter>,
  );
}

// ── Setup ──────────────────────────────────────────────────────────────────
beforeEach(() => {
  vi.clearAllMocks();
  access.canManage = false;
  (usersService.getUsers as Mock).mockResolvedValue(USERS);
  (rbacService.getRoles as Mock).mockResolvedValue(ROLES);
  (rbacService.getUserRoles as Mock).mockResolvedValue(BOB_ROLES);
  (rbacService.getRoleOptions as Mock).mockResolvedValue({canModify:true,reason:null,assignableRoles:ROLES.filter(r => r.id !== 'r2'),revocableRoleIds:['r2']});
  (rbacService.assignUserRole as Mock).mockResolvedValue(undefined);
  (rbacService.removeUserRole as Mock).mockResolvedValue(undefined);
});

// ── Tests ──────────────────────────────────────────────────────────────────

describe('UserRoleManager', () => {
  it('shows multiple custom RBAC badges without a legacy field or legacy column', async () => {
    (usersService.getUsers as Mock).mockResolvedValueOnce([{
      id:'multi',name:'Multi User',email:'multi@test.invalid',courseCodes:[],
      roleSummaries:[{id:'a',name:'student',label:'Learner'},{id:'b',name:'support-desk',label:'Support desk'}],
    }]);
    renderComponent();
    expect(await screen.findByText('Learner')).toBeInTheDocument();
    expect(screen.getByText('Support desk')).toBeInTheDocument();
    expect(screen.getByRole('columnheader',{name:'RBAC roles'})).toBeInTheDocument();
    expect(screen.queryByText(/legacy role/i)).not.toBeInTheDocument();
  });
  it('shows no mutation actions for a peer target and does not request the global role catalogue', async () => {
    (rbacService.getRoleOptions as Mock).mockResolvedValueOnce({canModify:false,reason:'Peer roles cannot be changed.',assignableRoles:[],revocableRoleIds:[]});
    renderComponent();
    await waitFor(()=>expect(screen.getByText('Bob Student')).toBeInTheDocument());
    const row=screen.getByText('Bob Student').closest('tr')!;
    await userEvent.click(within(row).getByRole('button',{name:/manage roles/i}));
    await waitFor(()=>expect(screen.getByText('Peer roles cannot be changed.')).toBeInTheDocument());
    expect(screen.queryByRole('combobox',{name:/role/i})).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:/remove.*student/i})).not.toBeInTheDocument();
    expect(rbacService.getRoles).not.toHaveBeenCalled();
  });
  it('does not expose role actions if the server cannot provide allowed options', async () => {
    (rbacService.getRoleOptions as Mock).mockRejectedValueOnce(new Error('Role options unavailable'));
    renderComponent();
    await waitFor(()=>expect(screen.getByText('Bob Student')).toBeInTheDocument());
    const row=screen.getByText('Bob Student').closest('tr')!;
    await userEvent.click(within(row).getByRole('button',{name:/manage roles/i}));
    await waitFor(()=>expect(screen.getByText('Role options unavailable')).toBeInTheDocument());
    expect(screen.queryByRole('combobox',{name:/role/i})).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:/remove.*student/i})).not.toBeInTheDocument();
  });
  // URM-01: Component renders and loads users
  it('URM-01: renders loading state then displays user list', async () => {
    renderComponent();
    // Should show loading indicator initially
    expect(screen.getByText(/loading/i)).toBeTruthy();
    // After data loads, should show user names
    await waitFor(() => {
      expect(screen.getByText('Alice Admin')).toBeTruthy();
    });
    expect(screen.getByText('Bob Student')).toBeTruthy();
    expect(screen.getByText('Carol Lecturer')).toBeTruthy();
  });

  it('prefills the search from ?search= (the CRM "Find in LMS" link)', async () => {
    window.history.pushState({}, '', '/admin/users?search=bob');
    try {
      renderComponent();
      await waitFor(() => expect(screen.getByText('Bob Student')).toBeTruthy());
      expect(screen.getByLabelText('Search users')).toHaveValue('bob');
      expect(screen.queryByText('Alice Admin')).toBeNull();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  // URM-02: Client-side search filters users by name or email
  it('URM-02: search filters user list by name or email', async () => {
    const user = userEvent.setup();
    renderComponent();
    await waitFor(() => {
      expect(screen.getByText('Alice Admin')).toBeTruthy();
    });

    const searchInput = screen.getByRole('searchbox', { name: /search/i }) ||
                         screen.getByPlaceholderText(/search/i);
    await user.type(searchInput, 'bob');

    // Bob should be visible, Alice and Carol should not
    expect(screen.getByText('Bob Student')).toBeTruthy();
    expect(screen.queryByText('Alice Admin')).toBeNull();
    expect(screen.queryByText('Carol Lecturer')).toBeNull();

    // Clear and search by email
    await user.clear(searchInput);
    await user.type(searchInput, 'carol@');
    expect(screen.getByText('Carol Lecturer')).toBeTruthy();
    expect(screen.queryByText('Bob Student')).toBeNull();
  });

  // URM-03: User list shows correct columns (Name, Email, RBAC roles, Actions)
  it('URM-03: user list table has Name, Email, RBAC roles, Actions columns', async () => {
    renderComponent();
    await waitFor(() => {
      expect(screen.getByText('Alice Admin')).toBeTruthy();
    });

    expect(screen.getByText('Name')).toBeTruthy();
    expect(screen.getByText('Email')).toBeTruthy();
    expect(screen.getByText('RBAC roles')).toBeTruthy();
    expect(screen.getByText('Actions')).toBeTruthy();
  });

  // URM-04: Clicking "Manage Roles" loads and shows the user's RBAC roles
  it('URM-04b: keeps the role panel in view and moves focus to it when a user is chosen', async () => {
    const user = userEvent.setup();
    const scroll = vi.fn();
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    Element.prototype.scrollIntoView = scroll;
    try {
      renderComponent();
      await waitFor(() => expect(screen.getByText('Bob Student')).toBeTruthy());
      const panel = screen.getByLabelText('Role management');
      expect(panel.className.split(' ')).toEqual(expect.arrayContaining(['lg:sticky', 'lg:top-4', 'lg:self-start']));
      const bobRow = screen.getByText('Bob Student').closest('tr')!;
      await user.click(within(bobRow).getByRole('button', { name: /manage roles/i }));
      await waitFor(() => expect(scroll).toHaveBeenCalled());
      await waitFor(() => expect(document.activeElement?.tagName).toBe('H3'));
      expect(document.activeElement?.textContent).toBe('Bob Student');
    } finally { window.matchMedia = original; }
  });

  it('URM-04: selecting a user loads and displays their RBAC roles', async () => {
    const user = userEvent.setup();
    renderComponent();
    await waitFor(() => {
      expect(screen.getByText('Bob Student')).toBeTruthy();
    });

    // Click "Manage Roles" for Bob
    const bobRow = screen.getByText('Bob Student').closest('tr')!;
    const manageBtn = within(bobRow).getByRole('button', { name: /manage roles/i });
    await user.click(manageBtn);

    expect(rbacService.getUserRoles).toHaveBeenCalledWith('u2');
    await waitFor(() => {
      expect(screen.getAllByText('Student').length).toBeGreaterThan(0);
    });
    // Should show selected user's info in the right panel
    const emailMatches = screen.getAllByText('bob@example.com');
    expect(emailMatches.length).toBeGreaterThanOrEqual(1);
  });

  // URM-05: Role assignment dropdown excludes already-assigned roles
  it('URM-05: role dropdown excludes already-assigned roles', async () => {
    const user = userEvent.setup();
    renderComponent();
    await waitFor(() => {
      expect(screen.getByText('Bob Student')).toBeTruthy();
    });

    const bobRow = screen.getByText('Bob Student').closest('tr')!;
    await user.click(within(bobRow).getByRole('button', { name: /manage roles/i }));
    await waitFor(() => {
      expect(rbacService.getUserRoles).toHaveBeenCalledWith('u2');
    });

    // The role dropdown should not include "Student" since Bob already has it
    const roleSelect = screen.getByRole('combobox', { name: /role/i }) ||
                        screen.getByLabelText(/assign.*role/i);
    const options = within(roleSelect as HTMLElement).queryAllByRole('option');
    const optionLabels = options.map((o) => o.textContent);
    expect(optionLabels).not.toContain('Student');
    // But should include other roles
    expect(optionLabels).toContain('Administrator');
    expect(optionLabels).toContain('Lecturer');
    expect(optionLabels).toContain('Content Reviewer');
  });

  // URM-06: Assigning a role requires confirmation and refreshes role list
  it('URM-06: assign role with confirmation, then refresh roles', async () => {
    const user = userEvent.setup();
    renderComponent();
    await waitFor(() => {
      expect(screen.getByText('Bob Student')).toBeTruthy();
    });

    const bobRow = screen.getByText('Bob Student').closest('tr')!;
    await user.click(within(bobRow).getByRole('button', { name: /manage roles/i }));
    await waitFor(() => {
      expect(rbacService.getUserRoles).toHaveBeenCalledWith('u2');
    });

    // Select a role to assign
    const roleSelect = screen.getByRole('combobox', { name: /role/i }) ||
                        screen.getByLabelText(/assign.*role/i);
    await user.selectOptions(roleSelect as HTMLElement, 'r3'); // Lecturer

    // Click assign
    const assignBtn = screen.getByRole('button', { name: /assign/i });
    await user.click(assignBtn);

    // Should show confirmation
    const confirmBtn = screen.getByRole('button', { name: /confirm/i });
    await user.click(confirmBtn);

    expect(rbacService.assignUserRole).toHaveBeenCalledWith('u2', 'r3');
    // After successful assignment, should refresh user roles
    await waitFor(() => {
      expect(rbacService.getUserRoles).toHaveBeenCalledTimes(2);
    });
  });

  // URM-07: Removing a role requires confirmation and refreshes role list
  it('URM-07: remove role with confirmation, then refresh roles', async () => {
    const user = userEvent.setup();
    renderComponent();
    await waitFor(() => {
      expect(screen.getByText('Bob Student')).toBeTruthy();
    });

    const bobRow = screen.getByText('Bob Student').closest('tr')!;
    await user.click(within(bobRow).getByRole('button', { name: /manage roles/i }));
    await waitFor(() => {
      expect(rbacService.getUserRoles).toHaveBeenCalledWith('u2');
    });

    // Find the remove button for the Student role
    const removeBtn = screen.getByRole('button', { name: /remove/i });
    await user.click(removeBtn);

    // Should show confirmation
    const confirmBtn = screen.getByRole('button', { name: /confirm/i });
    await user.click(confirmBtn);

    expect(rbacService.removeUserRole).toHaveBeenCalledWith('u2', 'r2');
    // After successful removal, should refresh user roles
    await waitFor(() => {
      expect(rbacService.getUserRoles).toHaveBeenCalledTimes(2);
    });
  });

  // URM-08: Network error on user load shows error state with retry
  it('URM-08: shows error state and retry when user load fails', async () => {
    (usersService.getUsers as Mock).mockRejectedValueOnce(new Error('Network failure'));

    renderComponent();
    await waitFor(() => {
      expect(screen.getByText(/network failure/i)).toBeTruthy();
    });

    // Should have a retry button
    const retryBtn = screen.getByRole('button', { name: /retry/i });

    // On retry, succeed
    (usersService.getUsers as Mock).mockResolvedValueOnce(USERS);
    const user = userEvent.setup();
    await user.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByText('Alice Admin')).toBeTruthy();
    });
  });

  // URM-09: 403 privilege boundary error is displayed verbatim
  it('URM-09: displays 403 backend rejection message verbatim', async () => {
    const user = userEvent.setup();
    const escalationError = new Error(
      'Privilege escalation denied: cannot assign role above your privilege level.',
    );
    (escalationError as unknown as { status: number }).status = 403;
    (rbacService.assignUserRole as Mock).mockRejectedValueOnce(escalationError);

    renderComponent();
    await waitFor(() => {
      expect(screen.getByText('Bob Student')).toBeTruthy();
    });

    const bobRow = screen.getByText('Bob Student').closest('tr')!;
    await user.click(within(bobRow).getByRole('button', { name: /manage roles/i }));
    await waitFor(() => {
      expect(rbacService.getUserRoles).toHaveBeenCalledWith('u2');
    });

    // Select and assign
    const roleSelect = screen.getByRole('combobox', { name: /role/i }) ||
                        screen.getByLabelText(/assign.*role/i);
    await user.selectOptions(roleSelect as HTMLElement, 'r1'); // Admin — privilege escalation

    const assignBtn = screen.getByRole('button', { name: /assign/i });
    await user.click(assignBtn);
    const confirmBtn = screen.getByRole('button', { name: /confirm/i });
    await user.click(confirmBtn);

    // Should display the backend 403 message verbatim
    await waitFor(() => {
      expect(
        screen.getByText('Privilege escalation denied: cannot assign role above your privilege level.'),
      ).toBeTruthy();
    });
  });

  // URM-10: Privilege boundary informational note is displayed
  it('URM-10: displays privilege boundary informational note near role selector', async () => {
    const user = userEvent.setup();
    renderComponent();
    await waitFor(() => {
      expect(screen.getByText('Bob Student')).toBeTruthy();
    });

    const bobRow = screen.getByText('Bob Student').closest('tr')!;
    await user.click(within(bobRow).getByRole('button', { name: /manage roles/i }));
    await waitFor(() => {
      expect(rbacService.getUserRoles).toHaveBeenCalledWith('u2');
    });

    // Should show the privilege boundary note
    expect(
      screen.getByText(/only role changes available to you are shown/i),
    ).toBeTruthy();
  });

  // ── Regression tests: contract alignment ────────────────────────────────

  // REG-01: Mock fixtures use the actual backend response shape (role_id, role_name, role_label)
  it('REG-01: mock fixtures use the documented backend contract shape', () => {
    // The BOB_ROLES fixture must have the same fields returned by
    // GET /admin/users/:id/roles after the SQL alias fix.
    for (const role of BOB_ROLES) {
      expect(role).toHaveProperty('role_id');
      expect(role).toHaveProperty('role_name');
      expect(role).toHaveProperty('role_label');
      expect(role).toHaveProperty('granted_at');
      // Must NOT have the old un-aliased field names
      expect(role).not.toHaveProperty('id');
      expect(role).not.toHaveProperty('name');
      expect(role).not.toHaveProperty('label');
    }
  });

  // REG-02: Role labels render using role_label, not a raw label or name
  it('REG-02: current roles render using role_label from the contract', async () => {
    // Use a fixture with a distinctive label different from the name
    const distinctRoles = [
      { role_id: 'r2', role_name: 'student', role_label: 'Student', granted_at: '2026-02-01' },
      { role_id: 'r4', role_name: 'content-reviewer', role_label: 'Content Reviewer', granted_at: '2026-06-01' },
    ];
    (rbacService.getUserRoles as Mock).mockResolvedValue(distinctRoles);

    const user = userEvent.setup();
    renderComponent();
    await waitFor(() => expect(screen.getByText('Bob Student')).toBeTruthy());

    const bobRow = screen.getByText('Bob Student').closest('tr')!;
    await user.click(within(bobRow).getByRole('button', { name: /manage roles/i }));

    await waitFor(() => {
      expect(within(screen.getByText('Current RBAC Roles').parentElement!).getByText('Content Reviewer')).toBeInTheDocument();
    });
    // The raw role name "content-reviewer" should NOT appear as a visible label
    expect(screen.queryByText('content-reviewer')).toBeNull();
  });

  // REG-03: Remove sends role_id (not id or undefined) to the backend
  it('REG-03: remove sends role_id from contract, not undefined', async () => {
    const user = userEvent.setup();
    renderComponent();
    await waitFor(() => expect(screen.getByText('Bob Student')).toBeTruthy());

    const bobRow = screen.getByText('Bob Student').closest('tr')!;
    await user.click(within(bobRow).getByRole('button', { name: /manage roles/i }));
    await waitFor(() => expect(rbacService.getUserRoles).toHaveBeenCalledWith('u2'));

    const removeBtn = screen.getByRole('button', { name: /remove.*student/i });
    await user.click(removeBtn);
    const confirmBtn = screen.getByRole('button', { name: /confirm/i });
    await user.click(confirmBtn);

    // The second argument must be the role_id string, never undefined
    expect(rbacService.removeUserRole).toHaveBeenCalledWith('u2', 'r2');
    const callArgs = (rbacService.removeUserRole as Mock).mock.calls[0];
    expect(callArgs[1]).toBe('r2');
    expect(callArgs[1]).not.toBeUndefined();
  });

  it('refreshes the selected user directory badges from current assignments', async () => {
    renderComponent();
    const row=(await screen.findByText('Bob Student')).closest('tr')!;
    await userEvent.click(within(row).getByRole('button',{name:/manage roles/i}));
    await waitFor(()=>expect(within(row).getByText('Student')).toBeInTheDocument());
    expect(screen.queryByText(/legacy role/i)).not.toBeInTheDocument();
  });
  it('refreshes the directory to zero assignments after a successful revocation', async () => {
    (rbacService.getUserRoles as Mock).mockResolvedValueOnce(BOB_ROLES).mockResolvedValueOnce([]);
    renderComponent();
    const row=(await screen.findByText('Bob Student')).closest('tr')!;
    await userEvent.click(within(row).getByRole('button',{name:/manage roles/i}));
    await userEvent.click(await screen.findByRole('button',{name:'Remove Student role'}));
    await userEvent.click(screen.getByRole('button',{name:'Confirm'}));
    await waitFor(()=>expect(within(row).getByText('No roles assigned')).toBeInTheDocument());
    expect(within(row).queryByText('Student')).not.toBeInTheDocument();
    expect(rbacService.removeUserRole).toHaveBeenCalledWith('u2','r2');
  });

  it('URM-20: search matches role labels, and the role filter shows counts', async () => {
    const user = userEvent.setup();
    (usersService.getUsers as Mock).mockResolvedValueOnce([
      { id: 'a', name: 'Ann', email: 'ann@x.invalid', courseCodes: [], roleSummaries: [{ id: 'r1', name: 'admin', label: 'Administrator' }, { id: 'r2', name: 'student', label: 'Student' }] },
      { id: 'b', name: 'Ben', email: 'ben@x.invalid', courseCodes: [], roleSummaries: [{ id: 'r2', name: 'student', label: 'Student' }] },
      { id: 'c', name: 'Cy', email: 'cy@x.invalid', courseCodes: [], roleSummaries: [{ id: 'r5', name: 'super-student', label: 'Super Student' }] },
    ]);
    renderComponent();
    await waitFor(() => expect(screen.getByText('Ann')).toBeTruthy());
    await user.type(screen.getByLabelText('Search users'), 'administr');
    expect(screen.getByText('Ann')).toBeTruthy();
    expect(screen.queryByText('Ben')).toBeNull();
    expect(screen.getByTestId('users-match-count').textContent).toBe('1 of 3 users shown.');
    await user.clear(screen.getByLabelText('Search users'));
    const filter = screen.getByLabelText('Filter users by access') as HTMLSelectElement;
    expect([...filter.options].map(o => o.textContent)).toEqual(['All roles (3)', 'Administrator (1)', 'Student (2)', 'Super Student (1)']);
    await user.selectOptions(filter, 'Student');
    expect(screen.getByText('Ann')).toBeTruthy();
    expect(screen.getByText('Ben')).toBeTruthy();
    expect(screen.queryByText('Cy')).toBeNull();
  });

  it('URM-21: an account above your level shows Higher access and cannot be opened', async () => {
    (usersService.getUsers as Mock).mockResolvedValueOnce([
      { id: 's', name: 'Sam Super', email: 's***@x.invalid', courseCodes: [], restricted: true, roleSummaries: [{ id: 'restricted', name: 'restricted', label: 'Higher access' }] },
      { id: 'b', name: 'Ben', email: 'ben@x.invalid', courseCodes: [], restricted: false, roleSummaries: [{ id: 'r2', name: 'student', label: 'Student' }] },
    ]);
    renderComponent();
    await waitFor(() => expect(screen.getByText('Sam Super')).toBeTruthy());
    const row = screen.getByText('Sam Super').closest('tr')!;
    expect(within(row).getByText('Higher access')).toBeTruthy();
    expect(within(row).getByText('Above your level')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: /manage roles/i })).toBeNull();
    const benRow = screen.getByText('Ben').closest('tr')!;
    expect(within(benRow).getByRole('button', { name: /manage roles/i })).toBeTruthy();
  });
});

// ── Account access: disable / enable ───────────────────────────────────────
describe('UserRoleManager account access', () => {
  const ACCESS_USERS = [
    { ...USERS[1], accountStatus: 'active' as const, disabledUntil: null, disabledReason: null, disabledAt: null },
    { ...USERS[2], accountStatus: 'disabled' as const, disabledUntil: '2027-01-05T00:00:00.000Z', disabledReason: 'On leave', disabledAt: '2026-12-01T08:00:00.000Z' },
    { id: 'boss', name: 'Boss Account', email: 'b***@example.com', role: 'admin' as const, courseCodes: [], restricted: true, accountStatus: 'active' as const },
  ];

  it('shows no checkboxes or access controls without permission', async () => {
    (usersService.getUsers as Mock).mockResolvedValueOnce(ACCESS_USERS);
    renderComponent();
    await screen.findByText('Bob Student');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    // Status is still visible to admins who can read the directory.
    expect(screen.getByTestId('disabled-badge-u3')).toHaveTextContent(/Disabled until/);
  });

  it('disables several ticked accounts with a reason and return date, then reloads', async () => {
    access.canManage = true;
    (usersService.getUsers as Mock).mockResolvedValue(ACCESS_USERS);
    (usersService.disableUsers as Mock).mockResolvedValueOnce({
      results: [{ userId: 'u2', name: 'Bob Student', outcome: 'disabled' }, { userId: 'u3', name: 'Carol Lecturer', outcome: 'updated' }],
      changed: 2, refused: 0,
    });
    const user = userEvent.setup();
    renderComponent();
    await screen.findByText('Bob Student');
    // A higher account can't be ticked.
    expect(screen.queryByRole('checkbox', { name: 'Select Boss Account' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select all shown users' }));
    expect(screen.getByTestId('account-bulk-bar')).toHaveTextContent('2 selected');
    await user.click(within(screen.getByTestId('account-bulk-bar')).getByRole('button', { name: 'Disable' }));

    const form = screen.getByTestId('account-access-form');
    // A reason is required.
    await user.click(within(form).getByRole('button', { name: 'Disable' }));
    expect(usersService.disableUsers).not.toHaveBeenCalled();
    await user.type(within(form).getByLabelText(/Reason/), 'Team break');
    await user.type(within(form).getByLabelText(/Return date/), '2027-01-05');
    await user.click(within(form).getByRole('button', { name: 'Disable' }));

    await waitFor(() => expect(usersService.disableUsers).toHaveBeenCalledTimes(1));
    const [ids, reason, until] = (usersService.disableUsers as Mock).mock.calls[0];
    expect(ids).toEqual(['u2', 'u3']);
    expect(reason).toBe('Team break');
    expect(new Date(until).getFullYear()).toBe(2027);
    expect(await screen.findByTestId('account-access-result')).toHaveTextContent('2 accounts disabled.');
    expect(usersService.getDirectory).toHaveBeenCalledTimes(2);
  });

  it('enables one account from its panel and reports refusals', async () => {
    access.canManage = true;
    (usersService.getUsers as Mock).mockResolvedValue(ACCESS_USERS);
    (usersService.enableUsers as Mock).mockResolvedValueOnce({
      results: [{ userId: 'u3', name: 'Carol Lecturer', outcome: 'refused', message: 'This account is at or above your level.' }], changed: 0, refused: 1,
    });
    const user = userEvent.setup();
    renderComponent();
    await screen.findByText('Carol Lecturer');
    const row = screen.getByText('Carol Lecturer').closest('tr')!;
    await user.click(within(row).getByRole('button', { name: /manage roles/i }));
    const section = await screen.findByTestId('account-access-section');
    expect(section).toHaveTextContent('Reason: On leave');
    await user.click(within(section).getByRole('button', { name: 'Enable account' }));
    await user.click(within(screen.getByTestId('account-access-form')).getByRole('button', { name: 'Enable' }));
    await waitFor(() => expect(usersService.enableUsers).toHaveBeenCalledWith(['u3'], undefined));
    expect(await screen.findByTestId('account-access-result')).toHaveTextContent('0 accounts enabled. 1 not changed: Carol Lecturer (this account is at or above your level).');
  });

  it('books a disable to start later and shows it as booked', async () => {
    access.canManage = true;
    const booked = { ...USERS[1], accountStatus: 'scheduled' as const, disabledFrom: '2027-01-02T00:00:00.000Z', disabledUntil: '2027-01-09T00:00:00.000Z', disabledReason: 'Holiday', disabledAt: null };
    (usersService.getUsers as Mock).mockResolvedValueOnce(ACCESS_USERS).mockResolvedValue([booked, ACCESS_USERS[1], ACCESS_USERS[2]]);
    (usersService.disableUsers as Mock).mockResolvedValueOnce({ results: [{ userId: 'u2', name: 'Bob Student', outcome: 'scheduled' }], changed: 1, refused: 0 });
    const user = userEvent.setup();
    renderComponent();
    await screen.findByText('Bob Student');
    await user.click(screen.getByRole('checkbox', { name: 'Select Bob Student' }));
    await user.click(within(screen.getByTestId('account-bulk-bar')).getByRole('button', { name: 'Disable' }));
    const form = screen.getByTestId('account-access-form');
    await user.type(within(form).getByLabelText(/Reason/), 'Holiday');
    await user.type(within(form).getByLabelText(/Start date/), '2027-01-09');
    await user.type(within(form).getByLabelText(/Return date/), '2027-01-02');
    await user.click(within(form).getByRole('button', { name: 'Disable' }));
    // A return date before the start is refused (the date field's minimum, then our own check).
    expect(usersService.disableUsers).not.toHaveBeenCalled();
    await user.clear(within(form).getByLabelText(/Start date/));
    await user.type(within(form).getByLabelText(/Start date/), '2027-01-01');
    await user.click(within(form).getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(usersService.disableUsers).toHaveBeenCalledTimes(1));
    const [ids, , until, from] = (usersService.disableUsers as Mock).mock.calls[0];
    expect(ids).toEqual(['u2']);
    expect(new Date(from).getTime()).toBeLessThan(new Date(until).getTime());
    expect(await screen.findByTestId('account-access-result')).toHaveTextContent('1 account scheduled to be disabled.');
    expect(await screen.findByTestId('scheduled-badge-u2')).toHaveTextContent(/Disabled from/);
  });

  it('filters by account status', async () => {
    (usersService.getUsers as Mock).mockResolvedValueOnce(ACCESS_USERS);
    const user = userEvent.setup();
    renderComponent();
    await screen.findByText('Bob Student');
    await user.selectOptions(screen.getByRole('combobox', { name: /account status/i }), 'disabled');
    expect(screen.getByText('Carol Lecturer')).toBeInTheDocument();
    expect(screen.queryByText('Bob Student')).not.toBeInTheDocument();
  });
});
