import { randomUUID } from 'node:crypto';
import { execute, queryOne } from '../config/database.js';

export function createPaymentDispute(paymentId: string, reason: string, actorId: string) {
  if (!queryOne('SELECT id FROM payments WHERE id = ?', [paymentId])) return undefined;
  const id = randomUUID();
  execute('INSERT INTO disputes (id, payment_id, reason, created_by) VALUES (?, ?, ?, ?)', [id, paymentId, reason, actorId]);
  return queryOne<{ id: string } & Record<string, unknown>>('SELECT * FROM disputes WHERE id = ?', [id]);
}
