import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GitHubOAuthClient, makeGitHubAuthorization } from '../services/githubOAuthClient.js';

const config = {
  clientId: 'test-app',
  clientSecret: 'test-only',
  callbackUrl: 'https://lms.example.invalid/api/v1/auth/github/callback',
};

describe('GitHub App OAuth', () => {
  it('uses unique state and binds the authorization code to a PKCE verifier', () => {
    const login = makeGitHubAuthorization(config);
    const url = new URL(login.url);
    expect(url.origin).toBe('https://github.com');
    expect(url.searchParams.get('state')).toBe(login.state);
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(login.verifier).digest('base64url'));
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('client_secret')).toBeNull();
    expect(makeGitHubAuthorization(config).state).not.toBe(login.state);
  });

  it('exchanges the callback and rotates only expiring credentials', async () => {
    const requests: URLSearchParams[] = [];
    const request: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://github.com/login/oauth/access_token');
      expect(init?.redirect).toBe('error');
      requests.push(init?.body as URLSearchParams);
      return Response.json({
        access_token: 'test-token',
        refresh_token: 'test-refresh',
        expires_in: 28800,
        refresh_token_expires_in: 15897600,
        token_type: 'bearer',
      });
    };
    const client = new GitHubOAuthClient(config, request);
    expect(await client.exchange('test-code', 'test-verifier')).toMatchObject({ accessToken: 'test-token' });
    expect(requests[0].get('redirect_uri')).toBe(config.callbackUrl);
    expect(requests[0].get('code_verifier')).toBe('test-verifier');

    expect(await client.refresh('old-refresh')).toMatchObject({ refreshToken: 'test-refresh' });
    expect(requests[1].get('grant_type')).toBe('refresh_token');
    expect(requests[1].get('refresh_token')).toBe('old-refresh');
  });

  it('rejects successful HTTP responses without an expiring grant', async () => {
    const client = new GitHubOAuthClient(config, async () => Response.json({ access_token: 'indefinite' }));
    await expect(client.exchange('test-code', 'test-verifier')).rejects.toMatchObject({ status: 401 });
  });
});
