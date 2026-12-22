import { useCallback, useEffect, useMemo, useState } from 'react';
import { Video } from 'lucide-react';
import api from '../services/api';
import { ApiRequestError, getErrorMessage } from '../utils/apiError';
import { Button } from './Button';
import { Card } from './Card';

type Destination = 'lms' | 'platform_youtube' | 'creator_youtube';
type Classification = 'core' | 'preview';

interface VideoRow { itemId: string; title: string; sectionId: string; position: number; sourceSha: string; hasOriginal: number | boolean }
interface Price { priceMinor: number; currency: string; revision: string }
interface Target {
  itemId: string; sourceSha: string; classification: Classification; destination: Destination;
  channelId: string | null; visibility: 'private' | 'public' | null; publicExposure: boolean;
}
interface ReleaseRequest {
  id: string; state: 'pending' | 'approved' | 'rejected' | 'revoked'; priceMinor: number; currency: string;
  requestedBy: string | null; createdAt: number; targets: Target[];
}
interface Overview { canApprove: boolean; price: Price | null; currencies: string[]; videos: VideoRow[]; requests: ReleaseRequest[] }
interface Channel { channelId: string; title: string | null }
interface Channels { enabled: boolean; creator?: Channel | null; platform?: Channel | null }
interface Delivery { itemId: string; destination: Destination; state: string; videoId: string | null; message: string | null }

interface Choice { selected: boolean; classification: Classification; lms: boolean; platform: boolean; creator: boolean }

const DESTINATION_LABEL: Record<Destination, string> = {
  lms: 'LMS player', platform_youtube: 'SM Web Systems YouTube', creator_youtube: 'Your YouTube channel',
};
const STATE_LABEL: Record<ReleaseRequest['state'], string> = {
  pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', revoked: 'Withdrawn',
};

function money(minor: number, currency: string) {
  return minor === 0 ? 'Free' : `${currency} ${(minor / 100).toFixed(2)}`;
}

/**
 * Release controls for videos imported with a GitHub course: the course's video price, release requests and
 * approvals, LMS playback preparation and YouTube delivery. Hidden when the course has no imported videos or the
 * feature is off.
 */
