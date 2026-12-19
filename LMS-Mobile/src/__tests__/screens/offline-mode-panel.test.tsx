import {fireEvent, render, screen, waitFor} from '@testing-library/react-native';
import {OfflineLearningPanel} from '@/components/OfflineLearningPanel';
import type {SavedCourse} from '@/services/offlineLearning';

const mockDownload = jest.fn();
const mockView = jest.fn();
const mockRetain = jest.fn();
const mockLocalUri = jest.fn();
let mockRevision = 1;
const mockListeners = new Set<() => void>();
const mockSync = jest.fn();
jest.mock('@/services/offlineLearningNative', () => ({
  supportsOfflineLearning: true,
  offlineLearning: {
    getSnapshot: () => mockRevision,
    subscribe: (listener: () => void) => { mockListeners.add(listener); return () => mockListeners.delete(listener); },
    view: () => mockView(), download: (...args: unknown[]) => mockDownload(...args), queue: jest.fn(), sync: () => mockSync(),
  },
}));
jest.mock('@/services/offlineMedia', () => ({
  formatBytes: (bytes: number) => `${bytes} B`,
  offlineMedia: {totalBytes: async () => 2048, retain: (...a: unknown[]) => mockRetain(...a), localUri: (...a: unknown[]) => mockLocalUri(...a)},
}));
jest.mock('@/components/LessonMedia', () => {
  const {Text} = jest.requireActual('react-native');
  return {LessonVideo: ({url}: {url: string}) => <Text>{`video-player ${url}`}</Text>, LessonAudio: () => null};
});

const now = Date.now();
const saved: SavedCourse = {deadline: now + 60_000, pending: [], pack: {
  leaseId: 'lease', contentVersion: 'v', expiresAt: now + 60_000, issuedAt: now, serverTime: now, progress: [],
  course: {id: 'course', title: 'Offline course', sections: [{id: 's', title: 'S', items: [
    {id: 'vid', type: 'video', title: 'Intro', fileUrl: 'https://cdn.example/v.mp4', youtubeId: 'SyK8hJVq3_Q'},
  ]}]},
}};

beforeEach(async () => {
  await jest.requireMock('@react-native-async-storage/async-storage').clear();
  mockDownload.mockReset().mockResolvedValue(undefined);
  mockView.mockReset().mockResolvedValue({courses: [saved], notice: null});
});

it('saves text only in Online mode and the whole course with media in Offline mode', async () => {
  render(<OfflineLearningPanel courseId="course" />);
  fireEvent.press(screen.getByText('Save text lessons for offline use'));
  await waitFor(() => expect(mockDownload).toHaveBeenCalledWith('course', expect.objectContaining({withMedia: false})));
  await waitFor(() => expect(screen.getByText('Close saved lessons')).toBeTruthy());
  fireEvent.press(screen.getByText('Offline mode'));
  await waitFor(() => expect(screen.getByText('Save course for offline use (with videos and audio)')).toBeTruthy());
  fireEvent.press(screen.getByText('Save course for offline use (with videos and audio)'));
  await waitFor(() => expect(mockDownload).toHaveBeenLastCalledWith('course', expect.objectContaining({withMedia: true})));
  // The buttons are disabled while the save finishes; switching back to Online mode frees the saved files.
  await waitFor(() => {
    fireEvent.press(screen.getByText('Online mode'));
    expect(mockRetain).toHaveBeenCalledWith([]);
  });
  await waitFor(() => expect(screen.getByText('Save text lessons for offline use')).toBeTruthy());
});

it('plays a saved video from the phone, or points to YouTube when it was not saved', async () => {
  mockLocalUri.mockResolvedValueOnce('file:///docs/lms-offline-media/x/y.mp4');
  render(<OfflineLearningPanel />);
  fireEvent.press(screen.getByText('Open saved lessons'));
  await waitFor(() => expect(screen.getByText('Video: Intro')).toBeTruthy());
  fireEvent.press(screen.getByText('Video: Intro'));
  await waitFor(() => expect(screen.getByText('video-player file:///docs/lms-offline-media/x/y.mp4')).toBeTruthy());
  fireEvent.press(screen.getByText('Back to saved courses'));
  mockLocalUri.mockResolvedValueOnce(null);
  fireEvent.press(screen.getByText('Video: Intro'));
  await waitFor(() => expect(screen.getByText('Watch on YouTube')).toBeTruthy());
});

it('clears a stale "Unable to reach the server" message once saved lessons sync again', async () => {
  const {act} = jest.requireActual('@testing-library/react-native');
  mockSync.mockReset().mockRejectedValueOnce(new Error('Unable to reach the server. Check your internet connection and try again.'));
  render(<OfflineLearningPanel />);
  fireEvent.press(screen.getByText('Open saved lessons'));
  fireEvent.press(screen.getByText('Sync saved lessons'));
  await waitFor(() => expect(screen.getByText(/Unable to reach the server/)).toBeTruthy());
  // The connection is back and a background sync updated the saved lessons.
  await act(async () => { mockRevision += 1; mockListeners.forEach(listener => listener()); });
  await waitFor(() => expect(screen.queryByText(/Unable to reach the server/)).toBeNull());
});

it('keeps a saved lesson playing while the list reloads on its 30-second check', async () => {
  jest.useFakeTimers();
  try {
    const {act} = jest.requireActual('@testing-library/react-native');
    mockLocalUri.mockResolvedValue('file:///docs/lms-offline-media/x/y.mp4');
    render(<OfflineLearningPanel />);
    fireEvent.press(screen.getByText('Open saved lessons'));
    await waitFor(() => expect(screen.getByText('Video: Intro')).toBeTruthy());
    fireEvent.press(screen.getByText('Video: Intro'));
    await waitFor(() => expect(screen.getByText('video-player file:///docs/lms-offline-media/x/y.mp4')).toBeTruthy());
    const calls = mockView.mock.calls.length;
    // Hold the reload open so the panel is mid-reload when we check it.
    let finish: (value: unknown) => void = () => undefined;
    mockView.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(mockView.mock.calls.length).toBe(calls + 1);
    expect(screen.queryByText('Checking saved lessons…')).toBeNull();
    expect(screen.getByText('video-player file:///docs/lms-offline-media/x/y.mp4')).toBeTruthy();
    await act(async () => { finish({courses: [saved], notice: null}); });
    expect(screen.getByText('video-player file:///docs/lms-offline-media/x/y.mp4')).toBeTruthy();
  } finally {
    mockLocalUri.mockReset();
    jest.useRealTimers();
  }
});
