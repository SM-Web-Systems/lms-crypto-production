import api from './api';

type Result<T> = { success: true; data: T };
export const ticketStatuses = ['open', 'in_progress', 'waiting_on_user', 'resolved', 'closed'] as const;
export const ticketPriorities = ['low', 'normal', 'high', 'urgent'] as const;
export type TicketStatus = typeof ticketStatuses[number];
export type TicketPriority = typeof ticketPriorities[number];
export type TicketView = 'own' | 'staff';

export interface TicketSummary {
  id: string;
  number: number;
  categoryId: string;
  subcategory: string;
  courseId: string | null;
  subject: string;
  status: TicketStatus;
  priority: TicketPriority;
  queue: 'course' | 'system' | 'billing';
  firstResponseDue: string;
  resolveDue: string | null;
  firstRespondedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  requesterId?: string | null;
  assigneeId?: string | null;
  escalationLevel?: number;
  paymentId?: string | null;
}

export interface TicketDetail extends TicketSummary {
  context: Record<string, string>;
  rating: number | null;
  actions: {
    reply: boolean; rate: boolean; note: boolean; status: TicketStatus[];
    assign: boolean; escalate: boolean; move: boolean;
  };
  messages: {
    id: string; body: string; internal: boolean; createdAt: string;
    author: 'requester' | 'staff'; attachmentName: string | null;
  }[];
}

export interface TicketFilters {
  status?: TicketStatus;
  categoryId?: string;
  courseId?: string;
  priority?: TicketPriority;
  slaRisk?: 'breached' | 'due_soon' | 'on_track';
  before?: number;
}

export interface TicketIntake {
  categoryId: string;
  subcategory: string;
  subject: string;
  body: string;
  courseId?: string;
  paymentId?: string;
  helpSessionId?: string;
  context?: Record<string, string>;
}

function withAttachment(body: object, file?: File) {
  if (!file) return body;
  const form = new FormData();
  for (const [key, value] of Object.entries(body)) {
    if (value !== undefined) form.append(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
  form.append('attachment', file);
  return form;
}

const tickets = '/support/tickets';
const ticketPath = (id: string) => tickets + '/' + encodeURIComponent(id);

export const supportService = {
  async contact(signal?: AbortSignal) {
    const { data } = await api.get<Result<{ signedOutUrl: string | null; accessLoginEnabled: boolean }>>('/help/contact', { signal });
    return data.data;
  },
  async list(view: TicketView, filters: TicketFilters = {}, signal?: AbortSignal) {
    const { data } = await api.get<Result<{ tickets: TicketSummary[]; nextBefore: number | null }>>(tickets, { params: { ...filters, view }, signal });
    return data.data;
  },
  async create(fields: TicketIntake, file?: File) {
    const { data } = await api.post<Result<{ id: string; number: number }>>(tickets, withAttachment({ ...fields, channel: 'web' }, file));
    return data.data;
  },
  async detail(id: string, view: TicketView, signal?: AbortSignal) {
    const { data } = await api.get<Result<TicketDetail>>(ticketPath(id), { params: { view }, signal });
    return data.data;
  },
  async reply(id: string, view: TicketView, body: string, file?: File) {
    await api.post(ticketPath(id) + '/replies', withAttachment({ body }, file), { params: { view } });
  },
  async note(id: string, body: string, file?: File) {
    await api.post(ticketPath(id) + '/notes', withAttachment({ body }, file));
  },
  async rate(id: string, score: number) {
    await api.put(ticketPath(id) + '/rating', { score });
  },
  async updateStatus(id: string, status: TicketStatus, view: TicketView = 'staff') {
    await api.patch(ticketPath(id) + '/status', { status }, { params: { view } });
  },
  async assignees(id: string, signal?: AbortSignal) {
    const { data } = await api.get<Result<{ id: string; name: string }[]>>(ticketPath(id) + '/assignees', { signal });
    return data.data;
  },
  async assign(id: string, assigneeId: string) {
    await api.patch(ticketPath(id) + '/assignment', { assigneeId });
  },
  async openDispute(id: string, reason: string) {
    await api.post(ticketPath(id) + '/dispute', { reason });
  },
  async escalate(id: string, reason: string) {
    await api.post(ticketPath(id) + '/escalations', { reason });
  },
  async reclassify(id: string, input: { categoryId: string; subcategory: string; courseId?: string | null }) {
    await api.patch(ticketPath(id) + '/category', input);
  },
  async download(id: string, view: TicketView, messageId: string, name: string) {
    const { data } = await api.get<Blob>(ticketPath(id) + '/attachments/' + encodeURIComponent(messageId), { params: { view }, responseType: 'blob' });
    const url = URL.createObjectURL(data);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
