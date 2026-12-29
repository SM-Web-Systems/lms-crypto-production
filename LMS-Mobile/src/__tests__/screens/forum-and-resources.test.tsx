import { render, screen, fireEvent } from '@testing-library/react-native';
import ForumScreen from '@/app/(student)/forum';
import DocumentsScreen from '@/app/(student)/documents';
import { forumService } from '@/services/forumService';
import { courseService } from '@/services/courseService';
import { documentsService } from '@/services/documentsService';

jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Learner' } }) }));
jest.mock('@/services/forumService', () => ({
  forumService: { getTopics: jest.fn(), getPosts: jest.fn(), getTopic: jest.fn(), createTopic: jest.fn(), createPost: jest.fn() },
}));
jest.mock('@/services/courseService', () => ({ courseService: { fetchCourses: jest.fn() } }));
jest.mock('@/services/documentsService', () => ({
  documentsService: { getAll: jest.fn(), getCategories: jest.fn(), download: jest.fn() },
}));
const forum = forumService as jest.Mocked<typeof forumService>;
const docs = documentsService as jest.Mocked<typeof documentsService>;

const topic = { id: 't1', title: 'Week 1', body: 'Questions', author: { name: 'Ann' }, createdAt: '2026-12-01T00:00:00Z', postCount: 2 } as never;

beforeEach(() => {
  jest.clearAllMocks();
  (courseService.fetchCourses as jest.Mock).mockResolvedValue([]);
  forum.getTopics.mockResolvedValue([topic]);
});

describe('forum (mobile audit P2-11)', () => {
  it('says the replies failed to load, with Try again, instead of showing an empty thread', async () => {
    forum.getPosts.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([
      { id: 'p1', body: 'First reply', author: { name: 'Bo' }, createdAt: '2026-12-02T00:00:00Z' } as never,
    ]);
    render(<ForumScreen />);
    fireEvent.press(await screen.findByText('Week 1'));
    expect(await screen.findByText('offline')).toBeTruthy(); // the error's own message, with Try again
    fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findByText('First reply')).toBeTruthy();
    expect(screen.queryByText('offline')).toBeNull();
  });

  it('keeps Create topic off until both title and body are filled in', async () => {
    forum.createTopic.mockResolvedValue(undefined as never);
    render(<ForumScreen />);
    fireEvent.press(await screen.findByText('New topic'));
    fireEvent.press(screen.getByText('Create topic'));
    expect(forum.createTopic).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByPlaceholderText('Topic title'), 'Hello');
    fireEvent.press(screen.getByText('Create topic'));
    expect(forum.createTopic).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByPlaceholderText('What would you like to discuss?'), 'Body');
    fireEvent.press(screen.getByText('Create topic'));
    expect(forum.createTopic).toHaveBeenCalled();
  });
});

describe('resources (mobile audit P2-13)', () => {
  it('says so when a download cannot be opened on this phone', async () => {
    docs.getAll.mockResolvedValue({ documents: [{ id: 'd1', title: 'Syllabus', fileName: 'syllabus.pdf', category: 'General' }] } as never);
    docs.getCategories.mockResolvedValue([]);
    docs.download.mockResolvedValue(false);
    render(<DocumentsScreen />);
    fireEvent.press(await screen.findByLabelText('Download Syllabus'));
    expect(await screen.findByText(/"Syllabus" downloaded, but this phone can't open a share menu/)).toBeTruthy();
  });
});
