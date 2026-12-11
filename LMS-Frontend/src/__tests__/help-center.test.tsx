import { Suspense } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminHelpArticle, HelpArticleInput } from '../services/helpService';
import type { User } from '../types/api';

const mocks = vi.hoisted(() => ({
  user: null as User | null, get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(),
  courses: vi.fn(), completions: vi.fn(),
}));
vi.mock('../context/useAuth', () => ({
  useAuth: () => ({
    user: mocks.user, isAuthenticated: Boolean(mocks.user), isLoading: false, login: vi.fn(), logout: vi.fn(),
  }),
}));
vi.mock('../services/api', () => ({
  default: { get: mocks.get, post: mocks.post, patch: mocks.patch, delete: mocks.delete },
  onUnauthorized: () => () => {}, setTokenGetter: vi.fn(),
}));
vi.mock('../services/messageService', () => ({ messageService: { getUnreadCount: vi.fn().mockResolvedValue(0) } }));
vi.mock('../services/courseService', () => ({ courseService: { fetchCourses: mocks.courses } }));
vi.mock('../services/courseCompletionService', () => ({ courseCompletionService: { getLessonCompletions: mocks.completions } }));
vi.mock('../components/GlobalSearchBar', () => ({ default: () => null }));
vi.mock('../components/NotificationBell', () => ({ default: () => null }));

import { AppRoutes } from '../App';
import Layout from '../components/Layout';
import StudentCourse from '../pages/StudentCourse';

const category = { id: 'access', slug: 'access-login', name: 'Access and login', requiresCourse: false, subcategories: [] };
const article = { id: 'first', slug: 'cannot-sign-in', title: "I can't sign in", categoryId: category.id, categorySlug: category.slug };
const articleApi = '/help/articles/cannot-sign-in';
const editorApi = '/help/admin/articles';
const sessionId = 'help-session-test';
const seeded: AdminHelpArticle = {
  ...article, bodyMd: 'Sign in with AmmaWallet.', keywords: '', audience: 'public', published: true,
  views: 12, helpfulYes: 9, helpfulNo: 11, voteCount: 20, helpfulRate: 0.45, needsReview: true,
};
const healthy: AdminHelpArticle = { ...seeded, id: 'second', slug: 'reset-password', title: 'Reset password', helpfulRate: 0.5, needsReview: false };
const wrap = <T,>(data: T) => ({ data: { success: true, data } });

function admin(permissions: string[]): User {
  return { id: 'admin', name: 'Admin user', email: 'admin@example.invalid', role: 'admin', workspaces: ['admin'],
    defaultWorkspace: 'admin', walletAddress: null, permissions } as User;
}

function CurrentRoute() {
  const { pathname, search } = useLocation();
  return <span hidden data-testid="help-test-path">{pathname}{search}</span>;
}

function routes(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <CurrentRoute />
      <Suspense fallback={<p>Loading page…</p>}><AppRoutes /></Suspense>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user = null;
  mocks.get.mockImplementation(async (url: string) => {
    if (url === '/help/contact') return wrap({ signedOutUrl: null, accessLoginEnabled: false });
    if (url === '/help/categories') return wrap([category]);
    if (url === articleApi) return wrap({ ...article, bodyHtml: '<p>Sign in with <em>AmmaWallet</em>.</p><script>ignored</script>' });
    if (url === editorApi) return wrap([seeded, healthy]);
    throw new Error(`Unexpected GET ${url}`);
  });
  mocks.post.mockImplementation(async (url: string, input: HelpArticleInput | { helpful: boolean }) => {
    if (url === '/help/sessions') return wrap({ id: sessionId });
    if (url === '/help/articles/search') return wrap([article]);
    if (url === `${articleApi}/vote` && 'helpful' in input) return wrap({ helpful: input.helpful });
    if (url === editorApi) return wrap({ ...seeded, ...input, id: 'new' });
    throw new Error(`Unexpected POST ${url}`);
  });
  mocks.patch.mockImplementation(async (_url: string, input: HelpArticleInput) => wrap({ ...seeded, ...input, id: 'new' }));
  mocks.delete.mockResolvedValue({});
});

