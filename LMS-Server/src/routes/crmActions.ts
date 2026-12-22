import express, { Router, type Response } from 'express';
import { db, execute, queryOne } from '../config/database.js';
import { AppError } from '../middleware/errorHandler.js';
import { auditLog } from '../services/auditService.js';
import { canViewTicket, eligibleSupportUser, supportActor } from '../services/supportAccessService.js';
import { crmActionsPath, crmConfig, sha256Hex, signatureMatches } from '../services/crmSigning.js';
import { crmTicketBody, supportTicketVersion } from '../services/crmTicketSync.js';
import {
  assignSupportTicket, setSupportStatus, supportStatuses, writeSupportReply, type SupportTicket, type TicketStatus,
} from '../services/supportTicketService.js';
import logger from '../utils/logger.js';

/**
 * Flow 3 of the shared CRM spec: the CRM asks the LMS to reply to, re-status or assign a ticket on behalf of a staff
 * member. The LMS applies it with exactly the same rules as its own screens and stays the only owner of the ticket.
 * Reached over the internal Docker network; not under /api, so the public site does not proxy it.
 */
const router = Router();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actions = ['reply', 'set_status', 'assign', 'set_priority'] as const;

function fail(res: Response, status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  res.status(status).json({ success: false, code, message, ...extra });
}

