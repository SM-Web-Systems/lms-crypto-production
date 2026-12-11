import api from './api';

type Result<T> = { success: true; data: T };

export interface HelpCategory {
  id: string;
  slug: string;
  name: string;
  requiresCourse: boolean;
  subcategories: string[];
}

export interface HelpArticleSummary {
  id: string;
  slug: string;
  title: string;
  categoryId: string;
  categorySlug: string;
}

export interface HelpArticleDetail extends HelpArticleSummary {
  bodyHtml: string;
}

export interface HelpArticleInput {
  slug: string;
  title: string;
  categoryId: string;
  bodyMd: string;
  keywords: string;
  audience: 'public' | 'staff';
  published: boolean;
}

export interface AdminHelpArticle extends HelpArticleSummary, HelpArticleInput {
  views: number;
  helpfulYes: number;
  helpfulNo: number;
  voteCount: number;
  helpfulRate: number | null;
  needsReview: boolean;
}

const sessionStorageKey = 'lms:helpSession';
const visitLengthMs = 30 * 60 * 1000;
type StoredSession = { id: string; expiresAt: number };
const currentSessions = new Map<string, StoredSession>();
const startingSessions = new Map<string, Promise<string>>();

export function getOrStartHelpSession(courseId: string | null = null, userId?: string): Promise<string> {
  const key = `${sessionStorageKey}:${JSON.stringify([userId ?? null, courseId])}`;
  let current = currentSessions.get(key);
  try {
    if (!current) {
      const stored = sessionStorage.getItem(key);
      if (stored) current = JSON.parse(stored) as StoredSession;
    }
  } catch { /* Use memory when storage is unavailable. */ }
  if (typeof current?.id === 'string' && current.expiresAt > Date.now()) return Promise.resolve(current.id);
  const pending = startingSessions.get(key);
  if (pending) return pending;
  const starting = api.post<Result<{ id: string; startedAt: string }>>('/help/sessions').then(({ data }) => {
    const id = data.data.id;
    const session = { id, expiresAt: Date.now() + visitLengthMs };
    currentSessions.set(key, session);
    try { sessionStorage.setItem(key, JSON.stringify(session)); } catch { /* optional */ }
    return id;
  }).finally(() => startingSessions.delete(key));
  startingSessions.set(key, starting);
  return starting;
}

export const helpService = {
  async listAdminArticles(signal?: AbortSignal) {
    const { data } = await api.get<Result<AdminHelpArticle[]>>('/help/admin/articles', { signal });
    return data.data;
  },
  async createArticle(input: HelpArticleInput) {
    const { data } = await api.post<Result<AdminHelpArticle>>('/help/admin/articles', input);
    return data.data;
  },
  async updateArticle(id: string, input: Partial<HelpArticleInput>) {
    const { data } = await api.patch<Result<AdminHelpArticle>>(`/help/admin/articles/${encodeURIComponent(id)}`, input);
    return data.data;
  },
  async deleteArticle(id: string) {
    await api.delete(`/help/admin/articles/${encodeURIComponent(id)}`);
  },
  async listCategories(signal?: AbortSignal) {
    const { data } = await api.get<Result<HelpCategory[]>>('/help/categories', { signal });
    return data.data;
  },
  async bindSession(id: string, courseId: string | null, signal?: AbortSignal) {
    await api.post(`/help/sessions/${encodeURIComponent(id)}/context`, { courseId }, { signal });
  },
  async listArticles(input: { q?: string; category?: string; limit?: number; helpSessionId?: string }, signal?: AbortSignal) {
    const { data } = await api.post<Result<HelpArticleSummary[]>>('/help/articles/search', input, { signal });
    return data.data;
  },
  async getArticle(slug: string, signal?: AbortSignal) {
    const { data } = await api.get<Result<HelpArticleDetail>>(`/help/articles/${encodeURIComponent(slug)}`, { signal });
    return data.data;
  },
  async vote(slug: string, helpful: boolean, helpSessionId: string) {
    const { data } = await api.post<Result<{ helpful: boolean }>>(`/help/articles/${encodeURIComponent(slug)}/vote`, {
      helpful, helpSessionId,
    });
    return data.data;
  },
};
