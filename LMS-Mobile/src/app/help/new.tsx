import { useCallback, useRef, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Text, View } from 'react-native';
import { ErrorBanner } from '@/components/ErrorBanner';
import { LoadingView } from '@/components/LoadingView';
import { RequesterScreen } from '@/components/RequesterScreen';
import { SupportAttachmentInput } from '@/components/SupportAttachmentInput';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/context/AuthContext';
import { useHelpVisit, useStartHelpVisit } from '@/context/HelpVisitContext';
import { useHelpRequest } from '@/hooks/useHelpRequest';
import { courseService } from '@/services/courseService';
import { supportService, type SupportAttachment } from '@/services/supportService';
import { getErrorMessage } from '@/utils/apiError';
import { canUseRequesterSupport } from '@/utils/authorization';

const contextFields: Record<string, { field: string; label: string; max: number }[]> = {
  'course-content': [{ field: 'lessonOrQuiz', label: 'Lesson or quiz', max: 120 }],
  'grades-submissions': [{ field: 'submissionReference', label: 'Submission reference', max: 120 }],
  'technical-error': [
    { field: 'pagePath', label: 'Page path', max: 500 },
    { field: 'errorId', label: 'Error ID', max: 80 },
  ],
  'billing-payments': [
    { field: 'transactionReference', label: 'Transaction reference', max: 120 },
    { field: 'amount', label: 'Amount', max: 40 },
    { field: 'transactionDate', label: 'Transaction date', max: 20 },
  ],
};

