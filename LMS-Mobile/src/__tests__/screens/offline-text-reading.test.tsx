import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';
import { MaterialViewer } from '@/components/MaterialViewer';
import { ApiRequestError } from '@/utils/apiError';
import type { CourseItem } from '@/types/course';

const mockView = jest.fn();
jest.mock('@/services/offlineLearningNative', () => ({
  supportsOfflineLearning: true,
  offlineLearning: { view: () => mockView() },
}));
jest.mock('@/services/offlineMedia', () => ({ offlineMedia: { localUri: jest.fn().mockResolvedValue(null) } }));
jest.mock('@/services/documentsService');
jest.mock('@/services/lessonContentService', () => ({
  lessonContentService: { getReading: jest.fn(), recordPlay: jest.fn().mockResolvedValue(undefined) },
  createPlayTracker: jest.fn(() => ({ progress: jest.fn(), complete: jest.fn() })),
}));
import { lessonContentService } from '@/services/lessonContentService';
jest.mock('@/lib/api', () => ({ getAuthToken: jest.fn().mockResolvedValue('test-token') }));
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('@/components/LessonMedia', () => ({ LessonVideo: () => null, LessonAudio: () => null }));

const getReading = lessonContentService.getReading as jest.Mock;
const props = { section: { id: 's', title: 'Module 1', items: [] }, courseId: 'course', onClose: jest.fn(),
  onComplete: jest.fn().mockResolvedValue(undefined), onProgress: jest.fn(), onAssessmentSubmitted: jest.fn() };
const item = { id: 'gh-lesson', title: 'Introduction to Blockchain', type: 'text',
  url: 'https://github.com/sm-web-systems/blockchain-foundations-for-vibe-coding/blob/main/m1/lesson.md' } as CourseItem;
const webviews = () => screen.UNSAFE_queryAllByType('WebView' as never);
const offline = () => new ApiRequestError({ message: 'Unable to reach the server. Check your internet connection and try again.' });
const savedCourse = (information: string) => ({ courses: [{ deadline: Date.now() + 60_000, pending: [], pack: {
  leaseId: 'lease', contentVersion: 'v', expiresAt: 0, issuedAt: 0, serverTime: 0, progress: [],
  course: { id: 'course', title: 'BVC', sections: [{ id: 's', title: 'Module 1', items: [
    { id: 'gh-lesson', type: 'text', title: 'Introduction to Blockchain', information },
  ] }] },
} }], notice: null });

beforeEach(() => jest.clearAllMocks());

describe('a GitHub text lesson with no connection', () => {
  it('shows the copy saved on this phone instead of a WebView error page', async () => {
    getReading.mockRejectedValue(offline());
    mockView.mockResolvedValue(savedCourse('<h1>Blockchain</h1><p>A shared ledger.</p>'));
    render(<MaterialViewer {...props} item={item} />);
    await waitFor(() => expect(screen.getByText('Showing the copy saved on this phone.')).toBeTruthy());
    const [reader] = webviews();
    expect(reader.props.source.html).toContain('<h1>Blockchain</h1>');
    expect(reader.props.source.uri).toBeUndefined();
  });

  it('says how to save it when the course is not saved, and never loads the page', async () => {
    getReading.mockRejectedValue(offline());
    mockView.mockResolvedValue({ courses: [], notice: null });
    render(<MaterialViewer {...props} item={item} />);
    await waitFor(() => expect(screen.getByText(/This reading needs a connection/)).toBeTruthy());
    expect(webviews()).toHaveLength(0);
  });

  it('still falls back to the page itself when the server is reachable but has no reading', async () => {
    getReading.mockRejectedValue(new ApiRequestError({ message: 'This lesson has no reading the app can show.', status: 404 }));
    render(<MaterialViewer {...props} item={item} />);
    await waitFor(() => expect(webviews()).toHaveLength(1));
    expect(mockView).not.toHaveBeenCalled();
  });
});
