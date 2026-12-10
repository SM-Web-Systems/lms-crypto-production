import api from '@/lib/api';
import type { ApiResponse } from '@/types/api';
import { assertApiSuccess } from '@/utils/apiError';

export interface HelpCategory {
  id: string;
  slug: string;
  name: string;
  requiresCourse: boolean;
  subcategories: string[];
}

interface HelpArticleSummary {
  id: string;
  slug: string;
  title: string;
  categoryId: string;
  categorySlug: string;
}

export interface HelpArticle extends HelpArticleSummary {
  bodyHtml: string;
}

// These endpoints are public. Do not attach a learner's token to anonymous help activity.
const headers = { Authorization: false };

export const supportService = {
  async getCategories() {
    const response = await api.get<ApiResponse<HelpCategory[]>>('/help/categories', { headers });
    return assertApiSuccess(response, 'Could not load help categories.');
  },
  async searchArticles(params: { q?: string; category?: string; limit?: number }) {
    const response = await api.get<ApiResponse<HelpArticleSummary[]>>('/help/articles', { headers, params });
    return assertApiSuccess(response, 'Could not load help articles.');
  },
  async getArticle(slug: string) {
    const response = await api.get<ApiResponse<HelpArticle>>(`/help/articles/${encodeURIComponent(slug)}`, { headers });
    return assertApiSuccess(response, 'Could not open this article.');
  },
  async startHelpSession() {
    const response = await api.post<ApiResponse<{ id: string }>>('/help/sessions', undefined, { headers });
    return assertApiSuccess(response, 'Could not start a help session.').id;
  },
  async vote(slug: string, helpful: boolean, helpSessionId: string) {
    const response = await api.post<ApiResponse<{ helpful: boolean }>>(
      `/help/articles/${encodeURIComponent(slug)}/vote`, { helpful, helpSessionId }, { headers },
    );
    return assertApiSuccess(response, 'Could not save your feedback.').helpful;
  },
};