export default function CourseVideoPanel({ courseId, userId }: { courseId: string; userId?: string }) {
  const base = `/courses/${encodeURIComponent(courseId)}/video-release`;
  const [overview, setOverview] = useState<Overview | null>(null);
  const [channels, setChannels] = useState<Channels | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [priceInput, setPriceInput] = useState('');
  const [currency, setCurrency] = useState('ZAR');
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [rights, setRights] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = (await api.get<{ data: Overview }>(base)).data.data;
      setOverview(data);
      if (data.price) { setPriceInput((data.price.priceMinor / 100).toFixed(2)); setCurrency(data.price.currency); }
      setChoices((prev) => Object.fromEntries(data.videos.map((video) => [video.itemId, prev[video.itemId]
        ?? { selected: false, classification: 'core', lms: true, platform: false, creator: false }])));
    } catch (e) {
      if (e instanceof ApiRequestError && (e.status === 404 || e.status === 403)) { setOverview(null); return; }
      setError(getErrorMessage(e, 'Could not load the course videos.'));
    }
  }, [base]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    api.get<{ data: Channels }>('/auth/youtube/connections').then((r) => setChannels(r.data.data)).catch(() => setChannels(null));
  }, []);

  const act = useCallback(async (run: () => Promise<string | void>) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const message = await run();
      if (message) setNotice(message);
      await load();
    } catch (e) {
      setError(getErrorMessage(e, 'That didn’t work. Reload and try again.'));
    } finally { setBusy(false); }
  }, [load]);

  const titles = useMemo(() => new Map(overview?.videos.map((video) => [video.itemId, video.title]) ?? []), [overview]);
  if (!overview && !error) return null;

  const priceMinor = Math.round(Number(priceInput) * 100);
  const priceValid = priceInput.trim() !== '' && Number.isFinite(priceMinor) && priceMinor >= 0;
  const paid = (overview?.price?.priceMinor ?? 0) > 0;

  function targetsFor(choice: Choice) {
    const list: Record<string, unknown>[] = [];
    if (choice.lms) list.push({ destination: 'lms' });
    if (choice.platform && channels?.platform) list.push({ destination: 'platform_youtube', channelId: channels.platform.channelId, visibility });
    if (choice.creator && channels?.creator) list.push({ destination: 'creator_youtube', channelId: channels.creator.channelId, visibility });
    return list;
  }

  const selected = overview?.videos.filter((video) => choices[video.itemId]?.selected) ?? [];
  const needsRights = selected.some((video) => choices[video.itemId].platform || choices[video.itemId].creator);
  const canRequest = !!overview?.price && selected.length > 0
    && selected.every((video) => targetsFor(choices[video.itemId]).length > 0) && (!needsRights || rights);

  function setChoice(itemId: string, patch: Partial<Choice>) {
    setChoices((prev) => ({ ...prev, [itemId]: { ...prev[itemId], ...patch } }));
  }

  return (
    <Card className="border border-neutral-200">
      <div className="flex items-center gap-2 px-5 py-4 border-b border-neutral-200 bg-neutral-50/60">
        <Video className="h-5 w-5 text-neutral-600" aria-hidden />
        <h2 className="font-semibold text-neutral-900">Course videos</h2>
      </div>
      <div className="space-y-6 p-5 text-sm">
        {error && <p role="alert" className="text-red-700">{error}</p>}
        {notice && <p role="status" className="text-green-800">{notice}</p>}
        {overview && <>
          <section aria-labelledby="video-price-heading" className="space-y-2">
            <h3 id="video-price-heading" className="font-semibold text-neutral-900">Video price</h3>
            <p className="text-neutral-600">Learners pay this once to watch the paid videos in this course. Enter 0 for free videos.
              Certificate prices are set separately.</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="font-medium">Amount
                <input type="number" min="0" step="0.01" value={priceInput} onChange={(e) => setPriceInput(e.target.value)}
                  className="mt-1 block w-32 rounded-md border border-neutral-300 p-2" />
              </label>
              <label className="font-medium">Currency
                <select value={currency} onChange={(e) => setCurrency(e.target.value)} className="mt-1 block rounded-md border border-neutral-300 p-2">
                  {overview.currencies.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </label>
              <Button size="sm" disabled={busy || !priceValid} onClick={() => void act(async () => {
                await api.put(`${base}/price`, { priceMinor, currency, expectedRevision: overview.price?.revision ?? null });
                return 'Price saved. Earlier release requests need a new request at this price.';
              })}>Save price</Button>
            </div>
            <p className="text-neutral-600">Current price: {overview.price ? money(overview.price.priceMinor, overview.price.currency) : 'not set'}</p>
          </section>

          <section aria-labelledby="video-request-heading" className="space-y-3">
            <h3 id="video-request-heading" className="font-semibold text-neutral-900">Request a release</h3>
            {!overview.price && <p className="text-neutral-600">Save a price first, even if it is 0.</p>}
            <ul className="space-y-2">
              {overview.videos.map((video) => {
                const choice = choices[video.itemId];
                if (!choice) return null;
                const original = Boolean(video.hasOriginal);
                return (
                  <li key={video.itemId} className="rounded-md border border-neutral-200 p-3 space-y-2">
                    <label className="flex items-center gap-2 font-medium">
                      <input type="checkbox" checked={choice.selected} onChange={(e) => setChoice(video.itemId, { selected: e.target.checked })} />
                      {video.title}
                      <span className="text-xs font-normal text-neutral-500">{original ? 'Private upload' : 'YouTube video'}</span>
                    </label>
                    {choice.selected && <div className="flex flex-wrap gap-4 pl-6">
                      <label>Type{' '}
                        <select value={choice.classification} onChange={(e) => setChoice(video.itemId, { classification: e.target.value as Classification })}
                          className="rounded-md border border-neutral-300 p-1">
                          <option value="core">{paid ? 'Paid lesson' : 'Lesson'}</option>
                          <option value="preview">Free preview</option>
                        </select>
                      </label>
                      <label className="flex items-center gap-1"><input type="checkbox" checked={choice.lms}
                        onChange={(e) => setChoice(video.itemId, { lms: e.target.checked })} />LMS player</label>
                      {channels?.platform && <label className="flex items-center gap-1"><input type="checkbox" checked={choice.platform}
                        onChange={(e) => setChoice(video.itemId, { platform: e.target.checked })} />{channels.platform.title || 'Platform YouTube'}</label>}
                      {channels?.creator && <label className="flex items-center gap-1"><input type="checkbox" checked={choice.creator}
                        onChange={(e) => setChoice(video.itemId, { creator: e.target.checked })} />{channels.creator.title || 'Your YouTube channel'}</label>}
                    </div>}
                    {choice.selected && paid && choice.classification === 'core' && (!original || choice.platform || choice.creator) && (
                      <p className="pl-6 text-amber-800">A paid lesson needs a private upload and the LMS player only.</p>
                    )}
                  </li>
                );
              })}
            </ul>
            {needsRights && <div className="space-y-2">
              <label className="block">YouTube visibility{' '}
                <select value={visibility} onChange={(e) => setVisibility(e.target.value as 'private' | 'public')} className="rounded-md border border-neutral-300 p-1">
                  <option value="private">Private</option>
                  <option value="public">Public</option>
                </select>
              </label>
              <label className="flex items-start gap-2"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} className="mt-1" />
                I have the right to publish these videos on the selected YouTube channels.</label>
            </div>}
            <Button size="sm" disabled={busy || !canRequest} onClick={() => void act(async () => {
              await api.post(`${base}/requests`, {
                requestId: crypto.randomUUID(), priceRevision: overview.price!.revision, rightsConfirmed: rights,
                videos: selected.map((video) => ({ itemId: video.itemId, sourceSha: video.sourceSha,
                  classification: choices[video.itemId].classification, destinations: targetsFor(choices[video.itemId]) })),
              });
              setChoices((prev) => Object.fromEntries(Object.entries(prev).map(([id, c]) => [id, { ...c, selected: false }])));
              setRights(false);
              return 'Release requested. An administrator approves it before learners see the videos.';
            })}>Request release</Button>
          </section>

          <section aria-labelledby="video-requests-heading" className="space-y-3">
            <h3 id="video-requests-heading" className="font-semibold text-neutral-900">Releases</h3>
            {overview.requests.length === 0 && <p className="text-neutral-600">No releases yet.</p>}
            {overview.requests.map((request) => (
              <ReleaseCard key={request.id} base={base} request={request} titles={titles} busy={busy} act={act}
                canApprove={overview.canApprove} mine={!!userId && request.requestedBy === userId} />
            ))}
          </section>
        </>}
      </div>
    </Card>
  );
}