describe('Public Help Centre', () => {
  it('opens from sign-in, searches by topic, renders a sanitized article and saves a negative vote without enabling contact', async () => {
    routes('/login');
    const visitor = userEvent.setup();
    const signInHelp = screen.getByRole('link', { name: 'Help' });
    expect(signInHelp).toHaveAttribute('href', '/help?category=access-login');
    await visitor.click(signInHelp);
    expect(await screen.findByRole('heading', { name: 'Help Centre' }, { timeout: 5000 })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Access and login' })).toHaveAttribute('aria-current', 'true');
    await visitor.type(screen.getByRole('searchbox', { name: 'Search help articles' }), 'password');
    await visitor.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith(
      '/help/articles/search', { q: 'password', category: 'access-login', helpSessionId: sessionId }, { signal: expect.any(AbortSignal) },
    ));
    expect(screen.getByTestId('help-test-path')).toHaveTextContent(/^\/help\?category=access-login$/);
    const result = await screen.findByRole('link', { name: article.title });
    expect(result).toHaveAttribute('href', '/help/articles/cannot-sign-in?category=access-login');
    await visitor.click(result);
    expect(await screen.findByRole('heading', { name: article.title })).toBeInTheDocument();
    const content = screen.getByRole('article');
    expect(within(content).getByText('AmmaWallet')).toBeInTheDocument();
    expect(content.querySelector('script')).toBeNull();
    const returnToHelp = screen.getByRole('link', { name: 'Help Centre' });
    expect(returnToHelp).toHaveAttribute('href', '/help?category=access-login');
    expect(screen.getByTestId('help-test-path')).toHaveTextContent(/^\/help\/articles\/cannot-sign-in\?category=access-login$/);
    await visitor.click(screen.getByRole('button', { name: 'No' }));
    expect(await screen.findByRole('link', { name: 'Sign in for support' })).toHaveAttribute('href', '/login');
    expect(screen.queryByRole('link', { name: 'Contact support' })).not.toBeInTheDocument();
    expect(mocks.post.mock.calls.filter(([url]) => url === '/help/sessions')).toHaveLength(1);
    expect(mocks.post).toHaveBeenCalledWith(`${articleApi}/vote`, { helpSessionId: sessionId, helpful: false });
    await visitor.click(returnToHelp);
    expect(await screen.findByRole('searchbox', { name: 'Search help articles' })).toHaveValue('password');
    expect(screen.getByTestId('help-test-path')).toHaveTextContent(/^\/help\?category=access-login$/);
    expect(mocks.get).not.toHaveBeenCalledWith('/help/articles', expect.anything());
  });

  it('replaces a legacy search URL and keeps course context on article links', async () => {
    routes('/help?q=older-term&courseId=course-123');
    const result = await screen.findByRole('link', { name: article.title });
    expect(mocks.post).toHaveBeenCalledWith(
      '/help/articles/search', { q: 'older-term', category: '', helpSessionId: sessionId }, { signal: expect.any(AbortSignal) },
    );
    expect(result).toHaveAttribute('href', '/help/articles/cannot-sign-in?courseId=course-123');
    expect(screen.getByTestId('help-test-path')).toHaveTextContent(/^\/help\?courseId=course-123$/);
  });

  it('preserves course context through a public article deep link and its return link', async () => {
    routes('/help/articles/cannot-sign-in?courseId=course-123');
    expect(await screen.findByRole('heading', { name: article.title })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Help Centre' })).toHaveAttribute('href', '/help?courseId=course-123');
    await userEvent.click(screen.getByRole('button', { name: 'Yes' }));
    expect(await screen.findByText('Thanks for your feedback.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sign in for support' })).not.toBeInTheDocument();
  });

  it('prefills signed-in intake from an article and denies the same learner the staff queue', async () => {
    mocks.user = { ...admin(['support.create', 'support.view_own']), role: 'student', workspaces: ['student'], defaultWorkspace: 'student' };
    const technicalArticle = { ...article, categorySlug: 'technical-error' };
    mocks.get.mockImplementation(async (url: string) => {
      if (url === articleApi) return wrap({ ...technicalArticle, bodyHtml: '<p>Try refreshing the page.</p>' });
      if (url === '/help/contact') return wrap({ signedOutUrl: null, accessLoginEnabled: false });
      throw new Error(`Unexpected GET ${url}`);
    });
    const articlePage = routes('/help/articles/cannot-sign-in?courseId=course-123');
    await userEvent.click(await screen.findByRole('button', { name: 'No' }, { timeout: 5000 }));
    expect(await screen.findByRole('link', { name: 'Contact support' })).toHaveAttribute('href',
      '/support/new?category=technical-error&courseId=course-123&article=cannot-sign-in');
    articlePage.unmount();
    routes('/support/queue');
    expect(screen.getByRole('heading', { name: 'Access unavailable' })).toBeInTheDocument();
    expect(mocks.get).not.toHaveBeenCalledWith('/support/tickets', expect.anything());
  });

  it('passes the selected course ID from the learner course entry', async () => {
    mocks.user = { ...admin(['course.view']), role: 'student', workspaces: ['student'], defaultWorkspace: 'student' };
    mocks.courses.mockResolvedValue([{ id: 'course-123', title: 'Sample course', weeks: [] }]);
    mocks.completions.mockResolvedValue([]);
    render(<MemoryRouter initialEntries={['/student/course?course=course-123']}><StudentCourse /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Get help' })).toHaveAttribute('href', '/help?courseId=course-123');
  });
});

describe('Help article administration', () => {
  it('hides editor navigation from a plain Admin and denies direct access', () => {
    mocks.user = admin(['support.system_queue']);
    render(<MemoryRouter initialEntries={['/admin']}><Layout><p>Dashboard</p></Layout></MemoryRouter>);
    expect(screen.queryByRole('button', { name: 'Help articles' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute('href', '/help');
    routes('/admin/help/articles');
    expect(screen.getByRole('heading', { name: 'Access unavailable' })).toBeInTheDocument();
    expect(mocks.get).not.toHaveBeenCalledWith(editorApi, expect.anything());
  });

  it('opens the editor with support.manage and filters articles needing review', async () => {
    mocks.user = admin(['support.manage']);
    routes('/admin/help/articles');
    const list = await screen.findByRole('region', { name: 'Article list' });
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toHaveTextContent('Help articles');
    expect(within(list).getByText(/12 views · 45% helpful \(20 votes\)/)).toBeInTheDocument();
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Needs review' }));
    expect(within(list).getByText(article.title)).toBeInTheDocument();
    expect(within(list).queryByText(healthy.title)).not.toBeInTheDocument();
  });

  it('creates, publishes, unpublishes and deletes through the editor API', async () => {
    mocks.user = admin(['support.manage']);
    routes('/admin/help/articles');
    const editor = userEvent.setup();
    await screen.findByRole('region', { name: 'Article list' });
    await editor.click(screen.getByRole('button', { name: 'New article' }));
    expect(screen.getByRole('heading', { name: 'New article' })).toHaveFocus();
    await editor.type(screen.getByRole('textbox', { name: 'Title' }), 'New instructions');
    await editor.type(screen.getByRole('textbox', { name: 'Slug' }), 'new-instructions');
    await editor.type(screen.getByRole('textbox', { name: 'Article body (Markdown)' }), 'Read this.');
    await editor.click(screen.getByRole('button', { name: 'Save article' }));
    expect(await screen.findByText('Article saved.')).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledWith(editorApi, expect.objectContaining({
      categoryId: category.id, published: false, title: 'New instructions', slug: 'new-instructions',
    }));
    for (const published of [true, false]) {
      await editor.click(screen.getByRole('checkbox', { name: 'Published' }));
      await editor.click(screen.getByRole('button', { name: 'Save article' }));
      await waitFor(() => expect(mocks.patch).toHaveBeenLastCalledWith(`${editorApi}/new`, expect.objectContaining({ published })));
      expect(await screen.findByText('Article saved.')).toBeInTheDocument();
    }
    await editor.click(screen.getByRole('button', { name: 'Delete article' }));
    expect(mocks.delete).not.toHaveBeenCalled();
    await editor.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText('Article deleted.')).toBeInTheDocument();
    expect(mocks.delete).toHaveBeenCalledWith(`${editorApi}/new`);
  });
});
