import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { Linking } from 'react-native';
import { supportService } from '@/services/supportService';
import * as DocumentPicker from 'expo-document-picker';
import HelpLayout from '@/app/help/_layout';
import HelpCentre from '@/app/help/index';
import HelpArticle from '@/app/help/articles/[slug]';
import NewTicket from '@/app/help/new';
import MyTickets from '@/app/help/tickets/index';
import Ticket from '@/app/help/tickets/[id]';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import api, { getAuthToken } from '@/lib/api';

jest.unmock('expo-router');
jest.mock('react-native-css-interop', () => {
  const { createElement } = jest.requireActual('react');
  return { cssInterop: jest.fn(), createElement, createInteropElement: createElement };
});
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: mockUser, isLoading: false }) }));
jest.mock('@/services/courseService', () => ({
  courseService: { fetchCourses: async () => [{ id: 'course-123', title: 'Blockchain basics' }] },
}));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), defaults: { baseURL: 'http://127.0.0.1:3001/api/v1' } },
  getAuthToken: jest.fn(),
  reportUnauthorized: jest.fn(),
}));
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  downloadAsync: jest.fn(),
  deleteAsync: jest.fn().mockResolvedValue(undefined),
}));

const learner = { id: 'student-1', workspaces: ['student'], permissions: ['course.view', 'support.create', 'support.view_own'] };
let mockUser: typeof learner | null;
const category = {
  id: 'course-category', slug: 'course-content', name: 'Course content',
  subcategories: ['Lesson unclear'], requiresCourse: true,
};
const login = {
  id: 'login-category', slug: 'access-login', name: 'Access and login',
  subcategories: ["Can't sign in"], requiresCourse: false,
};
const article = {
  id: 'article-1', slug: 'find-lesson', title: 'Find a lesson', categoryId: category.id, categorySlug: category.slug,
};
const ticket = {
  id: 'ticket-1', number: 12, subject: 'A missing lesson', status: 'resolved', rating: null,
  updatedAt: '2026-12-11T12:00:00.000Z', actions: { reply: true, rate: true },
};
const publicHeaders = { Authorization: false };
const success = (data: unknown) => ({ data: { success: true, data } });
const get = jest.mocked(api.get);
const post = jest.mocked(api.post);
const put = jest.mocked(api.put);
const patch = jest.mocked(api.patch);
let reply: string | undefined;

beforeEach(() => {
  mockUser = learner;
  reply = undefined;
  get.mockReset().mockImplementation(async (path, options) => {
    if (path === '/help/contact') return success({ signedOutUrl: null, accessLoginEnabled: false });
    if (path === '/help/categories') return success([category, login]);
    if (path === '/help/articles/find-lesson') return success({ ...article, bodyHtml: '<p>Open the Course tab.</p>' });
    if (path === '/support/tickets') {
      const before = (options?.params as { before?: number } | undefined)?.before;
      return success(before
        ? { tickets: [{ ...ticket, id: 'previous', number: 11, subject: 'Older ticket' }], nextBefore: null }
        : { tickets: [ticket], nextBefore: 12 });
    }
    if (path === '/support/tickets/ticket-1') return success({
      ...ticket,
      ...(reply ? { status: 'open', actions: { reply: true, rate: false } } : {}),
      messages: [
        { id: 'public', body: 'Please check again.', author: 'staff', internal: false, createdAt: ticket.updatedAt },
        { id: 'private', body: 'Internal-only fixture', author: 'staff', internal: true, createdAt: ticket.updatedAt },
        ...(reply ? [{ id: 'reply', body: reply, author: 'requester', internal: false, createdAt: ticket.updatedAt }] : []),
      ],
    });
    throw new Error(`Unexpected GET ${path}`);
  });
  post.mockReset().mockImplementation(async (path, payload) => {
    if (path === '/help/articles/search') return success([article]);
    if (path === '/help/sessions') return success({ id: 'help-visit-1' });
    if (path === '/help/articles/find-lesson/vote') return success({ helpful: (payload as { helpful: boolean }).helpful });
    if (path === '/support/tickets') return success({ id: ticket.id, number: ticket.number });
    if (path === '/support/tickets/ticket-1/replies') {
      reply = (payload as { body: string }).body;
      return success({ id: 'reply' });
    }
    throw new Error(`Unexpected POST ${path}`);
  });
  put.mockReset().mockResolvedValue({ status: 204 });
  jest.mocked(DocumentPicker.getDocumentAsync).mockReset();
});

function renderSupport(initialUrl: string) {
  return renderRouter({
    'help/_layout': HelpLayout,
    'help/index': HelpCentre,
    'help/articles/[slug]': HelpArticle,
    'help/new': NewTicket,
    'help/tickets/index': MyTickets,
    'help/tickets/[id]': Ticket,
  }, { initialUrl });
}

const button = (name: string) => screen.getByRole('button', { name });
const findButton = (name: string) => screen.findByRole('button', { name });

