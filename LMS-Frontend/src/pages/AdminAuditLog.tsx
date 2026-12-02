import { useCallback, useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { Card, CardContent } from '../components/Card';
import { Button } from '../components/Button';
import { auditLogService, type AuditLogEntry, type AuditLogPage } from '../services/auditLogService';
import { getErrorMessage } from '../utils/apiError';

const ACTION_LABELS: Record<string, string> = {
  'rbac.role_assigned': 'Role given',
  'rbac.role_removed': 'Role removed',
  'rbac.roles_replaced': 'Roles replaced',
  'rbac.permissions_updated': 'Role permissions changed',
  'rbac.role_deleted': 'Role deleted',
  'rbac.operator_admin_granted': 'Administrator granted from the server console',
  'rbac.account_disabled': 'Account switched off',
  'rbac.account_enabled': 'Account switched back on',
  'course.archived': 'Course archived',
  'course.archive_updated': 'Archive details changed',
  'course.restored': 'Course restored',
};

function readableDetails(entry: AuditLogEntry): string {
  if (!entry.details) return '';
  const roleName = /roleName=(.+)$/.exec(entry.details)?.[1];
  if (roleName) return roleName;
  try {
    const parsed = JSON.parse(entry.details) as { before?: unknown[]; after?: unknown[]; permissionCount?: number; reason?: string | null; title?: string };
    if (entry.action.startsWith('course.')) return [entry.targetName ? '' : parsed.title, parsed.reason].filter(Boolean).join(' · ');
    if (typeof parsed.permissionCount === 'number') return `${parsed.permissionCount} permissions now`;
    if (Array.isArray(parsed.before) && Array.isArray(parsed.after)) return `${parsed.before.length} roles before, ${parsed.after.length} after`;
  } catch { /* plain text */ }
  return '';
}

export default function AdminAuditLog() {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AuditLogPage | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (p: number) => {
    setLoading(true); setError('');
    try { setData(await auditLogService.list(p)); }
    catch (e) { setError(getErrorMessage(e, 'Could not load the audit log.')); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(page); }, [load, page]);

  const totalPages = data ? Math.max(1, Math.ceil(data.pagination.total / data.pagination.limit)) : 1;

  return (
    <div>
      <div className="mb-6 flex items-center">
        <History className="h-8 w-8 text-primary-600 mr-3 shrink-0" aria-hidden />
        <div>
          <h1 className="text-3xl font-bold text-neutral-800">Audit log</h1>
          <p className="text-neutral-600 mt-1 max-w-prose">Who gave, removed or changed roles and permissions, and who archived or restored courses, newest first.</p>
        </div>
      </div>
      {error && (
        <p className="mb-3 text-sm text-red-700" role="alert">
          {error} <Button size="sm" variant="outline" onClick={() => void load(page)}>Try again</Button>
        </p>
      )}
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-neutral-50 text-left text-neutral-600">
              <tr><th className="px-4 py-2">When</th><th className="px-4 py-2">By</th><th className="px-4 py-2">What</th><th className="px-4 py-2">For</th><th className="px-4 py-2">Detail</th></tr>
            </thead>
            <tbody>
              {loading && !data && <tr><td className="px-4 py-3 text-neutral-500" colSpan={5}>Loading…</td></tr>}
              {data && data.entries.length === 0 && <tr><td className="px-4 py-3 text-neutral-500" colSpan={5}>No role changes recorded yet.</td></tr>}
              {data?.entries.map((e) => (
                <tr key={e.id} className="border-t border-neutral-100">
                  <td className="px-4 py-2 whitespace-nowrap">{new Date(e.createdAt.replace(' ', 'T') + 'Z').toLocaleString()}</td>
                  <td className="px-4 py-2">{e.actorName}</td>
                  <td className="px-4 py-2">{ACTION_LABELS[e.action] ?? e.action}</td>
                  <td className="px-4 py-2">{e.targetName ?? '—'}</td>
                  <td className="px-4 py-2 text-neutral-600">{readableDetails(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      {data && data.pagination.total > data.pagination.limit && (
        <div className="mt-4 flex items-center gap-3 text-sm">
          <Button size="sm" variant="outline" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span>Page {page} of {totalPages}</span>
          <Button size="sm" variant="outline" disabled={page >= totalPages || loading} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}
