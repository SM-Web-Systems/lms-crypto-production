import { useEffect, useState } from 'react';
import api from '../services/api';
import { getErrorMessage } from '../utils/apiError';

interface Order {
  reference: string;
  priceMinor: number;
  currency: string;
  priceRevision: string;
  state: 'open' | 'paid' | 'refunded';
  checkoutUrl: string | null;
}

interface Quote {
  available: boolean;
  entitled: boolean;
  price: { priceMinor: number; currency: string; revision: string } | null;
  order: Order | null;
}

interface Props {
  courseId: string;
  returnReference?: string;
  onReturnHandled: () => void;
}

const pathForCourse = (courseId: string) => `/courses/${encodeURIComponent(courseId)}/video-checkout`;

async function readQuote(path: string, signal?: AbortSignal) {
  return (await api.get<{ data: Quote }>(path, { signal })).data.data;
}

async function verifyOrder(path: string, reference: string, signal?: AbortSignal) {
  return (await api.post<{ data: Order }>(`${path}/verify`, { reference }, { signal })).data.data;
}

function paymentMessage(order: Order, entitled: boolean): string {
  if (order.state === 'refunded') return 'This video purchase was refunded.';
  if (order.state === 'paid') return entitled ? 'Payment confirmed. You can watch the paid lessons.'
    : 'Payment confirmed. Contact billing if video access is unavailable.';
  return 'Payment is pending. Check again after completing Paystack checkout.';
}

export function CourseVideoCheckoutCard({ courseId, returnReference, onReturnHandled }: Props) {
  const path = pathForCourse(courseId);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      setBusy(true);
      try {
        const initial = await readQuote(path, signal);
        if (!signal.aborted) setQuote(initial);
        if (!returnReference || signal.aborted) return;
        const order = await verifyOrder(path, returnReference, signal);
        const current = await readQuote(path, signal);
        if (signal.aborted) return;
        setQuote(current);
        setMessage(paymentMessage(order, current.entitled));
        if (order.state !== 'open') onReturnHandled();
      } catch (error) {
        if (!signal.aborted) setMessage(getErrorMessage(error, 'Could not check video access.'));
      } finally { if (!signal.aborted) setBusy(false); }
    }
    void load();
    return () => controller.abort();
  }, [path, returnReference, onReturnHandled]);

  const pending = quote?.order?.state === 'open' ? quote.order : null;
  const amount = pending ?? quote?.price;
  const revision = pending?.priceRevision ?? quote?.price?.revision;
  const reference = returnReference ?? pending?.reference;

  async function open() {
    if (!revision || !quote?.available) return;
    setBusy(true);
    try {
      const order = (await api.post<{ data: Order }>(path, { priceRevision: revision })).data.data;
      if (!order.checkoutUrl) {
        setQuote(await readQuote(path));
        setMessage('Checkout is opening. Try again shortly.');
        return;
      }
      const url = new URL(order.checkoutUrl);
      if (url.origin !== 'https://checkout.paystack.com' || url.username || url.password) throw new Error('Unexpected payment page');
      window.location.assign(url.href);
    } catch (error) { setMessage(getErrorMessage(error, 'Could not open Paystack checkout.')); }
    finally { setBusy(false); }
  }

  async function check() {
    if (!reference) return;
    setBusy(true);
    try {
      const order = await verifyOrder(path, reference);
      const current = await readQuote(path);
      setQuote(current);
      setMessage(paymentMessage(order, current.entitled));
      if (returnReference && order.state !== 'open') onReturnHandled();
    } catch (error) { setMessage(getErrorMessage(error, 'Could not verify the payment. Try again.')); }
    finally { setBusy(false); }
  }

  if (!quote?.available && !quote?.entitled && !reference && !message) return null;
  const button = 'rounded-lg bg-primary-dark px-3 py-2 text-sm font-semibold text-white disabled:opacity-60';
  return (
    <aside aria-label="Video access" className="my-4 rounded-xl border border-neutral-200 bg-white px-4 py-3">
      <p className="text-sm font-semibold text-primary-dark">{quote?.entitled ? 'Paid video access active' : 'Paid video access'}</p>
      {message && <p role="status" className="mt-1 text-sm text-neutral-600">{message}</p>}
      {busy && !message && <p role="status" className="mt-1 text-sm text-neutral-600">Checking video access…</p>}
      {!quote?.entitled && <div className="mt-2 flex flex-wrap items-center gap-2">
        {quote?.available && amount && <button type="button" className={button} disabled={busy} onClick={() => void open()}>
          {pending ? 'Continue to Paystack' : 'Buy video access'} · {new Intl.NumberFormat(undefined, { style: 'currency', currency: amount.currency }).format(amount.priceMinor / 100)}
        </button>}
        {reference && <button type="button" className="rounded-lg border border-neutral-300 px-3 py-2 text-sm font-semibold text-primary-dark disabled:opacity-60"
          disabled={busy} onClick={() => void check()}>Check payment</button>}
      </div>}
    </aside>
  );
}