it('uses private suggestions and submits a requester ticket with the same session and authorized course', async () => {
  const app = renderSupport('/help/articles/find-lesson?courseId=course-123');
  fireEvent.press(await findButton('No'));
  fireEvent.press(await findButton('Contact support'));
  expect(app.getPathname()).toBe('/help/new');
  expect(app.getSearchParams()).toMatchObject({ courseId: 'course-123', articleSlug: 'find-lesson', categoryId: category.id });
  fireEvent.press(await findButton('Lesson unclear'));
  fireEvent.press(await findButton('I still need help'));
  const course = await findButton('Blockchain basics');
  expect(course.props.accessibilityState.selected).toBe(true);
  fireEvent.changeText(screen.getByLabelText('Subject'), 'A missing lesson');
  fireEvent.changeText(screen.getByLabelText('Describe the issue'), 'Can you help?');
  fireEvent.changeText(screen.getByLabelText('Lesson or quiz'), 'Intro');
  fireEvent.press(button('Submit ticket'));

  await screen.findByText('Please check again.');
  expect(app.getPathname()).toBe('/help/tickets/ticket-1');
  expect(post).toHaveBeenCalledWith('/help/articles/search', {
    q: 'Lesson unclear', category: 'course-content', limit: 3, helpSessionId: 'help-visit-1',
  }, { headers: publicHeaders });
  expect(post).toHaveBeenCalledWith('/support/tickets', {
    channel: 'mobile', categoryId: 'course-category', subcategory: 'Lesson unclear', subject: 'A missing lesson',
    body: 'Can you help?', courseId: 'course-123', helpSessionId: 'help-visit-1', context: { lessonOrQuiz: 'Intro' },
  });
  expect(post.mock.calls.filter(([url]) => url === '/help/sessions')).toHaveLength(1);
}, 20_000);

it('stops intake when a suggested article solves the issue', async () => {
  renderSupport('/help/new?categoryId=course-category');
  fireEvent.press(await findButton('Lesson unclear'));
  fireEvent.press(await findButton('Find a lesson'));
  fireEvent.press(await findButton('Yes'));
  fireEvent.press(await findButton('Return to support form'));
  expect(await screen.findByText('Glad you found an answer.')).toBeTruthy();
  expect(screen.queryByText('I still need help')).toBeNull();
  expect(screen.queryByText('Submit ticket')).toBeNull();
  expect(post).toHaveBeenCalledWith('/help/articles/find-lesson/vote',
    { helpful: true, helpSessionId: 'help-visit-1' }, { headers: publicHeaders });
});

it('loads older own tickets and refreshes the visible thread after a requester reply', async () => {
  renderSupport('/help/tickets');
  fireEvent.press(await findButton('Load more tickets'));
  expect(await screen.findByText('Older ticket')).toBeTruthy();
  fireEvent.press(screen.getByText(ticket.subject));
  expect(await screen.findByText('Please check again.')).toBeTruthy();
  expect(screen.queryByText('Internal-only fixture')).toBeNull();
  fireEvent.changeText(screen.getByLabelText('Reply'), 'It works now.');
  fireEvent.press(button('Send reply'));
  expect(await screen.findByText('It works now.')).toBeTruthy();
  expect(screen.queryByText('Rate your support')).toBeNull();
  expect(get).toHaveBeenCalledWith('/support/tickets', { params: { view: 'own', before: 12 } });
  expect(post).toHaveBeenCalledWith('/support/tickets/ticket-1/replies', { body: 'It works now.' }, { params: { view: 'own' } });
  expect(post.mock.calls.some(([url]) => url === '/help/sessions')).toBe(false);
});

it('saves a rating on the resolved ticket without clearing a draft reply', async () => {
  renderSupport('/help/tickets/ticket-1?rate=1');
  expect(await screen.findByText('Rate your support')).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('Reply'), 'Unsaved reply');
  fireEvent.press(button('4 out of 5'));
  fireEvent.press(button('Save rating'));
  await waitFor(() => expect(put).toHaveBeenCalledWith('/support/tickets/ticket-1/rating', { score: 4 }));
  expect(await screen.findByText('Saved rating 4 out of 5')).toBeTruthy();
  expect(screen.getByLabelText('Reply').props.value).toBe('Unsaved reply');
});

