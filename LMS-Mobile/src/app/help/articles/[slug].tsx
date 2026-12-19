import { useCallback, useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, Text, View } from 'react-native';
import { ErrorBanner } from '@/components/ErrorBanner';
import { LessonReading } from '@/components/LessonReading';
import { SignedOutSupportLink } from '@/components/SignedOutSupportLink';
import { LoadingView } from '@/components/LoadingView';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { useAuth } from '@/context/AuthContext';
import { useHelpVisit, useStartHelpVisit } from '@/context/HelpVisitContext';
import { useHelpRequest } from '@/hooks/useHelpRequest';
import { supportService } from '@/services/supportService';
import { getErrorMessage } from '@/utils/apiError';
import { canUseRequesterSupport } from '@/utils/authorization';
import { backOr } from '@/utils/navigation';

function HelpfulVote({ slug, categoryId, categorySlug, courseId, fromIntake }: {
  slug: string; categoryId: string; categorySlug: string; courseId?: string; fromIntake: boolean;
}) {
  const router = useRouter();
  const { user } = useAuth();
  const loadContact = useCallback(() => !user || categorySlug === 'access-login' ? supportService.getContact() : Promise.resolve(null),
    [user, categorySlug]);
  const contact = useHelpRequest(loadContact, 'Could not load support contact options.');
  const canContact = canUseRequesterSupport(user, 'support.create')
    && (categorySlug !== 'access-login' || contact.data?.accessLoginEnabled === true);
  const intake = { pathname: '/help/new' as const, params: { categoryId, articleSlug: slug, courseId } };
  const { getHelpSessionId, recordedVotes } = useHelpVisit();
  const [recorded, setRecorded] = useState(recordedVotes.get(slug));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const savingRef = useRef(false);

  const vote = async (helpful: boolean) => {
    if (savingRef.current || recordedVotes.has(slug)) return;
    savingRef.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const result = await supportService.vote(slug, helpful, await getHelpSessionId());
      recordedVotes.set(slug, result);
      setRecorded(result);
    } catch (error) {
      setError(getErrorMessage(error, 'Could not save your feedback.'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return <View className="gap-3">
    <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">Did this help?</Text>
    {recorded === undefined ? <>
      <View className="flex-row flex-wrap gap-2">
        <Button label="Yes" variant="outline" fullWidth={false} disabled={saving} onPress={() => { void vote(true); }} />
        <Button label="No" variant="outline" fullWidth={false} disabled={saving} onPress={() => { void vote(false); }} />
      </View>
      {saving ? <Text accessibilityLiveRegion="polite" className="text-neutral-700">Saving feedback…</Text> : null}
    </> : <Text accessibilityLiveRegion="polite" className="text-neutral-700">Thanks for your feedback.</Text>}
    {error ? <ErrorBanner message={error} /> : null}
    {fromIntake && recorded !== undefined ? <Button label="Return to support form" variant="outline"
      onPress={() => backOr(router, intake)} /> : null}
    {!fromIntake && recorded === false ? !user && contact.data?.signedOutUrl
      ? <SignedOutSupportLink url={contact.data.signedOutUrl} />
      : <Button label="Contact support" variant="outline" disabled={!canContact}
        accessibilityState={{ disabled: !canContact }} onPress={() => router.push(intake)} />
      : null}
  </View>;
}

export default function HelpArticleScreen() {
  useStartHelpVisit();
  const { slug, courseId, fromIntake } = useLocalSearchParams<{ slug: string; courseId?: string; fromIntake?: string }>();
  const router = useRouter();
  const load = useCallback(() => supportService.getArticle(slug), [slug]);
  const article = useHelpRequest(load, 'Could not open this article.');

  return <Screen edges={['top', 'bottom', 'left', 'right']}>
    <ScrollView contentContainerClassName="w-full max-w-2xl self-center gap-4 p-4 pb-8">
      <Button label="Back" variant="ghost" fullWidth={false} className="self-start"
        onPress={() => backOr(router, { pathname: '/help', params: { courseId } })} />
      {article.loading ? <LoadingView message="Loading article…" /> : null}
      {article.error ? <ErrorBanner message={article.error} onRetry={article.retry} /> : null}
      {article.data ? <>
        <Text accessibilityRole="header" className="text-2xl font-bold text-neutral-900">{article.data.title}</Text>
        <LessonReading key={article.data.slug} content={article.data.bodyHtml}
          errorMessage="This article could not be displayed." />
        <HelpfulVote key={article.data.id} slug={article.data.slug} categoryId={article.data.categoryId}
          categorySlug={article.data.categorySlug} courseId={typeof courseId === 'string' ? courseId : undefined}
          fromIntake={fromIntake === '1'} />
      </> : null}
    </ScrollView>
  </Screen>;
}
