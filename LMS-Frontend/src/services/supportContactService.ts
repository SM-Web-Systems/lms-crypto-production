import api from './api';

type Result<T> = { success: true; data: T };

export const contactTopics = [
  { value: 'access-login', label: "I can't sign in" },
  { value: 'technical-error', label: 'Something is broken' },
  { value: 'account-profile', label: 'My account or profile' },
  { value: 'billing-payments', label: 'Billing and payments' },
  { value: 'feedback-other', label: 'Feedback or something else' },
] as const;
export type ContactTopic = typeof contactTopics[number]['value'];

export interface ContactRequest {
  id: string;
  name: string;
  email: string;
  topic: ContactTopic;
  message: string;
  status: 'open' | 'handled';
  createdAt: string;
  handledAt: string | null;
  handledBy: string | null;
}

export const topicLabel = (value: string) => contactTopics.find(topic => topic.value === value)?.label ?? value;

export const supportContactService = {
  async send(input: { name: string; email: string; topic: ContactTopic; message: string; website: string }) {
    await api.post('/help/contact-requests', input);
  },
  async list(status: 'open' | 'handled' | 'all', signal?: AbortSignal) {
    const { data } = await api.get<Result<ContactRequest[]>>('/support/contact-requests', { params: { status }, signal });
    return data.data;
  },
  async setStatus(id: string, status: 'open' | 'handled') {
    await api.patch('/support/contact-requests/' + encodeURIComponent(id), { status });
  },
};
