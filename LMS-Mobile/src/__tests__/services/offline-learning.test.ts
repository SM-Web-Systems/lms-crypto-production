import {OfflineLearning, type OfflineOperation, type OfflinePackage, type OfflineStore, type SavedCourse} from '@/services/offlineLearning';

const lesson = {id: 'text', type: 'text' as const, title: 'Lesson', information: 'Saved private reading'};
const serverTime = 100_000;
const pack: OfflinePackage = {
  leaseId: 'lease', contentVersion: 'version', issuedAt: serverTime, serverTime, expiresAt: serverTime + 60_000,
  course: {id: 'course', title: 'Course', sections: [{id: 's', title: 'Week', items: [lesson]}]},
  progress: [],
};

function fixture() {
  const rows = new Map<string, SavedCourse>();
  let lastClock = 0;
  let now = serverTime + 3_000;
  let scope: string | undefined;
  let notice: string | null = null;
  const store: OfflineStore = {
    list: async () => [...rows.values()],
    get: async id => rows.get(id) ?? null,
    save: async (course, reason) => {
      rows.set(course.pack.course.id, course);
      if (reason !== undefined) notice = reason;
    },
    discard: async (id, reason) => { rows.delete(id); notice = reason; },
    notice: async () => notice,
    clock: async () => lastClock,
    setClock: async value => { lastClock = value; },
  };
  const write = jest.spyOn(store, 'save');
  let sequence = 0;
  const submit = jest.fn(async (_token: string, _id: string, operation: OfflineOperation) => ({
    itemId: operation.itemId, completedAt: '2026-11-07 00:00:00', progressPct: 100, lastPositionS: null,
  }));
  const inspect = jest.fn(async (_token: string, _id: string, _lease: string) => pack);
  const download = jest.fn(async () => pack);
  const clear = jest.fn(async () => { rows.clear(); scope = undefined; notice = null; lastClock = 0; });
  const deps = {
    open: async (requested: string, create: boolean, verified: boolean) => {
      if (scope && scope !== requested && verified) await clear();
      if (!scope && create) scope = requested;
      return scope === requested ? store : null;
    },
    clear, fingerprint: async (token: string) => 'digest:' + token, id: () => 'operation-' + ++sequence,
    now: () => now, download, inspect, submit,
    rejection: (error: unknown) => error === 'revoked' ? 'Access withdrawn.' : null,
  };
  return {
    create: () => new OfflineLearning(deps), write, submit, inspect, download, clear,
    savedCourse: () => rows.get('course'),
    setTime: (value: number) => { now = value; },
  };
}

it('restores a pending completion after process death and retries the exact operation after a lost acknowledgment', async () => {
  const f = fixture();
  const first = f.create();
  await first.setSession('learner-a', true);
  await first.download('course');
  await first.setSession('learner-a');
  await first.queue('course', 'text', {kind: 'complete'});
  expect(f.submit).not.toHaveBeenCalled();

  const relaunched = f.create();
  await relaunched.setSession('learner-a');
  const [saved] = (await relaunched.view()).courses;
  const [queued] = saved.pending;
  expect(queued).toMatchObject({kind: 'complete', contentVersion: 'version', leaseId: 'lease'});
  expect(saved.pack.progress).toEqual([]);
  f.submit.mockRejectedValueOnce(new Error('The response was lost.'));
  await expect(relaunched.sync()).rejects.toThrow('response was lost');
  expect((await relaunched.view()).courses[0].pending).toEqual([queued]);
  await relaunched.sync();
  expect(f.submit.mock.calls).toEqual([['learner-a', 'course', queued], ['learner-a', 'course', queued]]);
  const [synced] = (await relaunched.view()).courses;
  expect(synced.pending).toEqual([]);
  expect(synced.pack.progress[0]).toMatchObject({completedAt: expect.any(String), progressPct: 100});
});

it('withdraws cached content and discards queued work when a lease is denied on reconnect', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('learner-a', true);
  await reader.download('course');
  await reader.setSession('learner-a');
  await reader.queue('course', 'text', {kind: 'complete'});
  f.inspect.mockRejectedValueOnce('revoked');
  await reader.sync();
  expect(await reader.view()).toEqual({courses: [], notice: 'Access withdrawn.'});
  expect(f.submit).not.toHaveBeenCalled();
});

