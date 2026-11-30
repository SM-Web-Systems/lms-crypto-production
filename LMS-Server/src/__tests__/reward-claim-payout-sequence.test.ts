import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import bcrypt from 'bcryptjs';
import { Keypair, Networks, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import app from '../app.js';
import { db } from '../config/database.js';
import { makeToken } from './helpers/auth.js';
import { createRewardClaim, verifyRewardClaim } from '../services/rewards/rewardClaimService.js';
import {
  payRewardClaim, PayoutSubmitError, resetPayoutQueuesForTests, resolveStalePayouts, setPayoutHorizonForTests, PAYOUT_TIMEOUT_S, type PayoutHorizon,
} from '../services/rewards/rewardPayoutService.js';

/**
 * F38 (mainnet test, 30 Nov): two claims paid in the same second from the same pool were built on the same sequence number;
 * one reached the ledger and the other stayed on "Sending" with no way to retry it.
 */

const HASH = bcrypt.hashSync('password123', 4);
const pool = Keypair.random();
const ENV = ['REWARD_STELLAR_NETWORK', 'REWARD_STELLAR_DESTINATION', 'REWARD_PAYOUT_SECRET', 'REWARD_TREASURY_PILOT_TOTAL_STROOPS'] as const;
let saved: Record<string, string | undefined>;

/** A Horizon that behaves like the network: one sequence number per pool, a transaction only applies on the next one. */
class SequencedHorizon implements PayoutHorizon {
  accounts = new Map<string, bigint>([[pool.publicKey(), 1000n]]);
  submitted: Transaction[] = [];
  onLedger = new Map<string, { successful: boolean; ledger: number }>();
  /** Sequence Horizon reports for the pool, when it lags behind the ledger. */
  staleSequence: bigint | null = null;
  /** Submission outcome Horizon cannot report (a timeout): the transaction does not reach the ledger. */
  dropNext = false;
  ledger = 10;
  async sequence(id: string) {
    if (id === pool.publicKey() && this.staleSequence !== null) return this.staleSequence.toString();
    const s = this.accounts.get(id);
    return s === undefined ? null : s.toString();
  }
  async submit(xdr: string) {
    // Let other requests run while this one is "on the wire", as a real network call would.
    await new Promise(r => setTimeout(r, 5));
    const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction;
    this.submitted.push(tx);
    if (this.dropNext) { this.dropNext = false; throw new PayoutSubmitError('unknown', 'timeout'); }
    const current = this.accounts.get(tx.source)!;
    if (BigInt(tx.sequence) !== current + 1n) throw new PayoutSubmitError('rejected', '{"transaction":"tx_bad_seq"}');
    this.accounts.set(tx.source, current + 1n);
    const hash = tx.hash().toString('hex');
    this.ledger++;
    this.onLedger.set(hash, { successful: true, ledger: this.ledger });
    return { hash, ledger: this.ledger };
  }
  async transaction(hash: string) { return this.onLedger.get(hash) ?? null; }
}
let horizon: SequencedHorizon;

function verifiedClaim(amount = '1000000') {
  const kp = Keypair.random();
  const id = uuidv4();
  db.prepare(`INSERT INTO users (id, name, email, password_hash, role, walletAddress, wallet_linking_status) VALUES (?, ?, ?, ?, 'student', ?, 'linked')`)
    .run(id, 'Sequence learner', `payout-seq-${id}@test.invalid`, HASH, kp.publicKey());
  db.prepare(`INSERT INTO reward_accounts (id, user_id, account_type, available_stroops, reserved_stroops, currency_code) VALUES (?, ?, 'recipient', 5000000, 0, 'XLM')`)
    .run(uuidv4(), id);
  horizon.accounts.set(kp.publicKey(), 1n);
  const c = createRewardClaim(id, amount);
  verifyRewardClaim(id, c.claimId, c.message, kp.sign(Buffer.from(c.message, 'utf8')).toString('base64'));
  return { userId: id, kp, claimId: c.claimId };
}

const backdate = (claimId: string) =>
  db.prepare('UPDATE reward_claim_payouts SET max_time = max_time - ? WHERE claim_id = ?').run(PAYOUT_TIMEOUT_S + 120, claimId);
const payoutRow = (claimId: string) => db.prepare('SELECT status, error, attempts FROM reward_claim_payouts WHERE claim_id = ?').get(claimId);

beforeEach(() => {
  saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
  Object.assign(process.env, {
    REWARD_STELLAR_NETWORK: 'testnet', REWARD_STELLAR_DESTINATION: pool.publicKey(),
    REWARD_PAYOUT_SECRET: pool.secret(), REWARD_TREASURY_PILOT_TOTAL_STROOPS: '1000000000000',
  });
  horizon = new SequencedHorizon();
  setPayoutHorizonForTests(horizon);
  resetPayoutQueuesForTests();
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  setPayoutHorizonForTests(null);
});

describe('reward payouts from one pool are sent one at a time (F38)', () => {
  it('pays two claims made in the same second, each on its own sequence number', async () => {
    const a = verifiedClaim(); const b = verifiedClaim();
    const [paidA, paidB] = await Promise.all([payRewardClaim(a.userId, a.claimId), payRewardClaim(b.userId, b.claimId)]);
    expect(paidA.status).toBe('paid');
    expect(paidB.status).toBe('paid');
    expect(horizon.submitted.map(t => t.sequence)).toEqual(['1001', '1002']);
  });

  it('pays five concurrent claims with no sequence clash and no second payment', async () => {
    const claims = Array.from({ length: 5 }, () => verifiedClaim());
    const results = await Promise.all(claims.map(c => payRewardClaim(c.userId, c.claimId)));
    expect(results.every(r => r.status === 'paid')).toBe(true);
    expect(new Set(horizon.submitted.map(t => t.sequence)).size).toBe(5);
    expect(horizon.submitted).toHaveLength(5);
  });

  it('sends once when the same claim is paid twice at the same moment', async () => {
    const c = verifiedClaim();
    const [one, two] = await Promise.all([payRewardClaim(c.userId, c.claimId), payRewardClaim(c.userId, c.claimId)]);
    expect(one.status).toBe('paid');
    expect(two.txHash).toBe(one.txHash);
    expect(horizon.submitted).toHaveLength(1);
  });

  it('does not reuse a sequence number when Horizon briefly reports an older one', async () => {
    const a = verifiedClaim(); const b = verifiedClaim();
    expect((await payRewardClaim(a.userId, a.claimId)).status).toBe('paid');
    horizon.staleSequence = 1000n; // Horizon has not caught up with the payment above
    expect((await payRewardClaim(b.userId, b.claimId)).status).toBe('paid');
    expect(horizon.submitted.map(t => t.sequence)).toEqual(['1001', '1002']);
  });

  it('keeps paying later claims after one payout fails', async () => {
    const a = verifiedClaim(); const b = verifiedClaim();
    horizon.staleSequence = 999n; // first attempt is built on a spent number and rejected
    expect((await payRewardClaim(a.userId, a.claimId)).status).toBe('failed');
    horizon.staleSequence = null;
    expect((await payRewardClaim(b.userId, b.claimId)).status).toBe('paid');
  });
});

describe('a payout left on "Sending" is settled, never re-sent by itself (F38)', () => {
  it('marks an expired attempt that never reached the ledger as failed, and sends nothing', async () => {
    const c = verifiedClaim();
    const t0 = Date.now();
    horizon.dropNext = true;
    expect((await payRewardClaim(c.userId, c.claimId, t0)).status).toBe('submitted');
    // Still inside its time bound: left alone.
    await resolveStalePayouts(t0 + 1000);
    expect(payoutRow(c.claimId)).toMatchObject({ status: 'submitted' });
    await resolveStalePayouts(t0 + (PAYOUT_TIMEOUT_S + 31) * 1000);
    expect(payoutRow(c.claimId)).toMatchObject({ status: 'failed', error: 'expired before reaching the ledger', attempts: 1 });
    expect(horizon.submitted).toHaveLength(1);
  });

  it('marks an attempt found on the ledger as paid, by its hash', async () => {
    const c = verifiedClaim();
    const t0 = Date.now();
    horizon.dropNext = true;
    const first = await payRewardClaim(c.userId, c.claimId, t0);
    horizon.onLedger.set(first.txHash, { successful: true, ledger: 42 }); // it landed after all
    await resolveStalePayouts(t0 + (PAYOUT_TIMEOUT_S + 31) * 1000);
    expect(payoutRow(c.claimId)).toMatchObject({ status: 'paid' });
    // A retry now returns the payment that was made; nothing new is sent.
    expect((await payRewardClaim(c.userId, c.claimId, t0 + (PAYOUT_TIMEOUT_S + 40) * 1000))).toMatchObject({ status: 'paid', txHash: first.txHash });
    expect(horizon.submitted).toHaveLength(1);
  });

  it('only touches the given learner when listing their claims', async () => {
    const mine = verifiedClaim(); const other = verifiedClaim();
    const t0 = Date.now();
    horizon.dropNext = true; await payRewardClaim(mine.userId, mine.claimId, t0);
    horizon.dropNext = true; await payRewardClaim(other.userId, other.claimId, t0);
    await resolveStalePayouts(t0 + (PAYOUT_TIMEOUT_S + 31) * 1000, mine.userId);
    expect(payoutRow(mine.claimId)).toMatchObject({ status: 'failed' });
    expect(payoutRow(other.claimId)).toMatchObject({ status: 'submitted' });
  });

  it('shows a stuck payment as failed in the learner\'s list, then Retry pays it once', async () => {
    const c = verifiedClaim();
    const token = makeToken({ userId: c.userId, role: 'student' });
    horizon.dropNext = true;
    const first = await payRewardClaim(c.userId, c.claimId);
    expect(first.status).toBe('submitted');
    backdate(c.claimId); // sent well over its time bound ago (the list route uses the real clock)

    const list = await request(app).get('/api/v1/students/me/reward-claims').set('Authorization', `Bearer ${token}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([expect.objectContaining({ claimId: c.claimId, payout: 'failed', status: 'verified' })]);
    expect(horizon.submitted).toHaveLength(1);

    const retry = await request(app).post(`/api/v1/students/me/reward-claims/${c.claimId}/payout`).set('Authorization', `Bearer ${token}`);
    expect(retry.body.data).toMatchObject({ status: 'paid' });
    expect(horizon.submitted).toHaveLength(2);
    expect((await request(app).post(`/api/v1/students/me/reward-claims/${c.claimId}/payout`).set('Authorization', `Bearer ${token}`)).body.data.txHash)
      .toBe(retry.body.data.txHash);
    expect(horizon.submitted).toHaveLength(2);
  });

  it('still lists claims when the network cannot be reached', async () => {
    const c = verifiedClaim();
    const token = makeToken({ userId: c.userId, role: 'student' });
    horizon.dropNext = true;
    await payRewardClaim(c.userId, c.claimId);
    backdate(c.claimId);
    horizon.transaction = async () => { throw new Error('horizon down'); };
    const list = await request(app).get('/api/v1/students/me/reward-claims').set('Authorization', `Bearer ${token}`);
    expect(list.status).toBe(200);
    expect(list.body.data[0]).toMatchObject({ payout: 'submitted' });
  });
});
