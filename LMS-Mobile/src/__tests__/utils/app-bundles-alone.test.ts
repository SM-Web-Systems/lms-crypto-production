import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { currentSessionUser as mobileCurrent, rolesText as mobileRolesText } from '@/utils/rolePresentation';
// Test-only import of the web helper, to keep the mobile copy in step. The app itself must not import it.
import { currentSessionUser as webCurrent, rolesText as webRolesText } from '../../../../LMS-Frontend/src/utils/rolePresentation';

const src = path.resolve(__dirname, '../..');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (name === '__tests__' || name === 'node_modules') return [];
    return statSync(full).isDirectory() ? files(full) : /\.(ts|tsx|js|jsx)$/.test(name) ? [full] : [];
  });
}

describe('the app bundles without the LMS-Frontend folder (UX-026)', () => {
  it('has no runtime import from LMS-Frontend (type-only imports are erased by Babel)', () => {
    const offenders = files(src).flatMap((file) =>
      readFileSync(file, 'utf8').split('\n')
        .filter((line) => /\bfrom\s+['"][^'"]*LMS-Frontend\//.test(line) && !/^\s*(import|export)\s+type\b/.test(line))
        .map((line) => `${path.relative(src, file)}: ${line.trim()}`));
    expect(offenders).toEqual([]);
  });

  it('keeps the mobile role labels the same as the web', () => {
    const cases = [
      null,
      {},
      { rbacRoles: [] },
      { rbacRoles: ['student', 'student', 'sponsor'] },
      { roleSummaries: [{ name: 'student', label: 'Learner' }, { name: 'ta', label: '' }] as never },
      { roleSummaries: [] },
    ];
    for (const subject of cases) expect(mobileRolesText(subject)).toBe(webRolesText(subject));
    const user = { id: 'u1', role: 'student', rbacRoles: ['student'] };
    expect(mobileCurrent(user)).toEqual(webCurrent(user));
  });
});