it('discards a lease and skips queued updates when a delayed recheck returns an already elapsed deadline', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('learner-a', true);
  await reader.download('course');
  await reader.setSession('learner-a');
  await reader.queue('course', 'text', {kind: 'complete'});
  const revision = reader.getSnapshot();

  f.inspect.mockImplementationOnce(async () => {
    f.setTime(serverTime + 4_000);
    return {...pack, expiresAt: serverTime + 1_000};
  });

  await reader.sync();
  expect(reader.getSnapshot()).toBeGreaterThan(revision);
  expect(f.savedCourse()).toBeUndefined();
  expect(await reader.view()).toEqual({
    courses: [],
    notice: expect.stringContaining('Pending updates for this lease were discarded'),
  });
  expect(f.submit).not.toHaveBeenCalled();
});

it('refuses to save a package when the response arrives at its conservative deadline', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('learner-a', true);
  f.download.mockImplementationOnce(async () => {
    f.setTime(serverTime + 4_000);
    return {...pack, expiresAt: serverTime + 1_000};
  });

  await expect(reader.download('course')).rejects.toThrow('This offline lease expired');
  expect(f.savedCourse()).toBeUndefined();
});

it('revalidates a saved course on reconnect even when the queue is empty', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('learner-a', true);
  await reader.download('course');
  f.inspect.mockRejectedValueOnce('revoked');
  await reader.sync();
  expect(await reader.view()).toEqual({courses: [], notice: 'Access withdrawn.'});
});

it('purges another revoked course even when the first course loses a sync response', async () => {
  const f = fixture();
  const reader = f.create();
  const second = {...pack, leaseId: 'second-lease', course: {...pack.course, id: 'second'}};
  await reader.setSession('learner-a', true);
  await reader.download('course');
  f.download.mockResolvedValueOnce(second);
  await reader.download('second');
  await reader.setSession('learner-a');
  await reader.queue('course', 'text', {kind: 'complete'});
  await reader.queue('second', 'text', {kind: 'complete'});
  const firstPending = f.savedCourse()?.pending;
  f.inspect.mockResolvedValueOnce(pack).mockRejectedValueOnce('revoked');
  f.submit.mockRejectedValueOnce(new Error('The response was lost.'));

  await expect(reader.sync()).rejects.toThrow('The response was lost.');
  expect(f.inspect.mock.calls.slice(-2)).toEqual([
    ['learner-a', 'course', 'lease'],
    ['learner-a', 'second', 'second-lease'],
  ]);
  expect(f.submit.mock.calls).toEqual([['learner-a', 'course', firstPending?.[0]]]);
  expect(await reader.view()).toEqual({
    courses: [expect.objectContaining({pending: firstPending, pack})],
    notice: 'Access withdrawn.',
  });
});

it('hides saved content across a cold account mismatch and erases the previous vault on logout', async () => {
  const f = fixture();
  const first = f.create();
  await first.setSession('learner-a', true);
  await first.download('course');
  const other = f.create();
  await other.setSession('learner-b');
  expect((await other.view()).courses).toEqual([]);
  await first.setSession(null);
  const restored = f.create();
  await restored.setSession('learner-a');
  expect((await restored.view()).courses).toEqual([]);
  expect(f.clear).toHaveBeenCalledTimes(1);
});

it('drops a late acknowledgment after account switch without writing into the new vault', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('learner-a', true);
  await reader.download('course');
  await reader.setSession('learner-a');
  await reader.queue('course', 'text', {kind: 'complete'});
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let answer!: () => void;
  f.submit.mockImplementationOnce(() => new Promise(resolve => {
    answer = () => resolve({itemId: 'text', completedAt: 'date', progressPct: 100, lastPositionS: null});
    start();
  }));
  const sync = reader.sync();
  await started;
  await reader.setSession('learner-b', true);
  answer();
  await expect(sync).rejects.toThrow('session changed');
  expect((await reader.view()).courses).toEqual([]);
});

