import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api';
import type { ApiResponse } from '../types/api';
import { assertApiSuccess, getErrorMessage } from '../utils/apiError';
import { Button } from './Button';
import CourseVideoOriginalUpload from './CourseVideoOriginalUpload';

interface Installation { id: number; account: { login: string } }
interface Repository { id: number; name: string; owner: { login: string }; private: boolean }
interface Connection {
  enabled: boolean;
  connection: { login: string } | null;
  installationUrl: string | null;
  backupOrg: string | null;
  templateUrl: string | null;
  videoOriginalsEnabled?: boolean;
}
interface Job {
  id: string;
  status: 'queued' | 'running' | 'failed' | 'succeeded';
  message: string | null;
  courseId: string | null;
  sourceSha: string;
}

export default function GitHubCourseImport({ onImported }: { onImported: (courseId: string) => void }) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [open, setOpen] = useState(false);
  const [installations, setInstallations] = useState<Installation[]>([]);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [installationPage, setInstallationPage] = useState(0);
  const [hasMoreInstallations, setHasMoreInstallations] = useState(false);
  const [repoPage, setRepoPage] = useState(1);
  const [hasMoreRepositories, setHasMoreRepositories] = useState(false);
  const [installation, setInstallation] = useState('');
  const [repo, setRepo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [job, setJob] = useState<Job | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.get<ApiResponse<Connection>>('/auth/github/connection', { signal: controller.signal })
      .then(response => setConnection(response.data.data ?? null))
      .catch(() => {});
    return () => controller.abort();
  }, []);

  async function listInstallations(page = 1) {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<ApiResponse<{ installations: Installation[]; total_count: number }>>(
        '/auth/github/repositories', { params: { page } },
      );
      const data = assertApiSuccess(res, 'Could not list GitHub accounts.');
      setInstallations(previous => page === 1 ? data.installations : [...previous, ...data.installations]);
      setInstallationPage(page);
      setHasMoreInstallations(page * 30 < data.total_count);
    } catch (problem) {
      setError(getErrorMessage(problem, 'Could not list GitHub accounts.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!installation) return;
    const controller = new AbortController();
    api.get<ApiResponse<{ repositories: Repository[]; total_count: number }>>('/auth/github/repositories', {
      signal: controller.signal, params: { installationId: installation, page: repoPage },
    }).then(response => {
      const data = assertApiSuccess(response, 'Could not list GitHub repositories.');
      if (controller.signal.aborted) return;
      setRepositories(previous => repoPage === 1 ? data.repositories : [...previous, ...data.repositories]);
      setHasMoreRepositories(repoPage * 30 < data.total_count);
    }).catch(problem => {
      if (!controller.signal.aborted) setError(getErrorMessage(problem, 'Could not list GitHub repositories.'));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [installation, repoPage]);

  const polling = job?.status === 'queued' || job?.status === 'running';
  const jobId = job?.id;
  useEffect(() => {
    if (!jobId || !polling) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const response = await api.get<ApiResponse<Job>>(`/auth/github/imports/${jobId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const next = assertApiSuccess(response, 'Could not check this import.');
        setJob(next);
        if (next.status === 'queued' || next.status === 'running') timer = setTimeout(check, 2500);
        setError(null);
      } catch (problem) {
        if (!controller.signal.aborted) {
          setError(getErrorMessage(problem, 'Could not check this import. Retrying.'));
          timer = setTimeout(check, 6000);
        }
      }
    };
    timer = setTimeout(check, 1500);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [jobId, polling]);

  async function runImport() {
    const selected = repositories.find(item => String(item.id) === repo);
    if (!selected) return;
    setError(null);
    setSaving(true);
    try {
      const response = await api.post<ApiResponse<Job>>('/auth/github/imports', {
        repositoryId: selected.id, name: selected.name, owner: selected.owner.login,
      });
      setJob(assertApiSuccess(response, 'Could not start the course import.'));
    } catch (problem) {
      setError(getErrorMessage(problem, 'Could not start the course import.'));
    } finally {
      setSaving(false);
    }
  }

  if (!connection?.enabled || !connection.backupOrg) return null;

  return <div className="grow">
    <Button type="button" variant="outline" aria-expanded={open} onClick={() => {
      setOpen(value => !value);
      if (!open && connection.connection && installations.length === 0) void listInstallations();
    }}>Import from GitHub</Button>
    {open && <section aria-label="Import a course from GitHub" className="mt-3 space-y-3 rounded-lg border border-neutral-200 p-4">
      <p className="text-sm text-neutral-700">
        Choose a course repository to create or update a draft. The LMS copies the imported course files to a private
        repository in <strong>{connection.backupOrg}</strong>.
      </p>
      {connection.templateUrl && <a href={connection.templateUrl} target="_blank" rel="noreferrer" className="text-sm font-semibold underline">
        Open the GitHub course template
      </a>}
      {!connection.connection ? <Link to="/profile" className="block text-sm font-semibold underline">Connect GitHub in your profile</Link> : (
        <>
          <label className="block text-sm font-semibold">
            GitHub account
            <select value={installation} disabled={saving || polling} onChange={event => {
              const value = event.target.value;
              setInstallation(value); setRepo(''); setRepositories([]); setRepoPage(1);
              setHasMoreRepositories(false); setError(null); setLoading(Boolean(value));
            }} className="mt-1 block w-full rounded-md border border-neutral-300 p-2">
              <option value="">Choose an account</option>
              {installations.map(item => <option key={item.id} value={item.id}>{item.account.login}</option>)}
            </select>
          </label>
          {hasMoreInstallations && <Button type="button" variant="outline" disabled={loading}
            onClick={() => listInstallations(installationPage + 1)}>Load more accounts</Button>}
          {installation && <label className="block text-sm font-semibold">
            Course repository
            <select value={repo} disabled={loading || saving || polling} onChange={event => setRepo(event.target.value)}
              className="mt-1 block w-full rounded-md border border-neutral-300 p-2">
              <option value="">Choose a repository</option>
              {repositories.map(item => <option key={item.id} value={item.id}>
                {item.owner.login}/{item.name}{item.private ? ' (private)' : ''}
              </option>)}
            </select>
          </label>}
          {hasMoreRepositories && <Button type="button" variant="outline" disabled={loading}
            onClick={() => { setLoading(true); setRepoPage(page => page + 1); }}>Load more repositories</Button>}
          {connection.installationUrl && <a href={connection.installationUrl} className="block text-sm font-semibold underline"
            target="_blank" rel="noreferrer">Grant access to another repository</a>}
          {!installations.length && !loading && <Button type="button" variant="outline" onClick={() => listInstallations()}>
            Refresh GitHub accounts
          </Button>}
          <Button type="button" disabled={!repo || loading || saving || polling} onClick={runImport}>
            {saving || polling ? 'Importing…' : 'Import as draft'}
          </Button>
        </>
      )}
      {loading && <p role="status" className="text-sm">Loading repositories…</p>}
      {polling && <p role="status" className="text-sm">{job?.message || 'Validating and backing up your course…'}</p>}
      {job?.status === 'failed' && <p role="alert" className="text-sm text-red-700">{job.message}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {job?.status === 'succeeded' && job.courseId && (
        <Button type="button" variant="outline" onClick={() => onImported(job.courseId!)}>Open imported draft</Button>
      )}
      {connection.videoOriginalsEnabled && connection.connection && <CourseVideoOriginalUpload />}
    </section>}
  </div>;
}