function ReleaseCard({ base, request, titles, busy, act, canApprove, mine }: {
  base: string; request: ReleaseRequest; titles: Map<string, string>; busy: boolean;
  act: (run: () => Promise<string | void>) => Promise<void>; canApprove: boolean; mine: boolean;
}) {
  const path = `${base}/requests/${encodeURIComponent(request.id)}`;
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [playback, setPlayback] = useState<Record<string, string>>({});
  const hasYouTube = request.targets.some((target) => target.destination !== 'lms');

  const loadDeliveries = useCallback(async () => {
    if (request.state !== 'approved' || !hasYouTube) return;
    try { setDeliveries((await api.get<{ data: Delivery[] }>(`${path}/youtube`)).data.data); } catch { setDeliveries([]); }
  }, [path, request.state, hasYouTube]);
  useEffect(() => { void loadDeliveries(); }, [loadDeliveries]);

  const canDispatch = request.state === 'approved' && (canApprove || mine);

  return (
    <div className="rounded-md border border-neutral-200 p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{STATE_LABEL[request.state]} · {money(request.priceMinor, request.currency)}
          <span className="ml-2 text-xs font-normal text-neutral-500">{new Date(request.createdAt).toLocaleString()}</span></p>
        <div className="flex flex-wrap gap-2">
          {request.state === 'pending' && canApprove && <>
            <Button size="sm" disabled={busy} onClick={() => void act(async () => { await api.post(`${path}/approve`); return 'Release approved.'; })}>Approve</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(async () => { await api.post(`${path}/reject`); return 'Release rejected.'; })}>Reject</Button>
          </>}
          {(request.state === 'pending' || request.state === 'approved') && (canApprove || mine) && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(async () => { await api.post(`${path}/revoke`); return 'Release withdrawn.'; })}>Withdraw</Button>
          )}
        </div>
      </div>
      <ul className="space-y-1">
        {request.targets.map((target) => {
          const key = `${target.itemId}:${target.destination}`;
          const delivery = deliveries.find((d) => d.itemId === target.itemId && d.destination === target.destination);
          return (
            <li key={key} className="flex flex-wrap items-center gap-2">
              <span>{titles.get(target.itemId) ?? 'Video'} → {DESTINATION_LABEL[target.destination]}
                {target.visibility ? ` (${target.visibility})` : ''}{target.classification === 'preview' ? ' · free preview' : ''}</span>
              {canDispatch && target.destination === 'lms' && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(async () => {
                  const result = (await api.post<{ data: { state: string } }>(`${path}/playback`, { itemId: target.itemId, confirmed: true })).data.data;
                  setPlayback((prev) => ({ ...prev, [target.itemId]: result.state }));
                })}>{playback[target.itemId] ? 'Check playback' : 'Prepare LMS playback'}</Button>
              )}
              {playback[target.itemId] && <span className="text-neutral-600">Playback: {playback[target.itemId]}</span>}
              {canDispatch && target.destination !== 'lms' && (
                delivery ? <span className="text-neutral-600">YouTube: {delivery.state}{delivery.videoId ? ` (${delivery.videoId})` : ''}
                  {delivery.message ? ` · ${delivery.message}` : ''}</span>
                  : <YouTubeSend title={titles.get(target.itemId) ?? ''} busy={busy} onSend={(body) => act(async () => {
                    await api.post(`${path}/youtube`, { itemId: target.itemId, destination: target.destination, confirmed: true, ...body });
                    await loadDeliveries();
                    return 'Sent to YouTube. It uploads as private first.';
                  })} />
              )}
            </li>
          );
        })}
      </ul>
      {canDispatch && hasYouTube && <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadDeliveries()}>Refresh YouTube status</Button>}
    </div>
  );
}

