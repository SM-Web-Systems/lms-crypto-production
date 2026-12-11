import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import SignInScreen from '@/app/(auth)/sign-in';
import HelpLayout from '@/app/help/_layout';
import HelpCentreScreen from '@/app/help/index';
import HelpArticleScreen from '@/app/help/articles/[slug]';
import api from '@/lib/api';

jest.unmock('expo-router');
jest.mock('react-native-css-interop', () => {
  const { createElement } = jest.requireActual('react');
  return { cssInterop: jest.fn(), createElement, createInteropElement: createElement };
});
jest.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: null, login: jest.fn(), loginWithAmma: jest.fn() }),
}));
jest.mock('@/services/ammaWalletService', () => ({}));
jest.mock('@/utils/webHandoff', () => ({}));
jest.mock('@/lib/api', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));

const courses = { id: 'category-1', slug: 'course-content', name: 'Course content', requiresCourse: true, subcategories: [] };
const lessons = { id: 'article-1', slug: 'lessons', title: 'Find my lessons', categoryId: courses.id, categorySlug: courses.slug };
const quizzes = { ...lessons, id: 'article-2', slug: 'quizzes', title: 'Find my quizzes' };
const bodyHtml = '<ol><li>Open the <strong>Course</strong> tab.</li></ol>';
const get = jest.mocked(api.get);
const post = jest.mocked(api.post);
const response = (data: unknown) => ({ data: { success: true, data } });
const publicHeaders = { Authorization: false };

let failSearch: boolean;
let failArticle: boolean;
let failSession: boolean;

beforeEach(() => {
  failSearch = false;
  failArticle = false;
  failSession = false;
  get.mockReset().mockImplementation(async (path) => {
    if (path === '/help/contact') return response({ signedOutUrl: null, accessLoginEnabled: false });
    if (path === '/help/categories') return response([courses]);
    if (failArticle) throw new Error('Could not read article.');
    const article = [lessons, quizzes].find(item => path === `/help/articles/${item.slug}`);
    if (!article) throw new Error(`Unexpected GET ${path}`);
    return response({ ...article, bodyHtml });
  });
  post.mockReset().mockImplementation(async (path, payload) => {
    if (path === '/help/articles/search') {
      if (failSearch) throw new Error('Help search is unavailable.');
      return response((payload as { q?: string } | undefined)?.q ? [] : [lessons, quizzes]);
    }
    if (path === '/help/sessions') {
      if (failSession) throw new Error('Session creation is unavailable.');
      return response({ id: 'opaque-session' });
    }
    if (/^\/help\/articles\/(lessons|quizzes)\/vote$/.test(path)) return response({ helpful: (payload as { helpful: boolean }).helpful });
    throw new Error(`Unexpected POST ${path}`);
  });
});

function renderHelp(initialUrl: string) {
  return renderRouter({
    '(auth)/sign-in': SignInScreen,
    'help/_layout': HelpLayout,
    'help/index': HelpCentreScreen,
    'help/articles/[slug]': HelpArticleScreen,
  }, { initialUrl });
}

it('opens public Help from the actual sign-in screen and returns to sign-in', async () => {
  const app = renderHelp('/sign-in');
  fireEvent.press(screen.getByRole('button', { name: 'Help Centre' }));
  expect(app.getPathname()).toBe('/help');
  expect(await screen.findByRole('link', { name: lessons.title })).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(app.getPathname()).toBe('/sign-in');
}, 15_000);

it('keeps course context on article navigation and renders the article', async () => {
  const courseVisit = renderHelp('/help?courseId=course-123');
  fireEvent.press(await screen.findByRole('link', { name: lessons.title }));
  expect(courseVisit.getPathname()).toBe('/help/articles/lessons');
  expect(courseVisit.getSearchParams()).toMatchObject({ courseId: 'course-123' });
  expect(await screen.findByRole('header', { name: lessons.title })).toBeTruthy();
  const reader = screen.UNSAFE_getByType('WebView' as never);
  expect(reader.props.javaScriptEnabled).toBe(false);
  expect(reader.props.source.html).toContain(bodyHtml);
});

it('shows loading, empty results and a retryable error for the selected search', async () => {
  renderHelp('/help');
  expect(screen.getByText('Loading articles…')).toBeTruthy();
  await screen.findByText(lessons.title);
  fireEvent.press(await screen.findByRole('button', { name: courses.name }));
  await waitFor(() => expect(post).toHaveBeenLastCalledWith('/help/articles/search',
    { q: undefined, category: courses.slug, helpSessionId: 'opaque-session' }, { headers: publicHeaders }));

  failSearch = true;
  await screen.findByText(lessons.title);
  fireEvent.changeText(screen.getByLabelText('Search help articles'), '  something missing  ');
  fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  expect(await screen.findByText('Help search is unavailable.')).toBeTruthy();
  expect(screen.queryByText(lessons.title)).toBeNull();
  failSearch = false;
  fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No articles found')).toBeTruthy();
  expect(post).toHaveBeenLastCalledWith('/help/articles/search',
    { q: 'something missing', category: courses.slug, helpSessionId: 'opaque-session' }, { headers: publicHeaders });
});

it('reuses one anonymous session across article votes and leaves contact inactive', async () => {
  renderHelp('/help');
  fireEvent.press(await screen.findByRole('link', { name: lessons.title }));
  fireEvent.press(await screen.findByRole('button', { name: 'No' }));
  const contact = await screen.findByRole('button', { name: 'Contact support' });
  expect(contact.props.accessibilityState.disabled).toBe(true);

  fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  fireEvent.press(await screen.findByRole('link', { name: quizzes.title }));
  fireEvent.press(await screen.findByRole('button', { name: 'Yes' }));
  expect(await screen.findByText('Thanks for your feedback.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Contact support' })).toBeNull();

  fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  fireEvent.press(await screen.findByRole('link', { name: lessons.title }));
  expect(await screen.findByText('Thanks for your feedback.')).toBeTruthy();
  expect(post.mock.calls.filter(([path]) => path !== '/help/articles/search')).toEqual([
    ['/help/sessions', undefined, { headers: publicHeaders }],
    ['/help/articles/lessons/vote', { helpful: false, helpSessionId: 'opaque-session' }, { headers: publicHeaders }],
    ['/help/articles/quizzes/vote', { helpful: true, helpSessionId: 'opaque-session' }, { headers: publicHeaders }],
  ]);
});

it('opens a signed-out article deep link and recovers article and session requests independently', async () => {
  failArticle = true;
  failSession = true;
  const app = renderHelp('/help/articles/lessons?courseId=course-123');
  expect(await screen.findByText('Could not read article.')).toBeTruthy();
  failArticle = false;
  fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  fireEvent.press(await screen.findByRole('button', { name: 'Yes' }));
  expect(await screen.findByText('Session creation is unavailable.')).toBeTruthy();
  failSession = false;
  fireEvent.press(screen.getByRole('button', { name: 'Yes' }));
  expect(await screen.findByText('Thanks for your feedback.')).toBeTruthy();
  expect(post).toHaveBeenLastCalledWith(
    '/help/articles/lessons/vote', { helpful: true, helpSessionId: 'opaque-session' }, { headers: publicHeaders },
  );
  fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(app.getPathname()).toBe('/help');
  expect(app.getSearchParams()).toMatchObject({ courseId: 'course-123' });
  await screen.findByText(lessons.title);
  expect(post.mock.calls.filter(([path]) => path === '/help/sessions')).toHaveLength(3);
});
