import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import api, { getAuthToken, reportUnauthorized } from '@/lib/api';
import type { ApiResponse, NativeFile } from '@/types/api';
import { ApiRequestError, assertApiSuccess } from '@/utils/apiError';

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

export type SupportAttachment = NativeFile & { file?: File };

export interface RequesterTicketSummary {
  id: string;
  number: number;
  subject: string;
  status: 'open' | 'in_progress' | 'waiting_on_user' | 'resolved' | 'closed';
  updatedAt: string;
}
export interface RequesterTicket extends RequesterTicketSummary {
  rating: number | null;
  actions: { reply: boolean; rate: boolean; status?: ('resolved' | 'closed')[] };
  messages: {
    id: string;
    body: string;
    internal: boolean;
    author: 'requester' | 'staff';
    attachmentName: string | null;
    createdAt: string;
  }[];
}
export interface TicketPage {
  tickets: RequesterTicketSummary[];
  nextBefore: number | null;
}

type NewTicket = {
  categoryId: string;
  subcategory: string;
  subject: string;
  body: string;
  courseId?: string;
  helpSessionId: string;
  context: Record<string, string>;
};

const tickets = '/support/tickets';
const ticketPath = (id: string) => `${tickets}/${encodeURIComponent(id)}`;
const own = { view: 'own' };

function ticketBody(fields: Record<string, string | Record<string, string>>, attachment?: SupportAttachment) {
  if (!attachment) return fields;
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    form.append(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
  if (Platform.OS === 'web' && attachment.file) form.append('attachment', attachment.file, attachment.name);
  else {
    const { uri, name, type } = attachment;
    form.append('attachment', { uri, name, type } as unknown as Blob);
  }
  return form;
}

function attachmentName(name: string) {
  return name.replace(/[^a-zA-Z0-9_. -]/g, '_').replace(/^\.+/, '') || 'attachment';
}

// These endpoints are public. Do not attach a learner's token to anonymous help activity.
const headers = { Authorization: false };

export const supportService = {
  async getContact() {
    const response = await api.get<ApiResponse<{ signedOutUrl: string | null; accessLoginEnabled: boolean }>>(
      '/help/contact', { headers },
    );
    const data = assertApiSuccess(response, 'Could not load support contact options.');
    const raw = data.signedOutUrl;
    if (raw && !/[\u0000-\u0020\u007f]/.test(raw)) {
      try {
        const url = new URL(raw);
        if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) {
          return { signedOutUrl: url.href, accessLoginEnabled: data.accessLoginEnabled === true };
        }
      } catch {
        // An invalid optional destination leaves contact unavailable.
      }
    }
    return { signedOutUrl: null, accessLoginEnabled: false };
  },
  async getCategories() {
    const response = await api.get<ApiResponse<HelpCategory[]>>('/help/categories', { headers });
    return assertApiSuccess(response, 'Could not load help categories.');
  },
  async searchArticles(params: { q?: string; category?: string; limit?: number; helpSessionId?: string }) {
    const response = await api.post<ApiResponse<HelpArticleSummary[]>>('/help/articles/search', params, { headers });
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
  async listTickets(before?: number) {
    const response = await api.get<ApiResponse<TicketPage>>(tickets, { params: { ...own, before } });
    return assertApiSuccess(response, 'Could not load your tickets.');
  },
  async createTicket(input: NewTicket, attachment?: SupportAttachment) {
    const response = await api.post<ApiResponse<{ id: string; number: number }>>(
      tickets, ticketBody({ ...input, channel: 'mobile' }, attachment),
    );
    return assertApiSuccess(response, 'Could not submit your ticket.');
  },
  async getTicket(id: string) {
    const response = await api.get<ApiResponse<RequesterTicket>>(ticketPath(id), { params: own });
    return assertApiSuccess(response, 'Could not open this ticket.');
  },
  async reply(id: string, body: string, attachment?: SupportAttachment) {
    const response = await api.post<ApiResponse<{ id: string }>>(
      `${ticketPath(id)}/replies`, ticketBody({ body }, attachment), { params: own },
    );
    return assertApiSuccess(response, 'Could not send your reply.');
  },
  async updateStatus(id: string, status: 'resolved' | 'closed') {
    await api.patch(`${ticketPath(id)}/status`, { status }, { params: own });
  },
  async rate(id: string, score: number) {
    await api.put(`${ticketPath(id)}/rating`, { score });
  },
  async downloadAttachment(id: string, messageId: string, name: string) {
    const path = `${ticketPath(id)}/attachments/${encodeURIComponent(messageId)}`;
    const nameOnDevice = attachmentName(name);
    if (Platform.OS === 'web') {
      const result = await api.get<Blob>(path, { responseType: 'blob', params: own });
      const url = URL.createObjectURL(result.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = nameOnDevice;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    const token = await getAuthToken();
    if (!token) throw new Error('Sign in again to download this attachment.');
    if (!FileSystem.cacheDirectory || !await Sharing.isAvailableAsync()) {
      throw new Error('File sharing is unavailable on this device.');
    }
    const file = `${FileSystem.cacheDirectory}support-${attachmentName(messageId)}-${nameOnDevice}`;
    try {
      const result = await FileSystem.downloadAsync(`${api.defaults.baseURL}${path}?view=own`, file, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (result.status === 401) reportUnauthorized(token);
      if (result.status !== 200) {
        throw new ApiRequestError({ status: result.status, message: 'Could not download this attachment.' });
      }
      if (await getAuthToken() !== token) throw new Error('Sign in again to download this attachment.');
      await Sharing.shareAsync(result.uri, { dialogTitle: 'Save support attachment' });
    } finally {
      await FileSystem.deleteAsync(file, { idempotent: true }).catch(() => undefined);
    }
  },
};