function YouTubeSend({ title, busy, onSend }: { title: string; busy: boolean; onSend: (body: Record<string, unknown>) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [existing, setExisting] = useState('');
  const [videoTitle, setVideoTitle] = useState(title.slice(0, 100));
  const [description, setDescription] = useState('');
  const [madeForKids, setMadeForKids] = useState(false);
  if (!open) return <Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen(true)}>Send to YouTube</Button>;
  const existingValid = /^[A-Za-z0-9_-]{11}$/.test(existing.trim());
  const ready = existing.trim() ? existingValid : videoTitle.trim().length > 0;
  return (
    <div className="w-full space-y-2 rounded-md bg-neutral-50 p-3">
      <label className="block">Existing YouTube video ID (optional)
        <input value={existing} onChange={(e) => setExisting(e.target.value)} className="mt-1 block w-full rounded-md border border-neutral-300 p-1" />
      </label>
      {!existing.trim() && <>
        <label className="block">YouTube title
          <input value={videoTitle} maxLength={100} onChange={(e) => setVideoTitle(e.target.value)} className="mt-1 block w-full rounded-md border border-neutral-300 p-1" />
        </label>
        <label className="block">Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} className="mt-1 block w-full rounded-md border border-neutral-300 p-1" rows={3} />
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={madeForKids} onChange={(e) => setMadeForKids(e.target.checked)} />Made for kids</label>
      </>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !ready} onClick={() => void onSend(existing.trim()
          ? { existingVideoId: existing.trim() }
          : { metadata: { title: videoTitle.trim(), description, categoryId: '27', madeForKids } })}>Confirm and send</Button>
        <Button size="sm" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