it('blocks direct private routes for a signed-out visitor', () => {
  mockUser = null;
  renderSupport('/help/tickets/ticket-1?rate=1');
  expect(screen.getByText('Sign in as a learner to use this support feature.')).toBeTruthy();
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it('keeps access and login intake unavailable and rejects an oversized attachment in an enabled category', async () => {
  renderSupport('/help/new?categoryId=login-category');
  expect(await screen.findByText(/Access and login ticket intake is currently unavailable/)).toBeTruthy();
  expect(screen.queryByText("Can't sign in")).toBeNull();
  fireEvent.press(button('Course content'));
  fireEvent.press(button('Lesson unclear'));
  fireEvent.press(await findButton('I still need help'));
  jest.mocked(DocumentPicker.getDocumentAsync).mockResolvedValue({ canceled: false, assets: [
    { uri: 'file:///synthetic.pdf', name: 'synthetic.pdf', lastModified: 0, mimeType: 'application/pdf', size: 5 * 1024 * 1024 + 1 },
  ] });
  fireEvent.press(button('Choose attachment'));
  expect(await screen.findByText('Choose a file no larger than 5 MB.')).toBeTruthy();
});


it('offers the approved signed-out contact without opening requester intake', async () => {
  mockUser = null;
  const fallback = get.getMockImplementation()!;
  get.mockImplementation(async (path, options) => path === '/help/contact'
    ? success({ signedOutUrl: 'https://support.example.test/contact', accessLoginEnabled: true })
    : fallback(path, options));
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  try {
    const app = renderSupport('/help');
    fireEvent.press(await findButton('Contact support'));
    expect(open).toHaveBeenCalledWith('https://support.example.test/contact');
    expect(app.getPathname()).toBe('/help');
    expect(screen.queryByText('My tickets')).toBeNull();
  } finally {
    open.mockRestore();
  }
});

it('encodes a native attachment and ticket context as multipart', async () => {
  const append = jest.spyOn(FormData.prototype, 'append');
  try {
    await supportService.createTicket({
      categoryId: category.id, subcategory: 'Lesson unclear', subject: 'Help', body: 'A missing lesson',
      courseId: 'course-123', helpSessionId: 'help-visit-1', context: { lessonOrQuiz: 'Intro' },
    }, { uri: 'file:///synthetic.pdf', name: 'synthetic.pdf', type: 'application/pdf' });
    expect(append).toHaveBeenCalledWith('channel', 'mobile');
    expect(append).toHaveBeenCalledWith('context', '{"lessonOrQuiz":"Intro"}');
    expect(append).toHaveBeenCalledWith('attachment', {
      uri: 'file:///synthetic.pdf', name: 'synthetic.pdf', type: 'application/pdf',
    });
    expect(post).toHaveBeenCalledWith('/support/tickets', expect.any(FormData));
  } finally {
    append.mockRestore();
  }
});


it('downloads only the requester attachment and clears the local copy after sharing', async () => {
  const credential = jest.mocked(getAuthToken);
  credential.mockReset().mockResolvedValue('synthetic-learner-token');
  jest.mocked(FileSystem.downloadAsync).mockResolvedValue({ status: 200, uri: 'file:///cache/support-msg-evidence.pdf' } as never);
  jest.mocked(Sharing.shareAsync).mockClear();
  jest.mocked(FileSystem.deleteAsync).mockClear();

  await supportService.downloadAttachment('ticket-1', 'msg', 'evidence.pdf');

  expect(FileSystem.downloadAsync).toHaveBeenLastCalledWith(
    'http://127.0.0.1:3001/api/v1/support/tickets/ticket-1/attachments/msg?view=own',
    'file:///cache/support-msg-evidence.pdf',
    { headers: { Authorization: 'Bearer synthetic-learner-token' } },
  );
  expect(Sharing.shareAsync).toHaveBeenCalledWith('file:///cache/support-msg-evidence.pdf', {
    dialogTitle: 'Save support attachment',
  });
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith('file:///cache/support-msg-evidence.pdf', { idempotent: true });
});

it('discards the downloaded attachment if the requester session changes', async () => {
  jest.mocked(getAuthToken).mockReset().mockResolvedValueOnce('synthetic-learner-token').mockResolvedValueOnce(null);
  jest.mocked(FileSystem.downloadAsync).mockResolvedValue({ status: 200, uri: 'file:///cache/support-msg-evidence.pdf' } as never);
  jest.mocked(Sharing.shareAsync).mockClear();
  jest.mocked(FileSystem.deleteAsync).mockClear();

  await expect(supportService.downloadAttachment('ticket-1', 'msg', 'evidence.pdf'))
    .rejects.toThrow('Sign in again to download this attachment.');
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith('file:///cache/support-msg-evidence.pdf', { idempotent: true });
});

it('lets the requester mark an open ticket solved and refreshes it', async () => {
  let solved = false;
  get.mockImplementation(async path => {
    if (path === '/support/tickets/ticket-1') return success({
      ...ticket, status: solved ? 'resolved' : 'in_progress',
      actions: { reply: true, rate: solved, status: solved ? ['closed'] : ['resolved'] }, messages: [],
    });
    return success({});
  });
  patch.mockReset().mockImplementation(async () => { solved = true; return success({}); });
  renderSupport('/help/tickets/ticket-1');
  fireEvent.press(await findButton('Mark as solved'));
  await waitFor(() => expect(patch).toHaveBeenCalledWith(
    '/support/tickets/ticket-1/status', { status: 'resolved' }, { params: { view: 'own' } }));
  expect(await findButton('Close ticket')).toBeTruthy();
  expect(screen.getByText('Rate your support')).toBeTruthy();
});
