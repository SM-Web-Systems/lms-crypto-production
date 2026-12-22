import { createHash, randomBytes } from 'node:crypto';
import { GitHubSourceError } from './githubCourseSource.js';

const GITHUB = 'https://github.com';
const API = 'https://api.github.com';

export interface GitHubOAuthConfig {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
}

export interface GitHubOAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  refreshTokenExpiresIn: number;
}

interface GitHubTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  token_type?: string;
}

interface GitHubIdentity {
  id: number;
  login: string;
}

export function makeGitHubAuthorization(config: GitHubOAuthConfig) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const url = new URL('/login/oauth/authorize', GITHUB);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.callbackUrl,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    scope: 'offline_access',
    allow_signup: 'false',
    prompt: 'select_account',
  }).toString();
  return { url: url.toString(), state, verifier };
}

export class GitHubOAuthClient {
  constructor(private readonly config: GitHubOAuthConfig, private readonly request: typeof fetch = fetch) {}

  exchange(code: string, verifier: string): Promise<GitHubOAuthTokens> {
    return this.token({
      code,
      code_verifier: verifier,
      redirect_uri: this.config.callbackUrl,
    });
  }

  refresh(refreshToken: string): Promise<GitHubOAuthTokens> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  private async token(fields: Record<string, string>): Promise<GitHubOAuthTokens> {
    const result = await this.json<GitHubTokenResponse>(`${GITHUB}/login/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...fields,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }),
    });
    if (typeof result.access_token !== 'string' || !result.access_token
      || typeof result.refresh_token !== 'string' || !result.refresh_token
      || typeof result.expires_in !== 'number' || !Number.isSafeInteger(result.expires_in) || result.expires_in <= 0
      || typeof result.refresh_token_expires_in !== 'number' || !Number.isSafeInteger(result.refresh_token_expires_in)
      || result.refresh_token_expires_in <= 0 || result.token_type !== 'bearer') {
      throw new GitHubSourceError(401, 'GitHub authorization must be renewed');
    }
    return {
      accessToken: result.access_token,
      refreshToken: result.refresh_token,
      expiresIn: result.expires_in,
      refreshTokenExpiresIn: result.refresh_token_expires_in,
    };
  }

  async identity(accessToken: string): Promise<GitHubIdentity> {
    const result = await this.api<GitHubIdentity>('/user', accessToken);
    if (!Number.isSafeInteger(result.id) || result.id <= 0 || typeof result.login !== 'string' || !result.login) {
      throw new GitHubSourceError(502, 'GitHub returned an invalid account');
    }
    return { id: result.id, login: result.login };
  }

  installations(accessToken: string, page: number) {
    return this.api<{ installations: Array<{ id: number; account: { login: string } }>; total_count: number }>(
      `/user/installations?per_page=30&page=${page}`, accessToken,
    );
  }

  repositories(accessToken: string, installationId: number, page: number) {
    return this.api<{
      repositories: Array<{ id: number; name: string; owner: { login: string }; private: boolean }>;
      total_count: number;
    }>(`/user/installations/${installationId}/repositories?per_page=30&page=${page}`, accessToken);
  }

  private api<T>(path: string, accessToken: string): Promise<T> {
    return this.json<T>(`${API}${path}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  }

  private async json<T>(url: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await this.request(url, {
        ...init,
        headers: { Accept: 'application/json', ...init.headers },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GitHubSourceError(502, 'Unable to reach GitHub');
    }
    if (!response.ok) {
      await response.body?.cancel();
      const limited = response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0'
        || response.headers.has('retry-after');
      throw new GitHubSourceError(limited ? 429 : response.status, limited
        ? 'GitHub rate limit reached'
        : 'GitHub could not complete authorization');
    }
    try {
      return await response.json() as T;
    } catch {
      throw new GitHubSourceError(502, 'GitHub returned an invalid authorization response');
    }
  }
}
