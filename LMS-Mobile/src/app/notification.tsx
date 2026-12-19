import {useEffect, useState, useSyncExternalStore} from 'react';
import {ScrollView, Text} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Redirect, useLocalSearchParams, useRouter} from 'expo-router';
import {useAuth} from '@/context/AuthContext';
import {Button} from '@/components/ui/Button';
import {LoadingView} from '@/components/LoadingView';
import {ErrorBanner} from '@/components/ErrorBanner';
import {WebHandoffButton} from '@/components/WebHandoffButton';
import {markPushNotificationRead, pushNotifications, readPushNotification, type NotificationDetail} from '@/services/pushNotifications';
import {canOpenStudentPath, canUseRequesterSupport, mobileHome} from '@/utils/authorization';
import {getErrorMessage} from '@/utils/apiError';
import {backOr} from '@/utils/navigation';

// Every learner link the server sends; anything else (payments, admin, sponsor) is handed to the web.
const studentScreens = {
  '/student': '/(student)/dashboard',
  '/student/course': '/(student)/course',
  '/student/submissions': '/(student)/submissions',
  '/student/rewards': '/(student)/rewards',
  '/student/badges': '/(student)/certificates',
  '/student/quizzes': '/(student)/quizzes',
  '/student/documents': '/(student)/documents',
  '/student/forum': '/(student)/forum',
  '/student/messages': '/(student)/messages',
  '/student/profile': '/(student)/profile',
  '/profile': '/(student)/profile',
  '/messages': '/(student)/messages',
  '/forum': '/(student)/forum',
} as const;

function studentDestination(link: string | null) {
  return link && Object.prototype.hasOwnProperty.call(studentScreens, link) ? studentScreens[link as keyof typeof studentScreens] : null;
}

function requesterTicketDestination(link: string | null) {
  const match = link?.match(/^\/support\/tickets\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\?rate=1)?$/i);
  if (!match) return null;
  return { pathname: '/help/tickets/[id]' as const, params: { id: match[1], ...(match[2] ? { rate: '1' } : {}) } };
}

export default function NotificationScreen() {
  const {id} = useLocalSearchParams<{id?: string}>();
  const {user, isLoading} = useAuth();
  const router = useRouter();
  const {revision} = useSyncExternalStore(
    pushNotifications.subscribe, pushNotifications.getSnapshot, pushNotifications.getSnapshot,
  );
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    id: string; ownerId: string; revision: number; attempt: number; detail?: NotificationDetail; error?: string;
  }>();
  const ownerId = user?.deletionStatus === 'pending_deletion' ? undefined : user?.id;
  const notificationId = typeof id === 'string' ? id : '';

  useEffect(() => {
    if (!ownerId || isLoading) return;
    let cancelled = false;
    const request = {id: notificationId, ownerId, revision, attempt};
    void readPushNotification(notificationId).then(detail => {
      if (cancelled || revision !== pushNotifications.getSnapshot().revision) return;
      setResult({...request, detail});
      if (!detail.read) void markPushNotificationRead(notificationId).catch(() => undefined);
    }).catch(error => {
      if (!cancelled && revision === pushNotifications.getSnapshot().revision) {
        setResult({...request, error: getErrorMessage(error, 'Could not open this notification.')});
      }
    });
    return () => { cancelled = true; };
  }, [notificationId, ownerId, isLoading, revision, attempt]);

  if (isLoading) return <LoadingView />;
  if (!ownerId) return <Redirect href={mobileHome(user)} />;
  const current = result?.id === notificationId && result.ownerId === ownerId
    && result.revision === revision && result.attempt === attempt ? result : null;
  if (!current) return <LoadingView message="Loading notification…" />;
  const link = current.detail?.link ?? null;
  const destination = studentDestination(link);
  const learnerDestination = destination && canOpenStudentPath(user, destination) ? destination : null;
  const ticketDestination = canUseRequesterSupport(user, 'support.view_own') ? requesterTicketDestination(link) : null;
  const inApp = learnerDestination ?? ticketDestination;
  return <SafeAreaView className="flex-1 bg-neutral-50">
    <ScrollView contentContainerClassName="p-4 gap-4">
      {current.error ? <ErrorBanner message={current.error} onRetry={() => setAttempt(value => value + 1)} /> : null}
      {current.detail ? <>
        <Text accessibilityRole="header" className="text-2xl font-bold text-neutral-900">{current.detail.title}</Text>
        <Text className="text-base text-neutral-900">{current.detail.body}</Text>
      </> : null}
      {inApp ? <Button label="Open in LMS" onPress={() => router.dismissTo(inApp)} />
        : link ? <WebHandoffButton path={link} label="Open on web" />
        : current.detail ? <Text className="text-sm text-neutral-600">There is no page to open for this notification.</Text> : null}
      <Button label="Back to your workspace" variant="outline" onPress={() => backOr(router, mobileHome(user))} />
    </ScrollView>
  </SafeAreaView>;
}
