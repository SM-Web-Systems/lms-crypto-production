import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import GitHubCourseImport from '../../components/GitHubCourseImport';
import api from '../../services/api';

vi.mock('../../services/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

describe('GitHub course creator', () => {
  it('selects an authorized private repository and opens the resulting draft', async () => {
    vi.mocked(api.get).mockImplementation(async (path, options) => {
      const params = options?.params as { installationId?: string } | undefined;
      const data = path.endsWith('/connection') ? {
        enabled: true, connection: { login: 'creator' }, backupOrg: 'fixture-backups',
        templateUrl: 'https://github.com/fixture-backups/course-template',
      } : params?.installationId ? {
        repositories: [{ id: 90, name: 'private-course', owner: { login: 'creator' }, private: true }],
        total_count: 1,
      } : {
        installations: [{ id: 71, account: { login: 'creator' } }], total_count: 1,
      };
      return { data: { success: true, data } };
    });
    vi.mocked(api.post).mockResolvedValue({
      data: { success: true, data: { id: 'job-one', status: 'succeeded', courseId: 'draft-one' } },
    });
    const user = userEvent.setup();
    const openDraft = vi.fn();
    render(<MemoryRouter><GitHubCourseImport onImported={openDraft} /></MemoryRouter>);

    await user.click(await screen.findByRole('button', { name: 'Import from GitHub' }));
    await screen.findByRole('option', { name: 'creator' });
    await user.selectOptions(screen.getByLabelText('GitHub account'), '71');
    await screen.findByRole('option', { name: 'creator/private-course (private)' });
    await user.selectOptions(screen.getByLabelText('Course repository'), '90');
    await user.click(screen.getByRole('button', { name: 'Import as draft' }));
    expect(api.post).toHaveBeenCalledWith('/auth/github/imports', {
      repositoryId: 90, owner: 'creator', name: 'private-course',
    });
    await user.click(await screen.findByRole('button', { name: 'Open imported draft' }));
    expect(openDraft).toHaveBeenCalledWith('draft-one');
  });
});
