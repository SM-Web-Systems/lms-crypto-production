import { Router } from 'express';
import multer from 'multer';
import { authenticate } from '../middleware/auth.js';
import { getRequestPermissions } from '../middleware/rbac.js';
import type { AuthRequest } from '../types/index.js';
import { supportActor } from '../services/supportAccessService.js';
import { canHandleSupportContact, listSupportContacts, setSupportContactStatus } from '../services/supportContactService.js';
import { AppError } from '../middleware/errorHandler.js';
import { ErrorCodes } from '../types/index.js';
import {
  assignSupportTicket, createSupportTicket, downloadSupportAttachment, escalateSupportTicket,
  getAssignableSupportStaff, getSupportTicket, listSupportTickets, moveSupportTicket, openSupportPaymentDispute, rateSupportTicket,
  setRequesterTicketStatus, setSupportStatus, supportInputError, supportPriorities, supportStatuses, writeSupportNote, writeSupportReply,
} from '../services/supportTicketService.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: {
  files: 1, fileSize: 5 * 1024 * 1024, fieldSize: 20 * 1024, fields: 12, parts: 13,
} }).single('attachment');

function actor(req: AuthRequest) {
  return supportActor(req.user!.userId, getRequestPermissions(req));
}

function text(value: unknown, label: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim()) return supportInputError(label + ' is required');
  if (value.length > max) return supportInputError(`${label} must be at most ${max} characters (it is ${value.length})`);
  // Reject control characters (NUL, escape and the like) but keep tab and line breaks for multi-line messages.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return supportInputError(label + ' contains characters that are not allowed');
  return value.trim();
}

function optionalText(value: unknown, label: string, max = 200): string | undefined {
  return value === undefined || value === '' ? undefined : text(value, label, max);
}

function optionalId(value: unknown, label: string): string | null | undefined {
  return value === null ? null : optionalText(value, label);
}

function option<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  return allowed.find(entry => value === entry) ?? supportInputError(label + ' is invalid');
}

function input(req: AuthRequest): Record<string, unknown> {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return supportInputError('Provide a request body');
  return req.body;
}

function selection(fields: Record<string, unknown>) {
  return {
    categoryId: text(fields.categoryId, 'Category'),
    subcategory: text(fields.subcategory, 'Subcategory'),
    courseId: optionalId(fields.courseId, 'Course'),
    tenantId: optionalId(fields.tenantId, 'Tenant'),
  };
}

function view(req: AuthRequest): 'own' | 'staff' {
  return option(req.query.view ?? 'own', ['own', 'staff'], 'View');
}

function attachment(req: AuthRequest) {
  if (!req.file) return undefined;
  const data = req.file.buffer;
  const formats = [
    { prefix: Buffer.from('89504e470d0a1a0a', 'hex'), label: 'png' },
    { prefix: Buffer.from('ffd8ff', 'hex'), label: 'jpg' },
    { prefix: Buffer.from('%PDF-'), label: 'pdf' },
  ];
  const format = formats.find(({ prefix }) => data.subarray(0, prefix.length).equals(prefix));
  if (!format) return supportInputError('Attach a PNG, JPEG, or PDF file');
  const original = req.file.originalname.replace(/[^a-zA-Z0-9_. -]/g, '_').replace(/\.[^.]*$/, '').slice(0, 100);
  return { name: (original.replace(/^\.+/, '') || 'attachment') + '.' + format.label, data };
}

function context(value: unknown): Record<string, string> {
  if (value === undefined || value === '') return {};
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return supportInputError('Ticket context is invalid');
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return supportInputError('Ticket context is invalid');
  const safe: Record<string, string> = {};
  const fields = {
    pagePath: 500, browser: 80, errorId: 80, lessonOrQuiz: 120, emailUsed: 254,
    submissionReference: 120, transactionReference: 120, amount: 40, transactionDate: 20,
  };
  for (const [field, max] of Object.entries(fields)) {
    const entry = optionalText((value as Record<string, unknown>)[field], field, max);
    if (entry !== undefined) safe[field] = entry;
  }
  if (safe.pagePath) {
    const path = safe.pagePath.split(/[?#]/, 1)[0];
    if (!path.startsWith('/') || path.startsWith('//') || /[\\\x00-\x20]/.test(path)) return supportInputError('Page path is invalid');
    safe.pagePath = path;
  }
  if (safe.errorId && !/^[a-z0-9_:-]+$/i.test(safe.errorId)) return supportInputError('Error ID is invalid');
  if (safe.emailUsed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safe.emailUsed)) return supportInputError('Email used is invalid');
  return safe;
}

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, authenticate);

function contactStaff(req: AuthRequest): string {
  const userId = req.user!.userId;
  if (!canHandleSupportContact(userId, new Set(getRequestPermissions(req)))) {
    throw new AppError('Contact requests are not available to you', 403, ErrorCodes.FORBIDDEN);
  }
  return userId;
}