function TicketIntake() {
  useStartHelpVisit();
  const router = useRouter();
  const { user } = useAuth();
  const { categoryId, articleSlug, courseId: initialCourseId } = useLocalSearchParams<{
    categoryId?: string; articleSlug?: string; courseId?: string;
  }>();
  const { getHelpSessionId, searchArticles, recordedVotes } = useHelpVisit();
  const categories = useHelpRequest(supportService.getCategories, 'Could not load help categories.');
  const [category, setCategory] = useState(typeof categoryId === 'string' ? categoryId : '');
  const [subcategory, setSubcategory] = useState('');
  const [courseId, setCourseId] = useState(typeof initialCourseId === 'string' ? initialCourseId : '');
  const [showForm, setShowForm] = useState(false);
  const [solved, setSolved] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [context, setContext] = useState<Record<string, string>>({});
  const [attachment, setAttachment] = useState<SupportAttachment>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);
  const focused = useRef(false);

  const selected = categories.data?.find(item => item.id === category);
  const categorySlug = selected?.slug;
  const needsCourse = !!selected?.requiresCourse || !!initialCourseId;
  const loadCourses = useCallback(() => needsCourse ? courseService.fetchCourses() : Promise.resolve([]), [needsCourse]);
  const courses = useHelpRequest(loadCourses, 'Could not load your courses.');
  const courseIsAvailable = courses.data?.some(course => course.id === courseId);
  const loadContact = useCallback(() => categorySlug === 'access-login' ? supportService.getContact() : Promise.resolve(null),
    [categorySlug]);
  const contact = useHelpRequest(loadContact, 'Could not load support contact options.');
  const isAccessLogin = categorySlug === 'access-login';
  const blocked = isAccessLogin && contact.data?.accessLoginEnabled !== true;
  const hasTopic = !!selected && !!subcategory;
  const suggestions = useHelpRequest(useCallback(async () => {
    if (!categorySlug || !subcategory) return [];
    const matches = await searchArticles({ q: subcategory, category: categorySlug, limit: 3 });
    return matches.length ? matches : searchArticles({ category: categorySlug, limit: 3 });
  }, [categorySlug, subcategory, searchArticles]), 'Could not load suggested articles.');

  useFocusEffect(useCallback(() => {
    focused.current = true;
    if (suggestions.data?.some(article => recordedVotes.get(article.slug) === true) ||
      (typeof articleSlug === 'string' && selected?.id === categoryId && recordedVotes.get(articleSlug))) setSolved(true);
    return () => { focused.current = false; };
  }, [articleSlug, categoryId, recordedVotes, selected?.id, suggestions.data]));

  const ready = canUseRequesterSupport(user, 'support.create') && hasTopic && !blocked && showForm && !solved
    && (!selected?.requiresCourse || courseIsAvailable) && !!subject.trim() && !!body.trim();

  async function submit() {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setWorking(true);
    setError(undefined);
    try {
      const fields = Object.fromEntries(Object.entries(context).filter(([, value]) => value.trim())
        .map(([key, value]) => [key, key === 'pagePath' ? value.trim().split(/[?#]/, 1)[0] : value.trim()]));
      const helpSessionId = await getHelpSessionId();
      if (!focused.current) return;
      const ticket = await supportService.createTicket({
        categoryId: category, subcategory, subject: subject.trim(), body: body.trim(),
        ...(courseIsAvailable ? { courseId } : {}), helpSessionId, context: fields,
      }, attachment);
      if (focused.current) router.replace({ pathname: '/help/tickets/[id]', params: { id: ticket.id } });
    } catch (error) {
      setError(getErrorMessage(error, 'Could not submit your ticket.'));
    } finally {
      inFlight.current = false;
      setWorking(false);
    }
  }

  function chooseCategory(value: string) {
    if (value === category) return;
    setCategory(value);
    setSubcategory('');
    setContext({});
    setShowForm(false);
    setSolved(false);
  }

  return <>
    {categories.loading ? <LoadingView message="Loading categories…" /> : null}
    {categories.error ? <ErrorBanner message={categories.error} onRetry={categories.retry} /> : null}
    {categories.data ? <>
      <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">What do you need help with?</Text>
      {categories.data.length === 0 ? <Text className="text-neutral-700">No support categories are available.</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        {categories.data.map(item => <Button key={item.id} label={item.name} fullWidth={false}
          variant={category === item.id ? 'secondary' : 'outline'} accessibilityState={{ selected: category === item.id }}
          disabled={working} onPress={() => chooseCategory(item.id)} />)}
      </View>
    </> : null}
    {isAccessLogin && contact.loading ? <LoadingView message="Checking support contact options…" /> : null}
    {blocked && !contact.loading ? <Text accessibilityRole="alert" className="text-neutral-700">
      Access and login ticket intake is currently unavailable. You can still browse the Help Centre.
    </Text> : null}
    {selected && !blocked ? <>
      <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">Choose a topic</Text>
      {selected.subcategories.length === 0 ? <Text className="text-neutral-700">No topics are available in this category.</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        {selected.subcategories.map(topic => <Button key={topic} label={topic} fullWidth={false}
          variant={subcategory === topic ? 'secondary' : 'outline'} accessibilityState={{ selected: subcategory === topic }}
          disabled={working} onPress={() => {
            if (topic === subcategory) return;
            setSubcategory(topic);
            setShowForm(false);
            setSolved(false);
          }} />)}
      </View>
    </> : null}
    {hasTopic && !blocked ? <>
      <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">Suggested articles</Text>
      {suggestions.loading ? <LoadingView message="Loading suggestions…" /> : null}
      {suggestions.error ? <ErrorBanner message={suggestions.error} onRetry={suggestions.retry} /> : null}
      {suggestions.data?.length === 0 ? <Text className="text-neutral-700">No matching articles.</Text> : null}
      {suggestions.data?.map(article => <Button key={article.id} label={article.title} variant="outline" disabled={working}
        onPress={() => router.push({ pathname: '/help/articles/[slug]', params: {
          slug: article.slug, fromIntake: '1', ...(courseId ? { courseId } : {}),
        } })} />)}
      {articleSlug && typeof articleSlug === 'string' && selected?.id === categoryId
        && !suggestions.data?.some(article => article.slug === articleSlug)
        ? <Button label="Reopen the article you came from" variant="ghost" disabled={working}
          onPress={() => router.push({ pathname: '/help/articles/[slug]', params: {
            slug: articleSlug, fromIntake: '1', ...(courseId ? { courseId } : {}),
          } })} /> : null}
      {solved ? <>
        <Text accessibilityLiveRegion="polite" className="text-neutral-700">Glad you found an answer.</Text>
        <Button label="Return to Help Centre" onPress={() => router.dismissTo('/help')} />
      </> : !showForm && !suggestions.loading ? <Button label="I still need help" onPress={() => setShowForm(true)} /> : null}
    </> : null}
    {showForm && hasTopic && !blocked && !solved ? <>
      <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">Tell us what happened</Text>
      {needsCourse ? <>
        <Text className="font-semibold text-neutral-900">{selected?.requiresCourse ? 'Select a course' : 'Related course'}</Text>
        {courses.loading ? <LoadingView message="Loading courses…" /> : null}
        {courses.error ? <ErrorBanner message={courses.error} onRetry={courses.retry} /> : null}
        {courses.data?.length === 0 ? <Text className="text-neutral-700">No enrolled courses are available.</Text> : null}
        {courses.data?.map(course => <Button key={course.id} label={course.title} variant={courseId === course.id ? 'secondary' : 'outline'}
          accessibilityState={{ selected: courseId === course.id }} disabled={working} onPress={() => setCourseId(course.id)} />)}
      </> : null}
      <Input label="Subject" accessibilityLabel="Subject" value={subject} onChangeText={setSubject}
        maxLength={160} editable={!working} />
      <Input label="Describe the issue" accessibilityLabel="Describe the issue" value={body}
        onChangeText={setBody} multiline maxLength={10000} editable={!working} />
      {categorySlug ? contextFields[categorySlug]?.map(({ field, label, max }) => <Input key={field}
        label={`${label} (optional)`} accessibilityLabel={label} value={context[field] ?? ''}
        onChangeText={value => setContext(current => ({ ...current, [field]: value }))}
        maxLength={max} editable={!working} />) : null}
      <SupportAttachmentInput attachment={attachment} onChange={setAttachment} disabled={working} />
      {error ? <ErrorBanner message={error} /> : null}
      <Button label="Submit ticket" disabled={!ready} loading={working} onPress={() => { void submit(); }} />
    </> : null}
  </>;
}

export default function NewTicketScreen() {
  return <RequesterScreen title="Contact support" permission="support.create"><TicketIntake /></RequesterScreen>;
}