it('hides expired content and rejects a device clock rollback across restart', async () => {
  const f = fixture();
  const first = f.create();
  await first.setSession('learner-a', true);
  await first.download('course');
  f.setTime(serverTime + 2_000);
  const restarted = f.create();
  await restarted.setSession('learner-a');
  await expect(restarted.view()).rejects.toThrow('clock moved backwards');
  f.setTime(serverTime + 64_000);
  expect(await restarted.view()).toEqual({courses: [], notice: expect.stringContaining('Offline access expired')});
  await expect(restarted.queue('course', 'text', {kind: 'complete'})).rejects.toThrow('expired');
});

it('preserves the queue and displays no completion when a local update cannot be saved', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('learner-a', true);
  await reader.download('course');
  await reader.setSession('learner-a');
  f.write.mockRejectedValueOnce(new Error('Storage is full.'));
  await expect(reader.queue('course', 'text', {kind: 'complete'})).rejects.toThrow('Storage is full');
  expect((await reader.view()).courses[0]).toMatchObject({pending: [], pack: {progress: []}});
  expect(f.submit).not.toHaveBeenCalled();
});

it('keeps the old queue on a failed replacement and clears it with a notice only after a successful save', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('learner-a', true);
  await reader.download('course');
  await reader.setSession('learner-a');
  await reader.queue('course', 'text', {kind: 'complete'});
  const saved = f.savedCourse();
  expect(saved?.pending).toHaveLength(1);

  f.inspect.mockRejectedValueOnce(new Error('Temporary network failure.'));
  await reader.setSession('learner-a', true);
  await expect(reader.sync()).rejects.toThrow('Temporary network failure');
  const nextTime = serverTime + 64_000;
  const nextPack = {...pack, leaseId: 'replacement', serverTime: nextTime, issuedAt: nextTime, expiresAt: nextTime + 60_000};
  f.setTime(nextTime);
  f.download.mockResolvedValue(nextPack);
  f.write.mockRejectedValueOnce(new Error('Storage is full.'));
  await expect(reader.download('course')).rejects.toThrow('Storage is full');
  expect(f.savedCourse()).toEqual(saved);

  await reader.download('course');
  expect(await reader.view()).toEqual({
    courses: [{pack: nextPack, deadline: nextTime + 60_000, pending: []}],
    notice: expect.stringContaining('Pending updates for this lease were discarded'),
  });
  expect(f.submit).not.toHaveBeenCalled();
});

it('clears an earlier "access withdrawn" notice once the course is saved again', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('token', true);
  await reader.download('course');
  f.inspect.mockRejectedValueOnce('revoked');
  await reader.sync();
  expect(await reader.view()).toEqual({courses: [], notice: 'Access withdrawn.'});
  await reader.download('course');
  const {courses, notice} = await reader.view();
  expect(courses).toHaveLength(1);
  expect(notice).toBeFalsy();
});

it('clears an earlier notice once a sync confirms the saved course', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('token', true);
  await reader.download('course');
  f.inspect.mockRejectedValueOnce('revoked');
  await reader.sync();
  expect((await reader.view()).notice).toBe('Access withdrawn.');
  // Saving again clears it, and a later successful sync leaves it cleared.
  await reader.download('course');
  await reader.sync();
  expect((await reader.view()).notice).toBeFalsy();
});

it('does not queue a progress milestone that an earlier pending one already covers', async () => {
  const f = fixture();
  const reader = f.create();
  await reader.setSession('token', false);
  await reader.setSession('token', true);
  await reader.download('course');
  await reader.setSession('token', false);
  for (let i = 0; i < 70; i++) await reader.queue('course', 'text', {kind: 'progress', positionSeconds: 3, progressPercent: 25});
  await reader.queue('course', 'text', {kind: 'progress', positionSeconds: 6, progressPercent: 50});
  await reader.queue('course', 'text', {kind: 'progress', positionSeconds: 4, progressPercent: 25});
  expect(f.savedCourse()?.pending.map(op => op.kind === 'progress' ? op.progressPercent : 'complete')).toEqual([25, 50]);
  await reader.queue('course', 'text', {kind: 'complete'});
  expect(f.savedCourse()?.pending).toHaveLength(3);
});
