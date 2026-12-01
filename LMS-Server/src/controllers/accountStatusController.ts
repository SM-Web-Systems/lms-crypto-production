import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types/index.js';
import { disableAccounts, enableAccounts, type AccountChangeResult } from '../services/accountStatusService.js';

function summary(results: AccountChangeResult[]) {
  const count = (o: AccountChangeResult['outcome']) => results.filter(r => r.outcome === o).length;
  return {
    results,
    changed: count('disabled') + count('scheduled') + count('updated') + count('enabled'),
    refused: count('refused') + count('not_found'),
  };
}

/** POST /users/disable { userIds, reason, until?, from? } — user.suspend only. `from` books a later start. */
export function disableUsers(req: AuthRequest, res: Response, next: NextFunction): void {
  try {
    const { userIds, reason, until, from } = req.body ?? {};
    res.json({ success: true, data: summary(disableAccounts(req.user!.userId, userIds, reason, until, from)) });
  } catch (error) { next(error); }
}

/** POST /users/enable { userIds, reason? } — user.suspend only. Roles are unchanged, so access comes back as it was. */
export function enableUsers(req: AuthRequest, res: Response, next: NextFunction): void {
  try {
    const { userIds, reason } = req.body ?? {};
    res.json({ success: true, data: summary(enableAccounts(req.user!.userId, userIds, reason)) });
  } catch (error) { next(error); }
}