function header(req: express.Request, name: string): string {
  const value = req.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function state(ticketId: string) {
  return crmTicketBody(ticketId, 'ticket.updated', new Date().toISOString());
}

router.post('/ticket-actions', express.raw({ type: () => true, limit: '64kb' }), (req, res) => {
  res.set('Cache-Control', 'no-store');
  const config = crmConfig();
  if (!config.actionsEnabled) return fail(res, 503, 'DISABLED', 'CRM actions are switched off');

  // 1. Signature, timestamp and nonce.
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const signed = {
    timestamp: header(req, 'X-SM-Timestamp'),
    nonce: header(req, 'X-SM-Nonce'),
    idempotencyKey: header(req, 'Idempotency-Key'),
    bodySha256: header(req, 'X-SM-Body-SHA256'),
    source: header(req, 'X-SM-Source'),
  };
  if (header(req, 'X-SM-Protocol-Version') !== '1' || signed.source !== 'crm' || !uuid.test(signed.nonce) ||
      !uuid.test(signed.idempotencyKey) || signed.bodySha256 !== sha256Hex(raw) ||
      !signatureMatches(config.actionsSecrets, crmActionsPath, signed, header(req, 'X-SM-Signature'))) {
    logger.warn({ module: 'crm-actions', source: signed.source.slice(0, 40) }, 'Refused a CRM action with an invalid signature');
    return fail(res, 401, 'INVALID_SIGNATURE', 'Signature check failed');
  }
  const sentAt = Date.parse(signed.timestamp);
  const now = Date.now();
  if (!/^\d{4}-\d{2}-\d{2}T/.test(signed.timestamp) || !Number.isFinite(sentAt) || now - sentAt > 5 * 60_000 || sentAt - now > 30_000) {
    return fail(res, 408, 'TIMESTAMP_OUT_OF_RANGE', 'Timestamp is too old or too far ahead');
  }
  execute('DELETE FROM crm_action_nonces WHERE created_at < ?', [new Date(now - 10 * 60_000).toISOString()]);
  if (!execute('INSERT INTO crm_action_nonces (nonce, created_at) VALUES (?, ?) ON CONFLICT(nonce) DO NOTHING',
    [signed.nonce.toLowerCase(), new Date(now).toISOString()])) {
    return fail(res, 409, 'NONCE_REUSED', 'Nonce was already used');
  }

  // 2. Body.
  let input: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw.toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    input = parsed as Record<string, unknown>;
  } catch {
    return fail(res, 422, 'INVALID_ACTION', 'Body must be a JSON object');
  }
  const requestId = typeof input.requestId === 'string' ? input.requestId : '';
  const ticketId = typeof input.ticketId === 'string' ? input.ticketId : '';
  const expectedVersion = input.expectedVersion;
  const actorSub = (input.actor as { ammaSub?: unknown } | undefined)?.ammaSub;
  const action = actions.find(entry => entry === input.action);
  const data = (input.data && typeof input.data === 'object' && !Array.isArray(input.data) ? input.data : {}) as Record<string, unknown>;
  if (!uuid.test(requestId) || !ticketId || ticketId.length > 100 || !Number.isSafeInteger(expectedVersion) ||
      typeof actorSub !== 'string' || !actorSub || actorSub.length > 200 || !action) {
    return fail(res, 422, 'INVALID_ACTION', 'requestId, ticketId, expectedVersion, actor.ammaSub and action are required');
  }

  // Each requestId is applied once.
  if (queryOne('SELECT 1 FROM crm_action_requests WHERE request_id = ?', [requestId.toLowerCase()])) {
    return res.status(200).json({ code: 'duplicate', ...state(ticketId) });
  }

  // 3. Ticket and actor: an LMS staff account that may work this ticket in the LMS itself.
  const ticket = queryOne<SupportTicket>('SELECT * FROM support_tickets WHERE id = ?', [ticketId]);
  if (!ticket) return fail(res, 404, 'TICKET_NOT_FOUND', 'Ticket not found');
  const user = queryOne<{ id: string }>('SELECT id FROM users WHERE ammawallet_user_id = ?', [actorSub]);
  const actor = user && eligibleSupportUser(user.id) ? supportActor(user.id) : null;
  if (!actor || !canViewTicket(actor, ticket, 'staff')) {
    return fail(res, 403, 'ACTOR_NOT_ALLOWED', 'This person cannot work this ticket in the LMS');
  }
  if (action === 'set_priority') return fail(res, 422, 'INVALID_ACTION', 'Priority cannot be changed from the CRM');

  try {
    const outcome = db.transaction((): 'applied' | 'conflict' => {
      // 4. Version check and the action in one write transaction, so two people never overwrite each other unseen.
      if (supportTicketVersion(ticketId) !== expectedVersion) return 'conflict';
      if (action === 'reply') {
        const body = typeof data.body === 'string' ? data.body.trim() : '';
        if (!body || body.length > 10_000) throw new AppError('Reply must be 1 to 10,000 characters', 422, 'INVALID_ACTION');
        writeSupportReply(actor, ticketId, 'staff', body);
      } else if (action === 'set_status') {
        const status = supportStatuses.find(entry => entry === data.status) as TicketStatus | undefined;
        if (!status) throw new AppError('Unknown status', 422, 'INVALID_ACTION');
        setSupportStatus(actor, ticketId, status);
      } else {
        const sub = typeof data.assigneeAmmaSub === 'string' ? data.assigneeAmmaSub : '';
        const assignee = sub ? queryOne<{ id: string }>('SELECT id FROM users WHERE ammawallet_user_id = ?', [sub]) : null;
        if (!assignee) throw new AppError('Unknown assignee', 422, 'INVALID_ACTION');
        assignSupportTicket(actor, ticketId, assignee.id);
      }
      execute(`INSERT INTO crm_action_requests (request_id, ticket_id, action, actor_id, created_at) VALUES (?, ?, ?, ?, ?)`,
        [requestId.toLowerCase(), ticketId, action, actor.id, new Date().toISOString()]);
      auditLog({ action: 'support.crm_action', actorId: actor.id, targetId: ticketId,
        details: JSON.stringify({ via: 'CRM', action, requestId }) });
      return 'applied';
    }).immediate();
    if (outcome === 'conflict') {
      return res.status(409).json({ success: false, code: 'VERSION_CONFLICT', message: 'The ticket changed since it was loaded', current: state(ticketId) });
    }
    return res.status(200).json(state(ticketId));
  } catch (err) {
    if (err instanceof AppError) {
      if (err.statusCode === 403) return fail(res, 403, 'ACTOR_NOT_ALLOWED', err.message);
      if (err.statusCode === 404) return fail(res, 404, 'TICKET_NOT_FOUND', err.message);
      if (err.statusCode < 500) return fail(res, 422, 'INVALID_ACTION', err.message);
    }
    logger.error({ err, module: 'crm-actions' }, 'CRM action failed');
    return fail(res, 503, 'UNAVAILABLE', 'The LMS could not apply the action');
  }
});

export default router;
