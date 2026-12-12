import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  login, register, logout, establishSession, getMe, forgotPassword, resetPassword, changePassword,
  ammaLogin, ammaLink, ammaCallback, ammaMobileSession,
} from '../controllers/authController.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import courseYouTubeRoutes from './courseYouTubeRoutes.js';
import {
  gitHubCallback, gitHubConnection, gitHubRepositories, gitHubSignInStatus, removeGitHubConnection,
  startGitHubLink, startGitHubSignIn,
  enqueueGitHubCourseImport, gitHubCourseImportStatus,
} from '../controllers/githubCourseAuthController.js';

const router = Router();
router.use('/youtube', courseYouTubeRoutes);

const gitHubFlowLimiter = rateLimit({
  windowMs: 60_000, limit: process.env.NODE_ENV === 'production' ? 30 : 120,
  standardHeaders: 'draft-8', legacyHeaders: false,
});
router.get('/github/login', gitHubFlowLimiter, startGitHubSignIn);
router.get('/github/sign-in-status', gitHubSignInStatus);
router.get('/github/callback', gitHubFlowLimiter, gitHubCallback);
router.post('/github/link', gitHubFlowLimiter, authenticate, requirePermission('course.create'), startGitHubLink);
router.get('/github/connection', authenticate, gitHubConnection);
router.delete('/github/connection', authenticate, removeGitHubConnection);
router.get('/github/repositories', authenticate, requirePermission('course.create'), gitHubRepositories);
router.post('/github/imports', authenticate, requirePermission('course.create'), enqueueGitHubCourseImport);
router.get('/github/imports/:jobId', authenticate, requirePermission('course.create'), gitHubCourseImportStatus);

/**
 * @openapi
 * /auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Create a new account
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, password]
 *             properties:
 *               name: { type: string }
 *               email: { type: string, format: email }
 *               password: { type: string, minLength: 8 }
 *     responses:
 *       201: { description: Account created }
 *       409: { description: Email already registered }
 */
// POST /auth/register - Create a new account
router.post('/register', register);

/**
 * @openapi
 * /auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Authenticate user
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email: { type: string, format: email }
 *               password: { type: string }
 *     responses:
 *       200: { description: Login successful, returns JWT token }
 *       401: { description: Invalid credentials }
 */
// POST /auth/login - Authenticate user
router.post('/login', login);

/**
 * @openapi
 * /auth/forgot-password:
 *   post:
 *     tags: [Auth]
 *     summary: Request a password reset email
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email: { type: string, format: email }
 *     responses:
 *       200: { description: Reset email sent }
 */
// POST /auth/forgot-password - Request a password reset email (no auth required)
router.post('/forgot-password', forgotPassword);

/**
 * @openapi
 * /auth/reset-password:
 *   post:
 *     tags: [Auth]
 *     summary: Set new password using reset token
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token, password]
 *             properties:
 *               token: { type: string }
 *               password: { type: string, minLength: 8 }
 *     responses:
 *       200: { description: Password reset successful }
 *       400: { description: Invalid or expired token }
 */
// POST /auth/reset-password - Set a new password using a valid reset token (no auth required)
router.post('/reset-password', resetPassword);

// POST /auth/change-password - Signed-in user sets a new password, giving the current one. Ends every session.
router.post('/change-password', authenticate, changePassword);

/**
 * @openapi
 * /auth/logout:
 *   post:
 *     tags: [Auth]
 *     summary: Sign out of the LMS on this device only (revokes this session; never signs out of AmmaWallet)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Signed out (also when the session had already ended) }
 *       403: { description: Cookie session without the X-LMS-CSRF header }
 */
// POST /auth/logout - Sign out of the LMS on this device only. Never signs out of AmmaWallet.
router.post('/logout', logout);

/**
 * @openapi
 * /auth/session:
 *   post:
 *     tags: [Auth]
 *     summary: Move a valid bearer token into the HttpOnly session cookie (web app)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Cookie set }
 *       401: { description: Unauthorized }
 */
// Called once per browser after AmmaWallet sign-in or the one-time cookie migration. Sized for a classroom
// behind one NAT address on launch day; looser outside production so e2e suites (one call per test) fit.
const sessionLimiter = rateLimit({ windowMs: 60_000, limit: process.env.NODE_ENV === 'production' ? 120 : 2000, standardHeaders: 'draft-8', legacyHeaders: false });
router.post('/session', sessionLimiter, authenticate, establishSession);

/**
 * @openapi
 * /auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: Get current user info
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Current user data }
 *       401: { description: Unauthorized }
 */
// GET /auth/me - Get current user info
router.get('/me', authenticate, getMe);

// ── AmmaWallet SSO ────────────────────────────────────────────────────────────
// GET /auth/amma-login    — redirects browser to AmmaWallet SSO login page
// GET /auth/amma-callback — receives assertion from AmmaWallet, issues LMS JWT
/**
 * @openapi
 * /auth/amma-login:
 *   get:
 *     tags: [Auth]
 *     summary: Redirect to AmmaWallet SSO login
 *     description: Web callers use no parameters. Installed LMS mobile clients provide all four native parameters; arbitrary redirect URIs are rejected.
 *     parameters:
 *       - in: query
 *         name: client
 *         schema: { type: string, enum: [mobile] }
 *       - in: query
 *         name: code_challenge
 *         schema: { type: string, minLength: 43, maxLength: 43 }
 *       - in: query
 *         name: code_challenge_method
 *         schema: { type: string, enum: [S256] }
 *       - in: query
 *         name: app_state
 *         schema: { type: string, minLength: 32, maxLength: 128 }
 *     responses:
 *       302: { description: Redirects to AmmaWallet SSO }
 */
router.get('/amma-login',    ammaLogin);
// Explicit account conversion requires authentication and local password confirmation.
// Already-bound users use this same endpoint to refresh only their own immutable Wallet ID.
router.post('/amma-link', authenticate, ammaLink);
/**
 * @openapi
 * /auth/amma-callback:
 *   get:
 *     tags: [Auth]
 *     summary: Receive AmmaWallet SSO assertion
 *     parameters:
 *       - in: query
 *         name: assertion
 *         schema: { type: string }
 *       - in: query
 *         name: state
 *         schema: { type: string }
 *     responses:
 *       302: { description: Web token callback or fixed native code/error callback }
 */
router.get('/amma-callback', ammaCallback);
/**
 * @openapi
 * /auth/amma-mobile-session:
 *   post:
 *     tags: [Auth]
 *     summary: Redeem a one-use native SSO code with its PKCE verifier
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code, code_verifier]
 *             properties:
 *               code: { type: string, minLength: 64, maxLength: 64 }
 *               code_verifier: { type: string, minLength: 43, maxLength: 128 }
 *               app_platform: { type: string, enum: [android, ios], description: Required when the native build policy is enabled }
 *               app_build: { type: string, description: Installed binary build number required when the native build policy is enabled }
 *     responses:
 *       200: { description: LMS session token and current effective user context; response is not cacheable }
 *       401: { description: Invalid, expired, consumed, or invalidated handoff }
 *       403: { description: Installed app update required by the native build policy }
 *       503: { description: Native build policy is incomplete or invalid }
 *       429: { description: Auth write rate limit exceeded }
 */
router.post('/amma-mobile-session', ammaMobileSession);

export default router;

