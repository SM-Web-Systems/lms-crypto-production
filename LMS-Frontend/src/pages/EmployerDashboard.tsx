/**
 * EmployerDashboard — Phase G: Employer dashboard with team management.
 * Reads URL path to show the appropriate section (dashboard/teams/rewards).
 * Billing route redirects to /employer (deferred — FOLLOW-UP(employer-billing-ui)).
 */

import React, { useEffect, useState, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { employerService, type EmployerDashboardData, type EmployerTeam } from '../services/employerService';
import { Card, CardContent } from '../components/Card';
import { ClassInvitePanel } from '../components/ClassInvitePanel';
import { GroupMembersPanel } from '../components/GroupMembersPanel';
import { GroupActions } from '../components/GroupActions';
import { Button } from '../components/Button';
import { RewardDashboard } from '../components/RewardDashboard';
import {
  Users,
  RefreshCw,
  AlertCircle,
  LayoutDashboard,
  Plus,
} from 'lucide-react';
import { getErrorMessage } from '../utils/apiError';
import { hasCapability } from '../utils/authorization';

const EmployerDashboard: React.FC = () => {
  const { user } = useAuth();
  const location = useLocation();
  const [dashboard, setDashboard] = useState<EmployerDashboardData | null>(null);
  const [teams, setTeams] = useState<EmployerTeam[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newTeamName, setNewTeamName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  // Determine active section from URL
  const section = location.pathname.includes('/rewards')
    ? 'rewards'
    : location.pathname.includes('/teams')
      ? 'teams'
      : 'dashboard';

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await employerService.getDashboard();
      setDashboard(data);
      if (section === 'teams' || section === 'rewards') {
        const t = await employerService.getTeams();
        setTeams(t);
      }
    } catch (e) {
      setError(getErrorMessage(e, 'Could not load employer data.'));
    } finally {
      setLoading(false);
    }
  }, [section]);

  useEffect(() => {
    load();
  }, [load]);

  // W08-R1: current effective group.create capability.
  const canCreateTeam = hasCapability(user, 'group.create');

  // W08-R1: close create form immediately if group.create is revoked while it is open.
  useEffect(() => {
    if (creating && !canCreateTeam) {
      setCreating(false);
      setNewTeamName('');
    }
  }, [creating, canCreateTeam]);

  const handleCreateTeam = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newTeamName.trim();
    if (!name) return;
    // Revocation guard: check capability at submission time in case it was
    // revoked while the form was open.
    if (!hasCapability(user, 'group.create')) { setCreating(false); setNewTeamName(''); return; }
    setCreateError(null);
    try {
      await employerService.createTeam(name);
      setCreating(false);
      setNewTeamName('');
      load();
    } catch (err) {
      setCreateError(getErrorMessage(err, 'Failed to create team'));
    }
  }, [newTeamName, load, user]);

  const firstName = (user?.name ?? 'there').trim().split(/\s+/)[0] || 'there';

  return (
    <div className="pb-10 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full bg-white/80 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-primary-dark ring-1 ring-neutral-200/80 shadow-sm mb-2">
            <LayoutDashboard className="h-3.5 w-3.5 text-accent-teal" aria-hidden />
            Employer Portal
          </p>
          <h1 className="text-2xl font-bold text-neutral-900">Welcome, {firstName}</h1>
          <p className="text-sm text-neutral-600 mt-1">
            Manage your teams and track employee learning progress.
          </p>
        </div>
        <Button variant="outline" size="sm" type="button" onClick={load}>
          <RefreshCw className="h-4 w-4 mr-1.5" aria-hidden />
          Refresh
        </Button>
      </div>

      {error && (
        <div role="alert" className="flex gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-red-900">
          <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden />
          <p className="text-sm">{error}</p>
        </div>
      )}

      {loading ? (
        <div className="py-16 text-center text-neutral-500 text-sm">Loading...</div>
      ) : (
        <>
          {/* Stats */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Card>
              <CardContent className="py-4">
                <div className="flex items-center gap-3">
                  <Users className="h-8 w-8 text-accent-teal" aria-hidden />
                  <div>
                    <p className="text-sm text-neutral-500">Total Teams</p>
                    <p className="text-2xl font-bold text-neutral-900">{dashboard?.totalTeams ?? 0}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-4">
                <div className="flex items-center gap-3">
                  <Users className="h-8 w-8 text-blue-500" aria-hidden />
                  <div>
                    <p className="text-sm text-neutral-500">Total Members</p>
                    <p className="text-2xl font-bold text-neutral-900">{dashboard?.totalMembers ?? 0}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Teams list */}
          {section === 'teams' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold text-neutral-900">Your Teams</h2>
                {!creating && canCreateTeam && (
                  <Button variant="primary" size="sm" type="button" onClick={() => { setCreating(true); setCreateError(null); }}>
                    <Plus className="h-4 w-4 mr-1" aria-hidden />
                    New Team
                  </Button>
                )}
              </div>

              {creating && (
                <form onSubmit={handleCreateTeam} className="flex items-center gap-2">
                  <input
                    type="text"
                    className="border border-neutral-300 rounded px-3 py-1.5 text-sm flex-1"
                    placeholder="Team name"
                    value={newTeamName}
                    onChange={(e) => setNewTeamName(e.target.value)}
                    autoFocus
                  />
                  <Button variant="primary" size="sm" type="submit" disabled={!newTeamName.trim()}>
                    Create
                  </Button>
                  <Button variant="outline" size="sm" type="button" onClick={() => { setCreating(false); setNewTeamName(''); setCreateError(null); }}>
                    Cancel
                  </Button>
                  {createError && <p role="alert" className="text-xs text-red-600">{createError}</p>}
                </form>
              )}

              {teams.length === 0 ? (
                <p className="text-neutral-500 text-sm py-8 text-center">No teams created yet.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {teams.map((team) => (
                    <Card key={team.id}>
                      <CardContent className="py-4">
                        <p className="font-semibold text-neutral-900">{team.name}</p>
                        <p className="text-xs text-neutral-500">{team.member_count} members</p>
                        <GroupActions kind="team" name={team.name} onRename={(n) => employerService.updateTeam(team.id, n)} onDelete={() => employerService.deleteTeam(team.id)} onChanged={() => void load()} />
                        <GroupMembersPanel kind="team" groupId={team.id} />
                        <ClassInvitePanel classId={team.id} kind="team" />
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Rewards section */}
          {section === 'rewards' && (
            <div className="space-y-6">
              {teams.length > 0 ? (
                teams.map((team) => (
                  <RewardDashboard
                    key={team.id}
                    role="employer"
                    scopeId={team.id}
                    scopeLabel={team.name}
                    canRefund
                  />
                ))
              ) : (
                <p className="text-neutral-500 text-sm py-8 text-center">Create a team first to manage rewards.</p>
              )}
            </div>
          )}

          {/* Default dashboard view — team overview */}
          {section === 'dashboard' && dashboard?.teams && dashboard.teams.length > 0 && (
            <div className="space-y-4">
              <h2 className="text-lg font-bold text-neutral-900">Team Overview</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {dashboard.teams.map((team) => (
                  <Card key={team.id}>
                    <CardContent className="py-4">
                      <p className="font-semibold text-neutral-900">{team.name}</p>
                      <p className="text-xs text-neutral-500">{team.member_count} members</p>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default EmployerDashboard;
