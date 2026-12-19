import { useCallback, useRef, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorBanner } from '@/components/ErrorBanner';
import { LoadingView } from '@/components/LoadingView';
import { RequesterScreen } from '@/components/RequesterScreen';
import { Button } from '@/components/ui/Button';
import { useHelpRequest } from '@/hooks/useHelpRequest';
import { supportService, type TicketPage } from '@/services/supportService';
import { getErrorMessage } from '@/utils/apiError';
import { formatDate } from '@/utils/format';

function MyTickets() {
  const router = useRouter();
  const firstPage = useHelpRequest(supportService.listTickets, 'Could not load your tickets.');
  const [more, setMore] = useState<TicketPage>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string>();
  const listVisited = useRef(false);
  const generation = useRef(0);
  const retry = useRef(firstPage.retry);
  retry.current = firstPage.retry;

  useFocusEffect(useCallback(() => {
    if (listVisited.current) {
      setMore(undefined);
      setMoreError(undefined);
      setLoadingMore(false);
      retry.current();
    }
    listVisited.current = true;
    return () => { generation.current++; };
  }, []));

  const next = more ? more.nextBefore : firstPage.data?.nextBefore;
  const tickets = [...(firstPage.data?.tickets ?? []), ...(more?.tickets ?? [])];
  async function loadMore() {
    if (next == null || loadingMore) return;
    const current = generation.current;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const page = await supportService.listTickets(next);
      if (current === generation.current) setMore(previous => ({
        ...page, tickets: [...(previous?.tickets ?? []), ...page.tickets],
      }));
    } catch (error) {
      if (current === generation.current) setMoreError(getErrorMessage(error, 'Could not load more tickets.'));
    } finally {
      if (current === generation.current) setLoadingMore(false);
    }
  }

  return <>
    {firstPage.loading ? <LoadingView message="Loading your tickets…" /> : null}
    {firstPage.error ? <ErrorBanner message={firstPage.error} onRetry={firstPage.retry} /> : null}
    {firstPage.data && tickets.length === 0 ? <EmptyState icon="chatbubble-ellipses-outline"
      title="No tickets yet" message="Tickets you submit appear here." /> : null}
    {tickets.map(ticket => <Pressable key={ticket.id} accessibilityRole="link"
      className="min-h-[48px] gap-1 rounded-xl border border-neutral-200 bg-white p-4 active:bg-neutral-100"
      onPress={() => router.push({ pathname: '/help/tickets/[id]', params: { id: ticket.id } })}>
      <Text className="font-semibold text-neutral-900">{ticket.subject}</Text>
      <Text className="text-sm text-neutral-700">
        #{ticket.number} · {ticket.status.replace(/_/g, ' ')} · {formatDate(ticket.updatedAt)}
      </Text>
    </Pressable>)}
    {moreError ? <ErrorBanner message={moreError} /> : null}
    {next != null ? <Button label="Load more tickets" variant="outline" loading={loadingMore}
      onPress={() => { void loadMore(); }} /> : null}
  </>;
}

export default function MyTicketsScreen() {
  return <RequesterScreen title="My tickets" permission="support.view_own"><MyTickets /></RequesterScreen>;
}
