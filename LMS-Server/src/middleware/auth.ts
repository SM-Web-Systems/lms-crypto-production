import { Response, NextFunction } from 'express';
import { verifyToken } from '../config/jwt.js';
import { queryOne, hashToken } from '../config/database.js';
import { AuthRequest, ErrorCodes } from '../types/index.js';
import { readSessionCookie, CSRF_HEADER } from '../utils/sessionCookie.js';
import { activePause, pausedMessage, ACCOUNT_PAUSED_CODE } from '../services/accountAccess.js';

export function authenticate(req: AuthRequest, res: Response, next: NextFunction): void {
  try {
    const authHeader = req.headers.authorization;
    const bearer = authHeader && authHeader.startsWith('Bearer ') ? authHeader.substring(7) : null;
    const cookieToken = bearer ? null : readSessionCookie(req);
    const token = bearer ?? cookieToken;

    if (!token) {
      res.status(401).json({
        success: false,
        error: {
          code: ErrorCodes.UNAUTHORIZED,
          message: 'Missing or invalid authorization header',
        },
      });
      return;
    }

    // Cookie-authenticated writes must carry the CSRF header (see utils/sessionCookie.ts).
    if (cookieToken && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers[CSRF_HEADER] !== '1') {
      res.status(403).json({
        success: false,
        error: { code: ErrorCodes.FORBIDDEN, message: 'Missing request verification header' },
      });
      return;
    }

    try {
      const payload = verifyToken(token);

      // Reject tokens issued before the last password reset.
      // One indexed SELECT by PK — negligible cost on SQLite.
      const row = queryOne<{ password_changed_at: string | null; deletion_status: string | null; authorization_version: number }>(
        'SELECT password_changed_at, deletion_status, authorization_version FROM users WHERE id = ?',
        [payload.userId],
      );

      // Account access pause (holiday, team break): checked first so the person sees why. Every
      // request is refused while it is in effect, including sessions opened before it started; 401
      // makes clients drop the session, and signing in again is refused until the pause ends or is
      // lifted. Logout still works.
      const pause = row ? activePause(payload.userId) : null;
      if (pause && req.originalUrl.split('?')[0] !== '/api/v1/auth/logout') {
        res.status(401).json({ success: false, error: { code: ACCOUNT_PAUSED_CODE, message: pausedMessage(pause) } });
        return;
      }

      if (!row || (payload.authorizationVersion ?? 0) !== row.authorization_version) {
        res.status(401).json({ success: false, error: {
          code: ErrorCodes.UNAUTHORIZED, message: 'Authorization changed. Please log in again.',
        } });
        return;
      }

      // Account deletion gate: finalized users are fully blocked.
      // pending_deletion users are restricted to allowlisted paths.
      if (row?.deletion_status === 'finalized') {
        res.status(403).json({
          success: false,
          error: {
            code: ErrorCodes.FORBIDDEN,
            message: 'This account has been deleted and is no longer accessible.',
          },
        });
        return;
      }
      if (row?.deletion_status === 'pending_deletion') {
        // Allowlist: deletion management + data export
        const allowedPaths = [
          '/api/v1/account/delete',
          '/api/v1/data-export',
          '/api/v1/auth/me',
          '/api/v1/auth/logout',
          '/api/v1/sessions',
        ];
        const requestPath = req.originalUrl.split('?')[0];
        const isAllowed = allowedPaths.some(p => requestPath === p || requestPath.startsWith(p + '/'));
        if (!isAllowed) {
          res.status(403).json({
            success: false,
            error: {
              code: ErrorCodes.FORBIDDEN,
              message: 'Account is pending deletion. Only deletion management and data export are available.',
            },
          });
          return;
        }
      }

      if (row?.password_changed_at) {
        const changedEpoch =
          new Date(row.password_changed_at.replace(' ', 'T') + 'Z').getTime() / 1000;
        if ((payload.iat ?? 0) < changedEpoch) {
          res.status(401).json({
            success: false,
            error: {
              code: ErrorCodes.UNAUTHORIZED,
              message: 'Session expired after password change. Please log in again.',
            },
          });
          return;
        }
      }

      // Phase F2: session hash check. Fails closed: every token is issued through createSession(),
      // so a token with no active_sessions row (pruned, deleted, restored from an older backup or
      // never recorded) is refused, as is a revoked or expired row.
      const tokenHash = hashToken(token);
      const session = queryOne<{ id: string; revoked_at: string | null; expired: number }>(
        "SELECT id, revoked_at, datetime(expires_at) <= datetime('now') as expired FROM active_sessions WHERE token_hash = ?",
        [tokenHash],
      );
      if (!session || session.revoked_at || session.expired) {
        res.status(401).json({
          success: false,
          error: {
            code: ErrorCodes.UNAUTHORIZED,
            message: 'Session revoked or expired',
          },
        });
        return;
      }

      req.user = payload;
      req.authToken = token;
      req.authVia = cookieToken ? 'cookie' : 'bearer';
      next();
    } catch {
      res.status(401).json({
        success: false,
        error: {
          code: ErrorCodes.UNAUTHORIZED,
          message: 'Invalid or expired token',
        },
      });
    }
  } catch (error) {
    next(error);
  }
}

