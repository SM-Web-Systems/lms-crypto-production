import { useRef, useState } from 'react';
import api from '../services/api';
import { getErrorMessage } from '../utils/apiError';
import { Button } from './Button';

const MIN_BYTES = 12;
const MAX_BYTES = 2 * 1024 ** 3;
const ASSET_ID = /^[0-9a-f-]{36}$/;

interface Started { assetId: string; partBytes: number }
interface Status { state: 'uploading' | 'verifying' | 'ready'; uploadedParts?: { partNumber: number; byteLength: number }[] }

type Phase =
  | { kind: 'idle' }
  | { kind: 'uploading'; percent: number }
  | { kind: 'verifying' }
  | { kind: 'ready'; assetId: string }
  | { kind: 'failed'; message: string };

const base = '/course-video-originals';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function putPart(url: string, body: Blob) {
  // Signed S3 part URL: no LMS credentials or cookies go with it.
  const response = await fetch(url, { method: 'PUT', body, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error(`Video storage refused part (${response.status})`);
}

/**
 * Uploads a private MP4 original for a GitHub course. The asset ID it returns goes into the lesson's
 * "video": { "assetId": "…" } in course.json. Interrupted uploads can resume.
 */
export default function CourseVideoOriginalUpload() {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [upload, setUpload] = useState<Started | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [copied, setCopied] = useState(false);

  async function run(chosen: File, started: Started | null) {
    try {
      let current = started;
      let done = new Set<number>();
      if (current) {
        const status = (await api.get<{ data: Status }>(`${base}/${current.assetId}`)).data.data;
        if (status.state === 'ready') { setPhase({ kind: 'ready', assetId: current.assetId }); return; }
        done = new Set((status.uploadedParts ?? []).map((part) => part.partNumber));
      } else {
        current = (await api.post<{ data: Started }>(base, { byteLength: chosen.size })).data.data;
        setUpload(current);
      }
      const { assetId, partBytes } = current;
      if (!ASSET_ID.test(assetId) || !(partBytes > 0)) throw new Error('Video storage returned an unexpected answer');
      const parts = Math.ceil(chosen.size / partBytes);
      for (let partNumber = 1; partNumber <= parts; partNumber++) {
        if (!done.has(partNumber)) {
          const signed = (await api.post<{ data: { uploadUrl: string } }>(`${base}/${assetId}/parts/${partNumber}`)).data.data;
          if (!signed.uploadUrl.startsWith('https://')) throw new Error('Video storage returned an unexpected address');
          await putPart(signed.uploadUrl, chosen.slice((partNumber - 1) * partBytes, Math.min(chosen.size, partNumber * partBytes)));
        }
        setPhase({ kind: 'uploading', percent: Math.round((partNumber / parts) * 100) });
      }
      setPhase({ kind: 'verifying' });
      let status = (await api.post<{ data: Status }>(`${base}/${assetId}/complete`)).data.data;
      for (let tries = 0; status.state !== 'ready' && tries < 60; tries++) {
        await wait(5000);
        status = (await api.post<{ data: Status }>(`${base}/${assetId}/complete`)).data.data;
      }
      if (status.state !== 'ready') throw new Error('The video is still being checked. Try again in a minute to finish.');
      setPhase({ kind: 'ready', assetId });
    } catch (error) {
      setPhase({ kind: 'failed', message: getErrorMessage(error, 'The upload stopped. Try again to resume it.') });
    }
  }

  function choose(chosen: File | undefined) {
    setCopied(false);
    setUpload(null);
    if (!chosen) { setFile(null); setPhase({ kind: 'idle' }); return; }
    if (chosen.type && chosen.type !== 'video/mp4') {
      setFile(null);
      setPhase({ kind: 'failed', message: 'Choose an MP4 video.' });
      return;
    }
    if (chosen.size < MIN_BYTES || chosen.size > MAX_BYTES) {
      setFile(null);
      setPhase({ kind: 'failed', message: 'Choose an MP4 video of up to 2 GB.' });
      return;
    }
    setFile(chosen);
    setPhase({ kind: 'idle' });
  }

  const busy = phase.kind === 'uploading' || phase.kind === 'verifying';
  const snippet = phase.kind === 'ready' ? `"video": { "assetId": "${phase.assetId}" }` : '';

  return (
    <section className="space-y-3 rounded-lg border border-neutral-200 p-4" aria-labelledby="video-original-heading">
      <div>
        <h3 id="video-original-heading" className="font-semibold text-neutral-900">Upload a video for a lesson</h3>
        <p className="text-sm text-neutral-600">
          Videos are stored privately. After the upload, copy the video line into the lesson in your repository’s
          course.json, then import the course again.
        </p>
      </div>
      <input ref={input} type="file" accept="video/mp4" disabled={busy} aria-label="MP4 video file"
        onChange={(event) => choose(event.target.files?.[0])} className="block text-sm" />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!file || busy || phase.kind === 'ready'} onClick={() => file && void run(file, upload)}>
          {upload && phase.kind === 'failed' ? 'Resume upload' : 'Upload video'}
        </Button>
      </div>
      {phase.kind === 'uploading' && (
        <div role="status" className="space-y-1">
          <p className="text-sm text-neutral-700">Uploading… {phase.percent}%</p>
          <progress className="w-full" max={100} value={phase.percent} aria-label="Upload progress" />
        </div>
      )}
      {phase.kind === 'verifying' && <p role="status" className="text-sm text-neutral-700">Checking the uploaded video…</p>}
      {phase.kind === 'failed' && <p role="alert" className="text-sm text-red-700">{phase.message}</p>}
      {phase.kind === 'ready' && (
        <div role="status" className="space-y-2 rounded-md bg-green-50 p-3 text-sm text-green-900">
          <p>Video uploaded. Add this line to the lesson in course.json:</p>
          <code className="block break-all rounded bg-white px-2 py-1 font-mono text-xs text-neutral-900">{snippet}</code>
          <Button size="sm" variant="outline" onClick={() => {
            void navigator.clipboard?.writeText(snippet).then(() => setCopied(true), () => setCopied(false));
          }}>{copied ? 'Copied' : 'Copy line'}</Button>
        </div>
      )}
    </section>
  );
}
