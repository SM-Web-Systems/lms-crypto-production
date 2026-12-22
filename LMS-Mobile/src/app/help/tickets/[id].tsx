import { useCallback, useRef, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { ErrorBanner } from '@/components/ErrorBanner';
import { LoadingView } from '@/components/LoadingView';
import { RequesterScreen } from '@/components/RequesterScreen';
import { SupportAttachmentInput } from '@/components/SupportAttachmentInput';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useHelpRequest } from '@/hooks/useHelpRequest';
import { supportService, type RequesterTicket, type SupportAttachment } from '@/services/supportService';
import { getErrorMessage } from '@/utils/apiError';
import { formatTime } from '@/utils/format';

const ratings = [1, 2, 3, 4, 5];

function TicketConversation({ ticket, refresh, ratingFirst }: {
  ticket: RequesterTicket; refresh: () => void; ratingFirst: boolean;
}) {
  const [reply, setReply] = useState('');
  const [attachment, setAttachment] = useState<SupportAttachment>();
  const [score, setScore] = useState(ticket.rating);
  const [savedRating, setSavedRating] = useState(ticket.rating);
  const [working, setWorking] = useState<'reply' | 'rating' | 'download' | 'status'>();
  const [error, setError] = useState<string>();
  const busy = useRef(false);

  async function run(action: NonNullable<typeof working>, work: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setWorking(action);
    setError(undefined);
    try {
      await work();
    } catch (error) {
      setError(getErrorMessage(error, 'Could not complete that ticket action.'));
    } finally {
      busy.current = false;
      setWorking(undefined);
    }
  }

  const nextStatus = ticket.actions.status?.[0];
  const rating = ticket.actions.rate && (ticket.status === 'resolved' || ticket.status === 'closed') ? <View className="gap-3">
      <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">Rate your support</Text>
      {savedRating !== null ? <Text className="text-neutral-700">Saved rating {savedRating} out of 5</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        {ratings.map(value => <Button key={value} label={String(value)} accessibilityLabel={`${value} out of 5`}
          accessibilityState={{ selected: score === value }} fullWidth={false}
          variant={score === value ? 'secondary' : 'outline'} disabled={!!working} onPress={() => setScore(value)} />)}
      </View>
      <Button label="Save rating" disabled={score === null || score === savedRating || !!working} loading={working === 'rating'}
        onPress={() => { if (score !== null) void run('rating', async () => {
          await supportService.rate(ticket.id, score);
          setSavedRating(score);
        }); }} />
    </View> : null;

  return <>
    <Text accessibilityRole="header" className="text-xl font-bold text-neutral-900">{ticket.subject}</Text>
    <Text className="text-neutral-700">#{ticket.number} · {ticket.status.replace(/_/g, ' ')}</Text>
    {ratingFirst ? rating : null}
    <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">Conversation</Text>
    {ticket.messages.filter(message => !message.internal).map(message => <View key={message.id}
      className="gap-2 rounded-xl border border-neutral-200 bg-white p-4">
      <Text className="font-semibold text-neutral-900">
        {message.author === 'requester' ? 'You' : 'Support'} · {formatTime(message.createdAt)}
      </Text>
      <Text selectable className="text-neutral-900">{message.body}</Text>
      {message.attachmentName ? <Button label={`Download ${message.attachmentName}`} variant="outline" disabled={!!working}
        onPress={() => { void run('download', () =>
          supportService.downloadAttachment(ticket.id, message.id, message.attachmentName!)); }} /> : null}
    </View>)}
    {ticket.actions.reply ? <View className="gap-3">
      <Input label="Reply" accessibilityLabel="Reply" value={reply} onChangeText={setReply} multiline
        maxLength={10000} editable={!working} />
      <SupportAttachmentInput attachment={attachment} onChange={setAttachment} disabled={!!working} />
      <Button label="Send reply" loading={working === 'reply'} disabled={!reply.trim() || !!working}
        onPress={() => { void run('reply', async () => {
          await supportService.reply(ticket.id, reply.trim(), attachment);
          setReply('');
          setAttachment(undefined);
          refresh();
        }); }} />
    </View> : null}
    {nextStatus ? <View className="gap-2">
      <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">
        {nextStatus === 'closed' ? 'Finished with this ticket?' : 'Has your problem been solved?'}
      </Text>
      <Text className="text-neutral-700">{nextStatus === 'closed'
        ? 'Closing the ticket ends the conversation. You can still rate your support afterwards.'
        : 'If you no longer need help, mark the ticket as solved. You can still reply to reopen it for seven days.'}</Text>
      <Button label={nextStatus === 'closed' ? 'Close ticket' : 'Mark as solved'} variant="outline"
        loading={working === 'status'} disabled={!!working}
        onPress={() => { void run('status', async () => {
          await supportService.updateStatus(ticket.id, nextStatus);
          refresh();
        }); }} />
    </View> : null}
    {!ratingFirst ? rating : null}
    {error ? <ErrorBanner message={error} /> : null}
    <Button label="Refresh ticket" variant="ghost" onPress={refresh} disabled={!!working || !!reply || !!attachment} />
  </>;
}

function TicketDetail({ id, ratingFirst }: { id: string; ratingFirst: boolean }) {
  const load = useCallback(() => supportService.getTicket(id), [id]);
  const ticket = useHelpRequest(load, 'Could not open this ticket.');
  if (ticket.loading) return <LoadingView message="Loading ticket…" />;
  if (ticket.error) return <ErrorBanner message={ticket.error} onRetry={ticket.retry} />;
  if (!ticket.data) return null;
  return <TicketConversation ticket={ticket.data} refresh={ticket.retry} ratingFirst={ratingFirst} />;
}

export default function TicketScreen() {
  const { id, rate } = useLocalSearchParams<{ id: string; rate?: string }>();
  return <RequesterScreen title="Ticket" fallback="/help/tickets" permission="support.view_own">
    {typeof id === 'string' && id ? <TicketDetail key={id} id={id} ratingFirst={rate === '1'} /> : <ErrorBanner message="Ticket could not be found." />}
  </RequesterScreen>;
}
