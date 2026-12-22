import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CourseVideoOriginalUpload from '../../components/CourseVideoOriginalUpload';
import api from '../../services/api';

vi.mock('../../services/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
const assetId = '44444444-4444-4444-8444-444444444444';

afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

describe('CourseVideoOriginalUpload', () => {
  it('uploads each part to its signed URL without credentials and shows the course.json line', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url === '/course-video-originals') return Promise.resolve({ data: { data: { assetId, partBytes: 10 } } });
      if (url.includes('/parts/')) return Promise.resolve({ data: { data: { uploadUrl: `https://bucket.s3.amazonaws.com/${url}` } } });
      return Promise.resolve({ data: { data: { assetId, state: 'ready' } } });
    });
    render(<CourseVideoOriginalUpload />);
    const file = new File([new Uint8Array(25)], 'clip.mp4', { type: 'video/mp4' });
    fireEvent.change(screen.getByLabelText('MP4 video file'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload video' }));
    expect(await screen.findByText(`"video": { "assetId": "${assetId}" }`)).toBeVisible();
    expect(api.post).toHaveBeenCalledWith('/course-video-originals', { byteLength: 25 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'PUT', credentials: 'omit' });
    expect(api.post).toHaveBeenCalledWith(`/course-video-originals/${assetId}/complete`);
  });

  it('resumes after a failed part by uploading only the missing parts', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 500 }).mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url === '/course-video-originals') return Promise.resolve({ data: { data: { assetId, partBytes: 10 } } });
      if (url.includes('/parts/')) return Promise.resolve({ data: { data: { uploadUrl: 'https://bucket.s3.amazonaws.com/p' } } });
      return Promise.resolve({ data: { data: { assetId, state: 'ready' } } });
    });
    vi.mocked(api.get).mockResolvedValue({ data: { data: { state: 'uploading', uploadedParts: [{ partNumber: 2, byteLength: 10 }] } } });
    render(<CourseVideoOriginalUpload />);
    fireEvent.change(screen.getByLabelText('MP4 video file'), { target: { files: [new File([new Uint8Array(25)], 'c.mp4', { type: 'video/mp4' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload video' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume upload' }));
    await screen.findByText(/Video uploaded/);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(`/course-video-originals/${assetId}`));
    expect(fetchMock).toHaveBeenCalledTimes(3); // failed part 1, then parts 1 and 3 (part 2 was already stored)
  });

  it('refuses files that are not MP4', () => {
    render(<CourseVideoOriginalUpload />);
    fireEvent.change(screen.getByLabelText('MP4 video file'), { target: { files: [new File(['x'], 'a.mov', { type: 'video/quicktime' })] } });
    expect(screen.getByRole('alert')).toHaveTextContent('Choose an MP4 video.');
  });
});
