import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

/** docker/40-lms-csp-mode.sh runs before nginx in the web image and picks Report-Only or enforcing from LMS_CSP_MODE. */
const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../../docker/40-lms-csp-mode.sh');
const source = path.resolve(here, '../../nginx.docker.conf');

function run(mode: string | undefined, conf: string) {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, LMS_NGINX_CONF: conf };
  if (mode !== undefined) env.LMS_CSP_MODE = mode;
  execFileSync('sh', [script], { env, stdio: 'pipe' });
  return readFileSync(conf, 'utf8');
}
const headerNames = (conf: string) => [...conf.matchAll(/^\s*add_header\s+(Content-Security-Policy\S*)/gm)].map(m => m[1]);
const policy = (conf: string) => conf.match(/add_header Content-Security-Policy\S* "([^"]+)"/)?.[1];

describe('LMS_CSP_MODE switch', () => {
  const fresh = () => { const f = path.join(mkdtempSync(path.join(tmpdir(), 'csp-')), 'default.conf'); copyFileSync(source, f); return f; };

  it('keeps Report-Only when the variable is unset, report-only or unknown', () => {
    for (const mode of [undefined, 'report-only', 'ENFORCE-ish']) {
      expect(headerNames(run(mode, fresh()))).toEqual(['Content-Security-Policy-Report-Only']);
    }
  });

  it('enforces the same policy with LMS_CSP_MODE=enforce', () => {
    const conf = run('enforce', fresh());
    expect(headerNames(conf)).toEqual(['Content-Security-Policy']);
    expect(policy(conf)).toBe(policy(readFileSync(source, 'utf8')));
    expect(policy(conf)).toContain('report-uri /api/v1/csp-report');
  });

  it('switches back to Report-Only on a restart with the mode removed', () => {
    const f = fresh();
    run('enforce', f);
    expect(headerNames(run(undefined, f))).toEqual(['Content-Security-Policy-Report-Only']);
  });

  it('does not stop the container when the file cannot be rewritten', () => {
    const out = execFileSync('sh', [script], { env: { PATH: process.env.PATH, LMS_NGINX_CONF: '/nonexistent/default.conf', LMS_CSP_MODE: 'enforce' }, stdio: 'pipe' });
    expect(out.toString()).toBe('');
  });
});