router.get('/contact-requests', (req: AuthRequest, res) => {
  contactStaff(req);
  const status = option(req.query.status ?? 'open', ['open', 'handled', 'all'] as const, 'Status');
  res.json({ success: true, data: listSupportContacts(status) });
});

router.patch('/contact-requests/:id', (req: AuthRequest, res) => {
  const userId = contactStaff(req);
  setSupportContactStatus(req.params.id, option(input(req).status, ['open', 'handled'] as const, 'Status'), userId);
  res.status(204).end();
});

router.get('/tickets', (req: AuthRequest, res) => {
  const { status, priority, slaRisk, before } = req.query;
  const cursor = before === undefined ? undefined : Number(text(before, 'Page cursor', 16));
  if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 1)) return supportInputError('Page cursor is invalid');
  res.json({ success: true, data: listSupportTickets(actor(req), view(req), {
    status: status === undefined ? undefined : option(status, supportStatuses, 'Status'),
    categoryId: optionalText(req.query.categoryId, 'Category'),
    courseId: optionalText(req.query.courseId, 'Course'),
    priority: priority === undefined ? undefined : option(priority, supportPriorities, 'Priority'),
    slaRisk: slaRisk === undefined ? undefined : option(slaRisk, ['breached', 'due_soon', 'on_track'] as const, 'SLA risk'),
    before: cursor,
  }) });
});

router.post('/tickets', upload, (req: AuthRequest, res) => {
  const fields = input(req);
  const user = actor(req);
  const ticket = createSupportTicket(user, {
    ...selection(fields), channel: option(fields.channel ?? 'web', ['web', 'mobile'], 'Channel'),
    subject: text(fields.subject, 'Subject', 160), body: text(fields.body, 'Message', 10000),
    paymentId: optionalText(fields.paymentId, 'Payment'),
    helpSessionId: optionalText(fields.helpSessionId, 'Help session'),
    context: context(fields.context), attachment: attachment(req),
  });
  res.status(201).json({ success: true, data: { id: ticket.id, number: ticket.number } });
});

router.get('/tickets/:id', (req: AuthRequest, res) => {
  res.json({ success: true, data: getSupportTicket(actor(req), req.params.id, view(req)) });
});

router.get('/tickets/:id/attachments/:messageId', (req: AuthRequest, res) => {
  const { name, data } = downloadSupportAttachment(actor(req), req.params.id, req.params.messageId, view(req));
  res.attachment(name).type('application/octet-stream').set('X-Content-Type-Options', 'nosniff').send(data);
});

router.post('/tickets/:id/replies', upload, (req: AuthRequest, res) => {
  const id = writeSupportReply(actor(req), req.params.id, view(req) === 'staff' ? 'staff' : 'requester',
    text(input(req).body, 'Message', 10000), attachment(req));
  res.status(201).json({ success: true, data: { id } });
});

router.post('/tickets/:id/notes', upload, (req: AuthRequest, res) => {
  const id = writeSupportNote(actor(req), req.params.id, text(input(req).body, 'Note', 10000), attachment(req));
  res.status(201).json({ success: true, data: { id } });
});

router.patch('/tickets/:id/status', (req: AuthRequest, res) => {
  const status = option(input(req).status, supportStatuses, 'Status');
  if (req.query.view === 'own') setRequesterTicketStatus(actor(req), req.params.id, status);
  else setSupportStatus(actor(req), req.params.id, status);
  res.sendStatus(204);
});

router.get('/tickets/:id/assignees', (req: AuthRequest, res) => {
  res.json({ success: true, data: getAssignableSupportStaff(actor(req), req.params.id) });
});

router.patch('/tickets/:id/assignment', (req: AuthRequest, res) => {
  assignSupportTicket(actor(req), req.params.id, text(input(req).assigneeId, 'Assignee'));
  res.sendStatus(204);
});

router.post('/tickets/:id/dispute', (req: AuthRequest, res) => {
  const disputeId = openSupportPaymentDispute(actor(req), req.params.id, text(input(req).reason, 'Reason', 1000));
  res.status(200).json({ success: true, data: { disputeId } });
});

router.post('/tickets/:id/escalations', (req: AuthRequest, res) => {
  escalateSupportTicket(actor(req), req.params.id, text(input(req).reason, 'Escalation reason', 1000));
  res.sendStatus(204);
});

router.patch('/tickets/:id/category', (req: AuthRequest, res) => {
  moveSupportTicket(actor(req), req.params.id, selection(input(req)));
  res.sendStatus(204);
});

router.put('/tickets/:id/rating', (req: AuthRequest, res) => {
  const { score } = input(req);
  if (typeof score !== 'number') return supportInputError('Score must be a number');
  rateSupportTicket(actor(req), req.params.id, score);
  res.sendStatus(204);
});

export default router;
