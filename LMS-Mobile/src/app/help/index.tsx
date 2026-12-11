import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorBanner } from '@/components/ErrorBanner';
import { SignedOutSupportLink } from '@/components/SignedOutSupportLink';
import { LoadingView } from '@/components/LoadingView';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Screen } from '@/components/ui/Screen';
import { useHelpVisit, useStartHelpVisit } from '@/context/HelpVisitContext';
import { useAuth } from '@/context/AuthContext';
import { useHelpRequest } from '@/hooks/useHelpRequest';
import { supportService } from '@/services/supportService';
import { canUseRequesterSupport, mobileHome } from '@/utils/authorization';
import { backOr } from '@/utils/navigation';

export default function HelpCentreScreen() {
  useStartHelpVisit();
  const { searchArticles } = useHelpVisit();
  const { courseId, category: initialCategory } = useLocalSearchParams<{ courseId?: string; category?: string }>();
  const { user } = useAuth();
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(typeof initialCategory === 'string' ? initialCategory : '');
  const loadContact = useCallback(() => user ? Promise.resolve(null) : supportService.getContact(), [user]);
  const contact = useHelpRequest(loadContact, 'Could not load support contact options.');
  const categories = useHelpRequest(supportService.getCategories, 'Could not load help categories.');
  const loadArticles = useCallback(
    () => searchArticles({ q: query || undefined, category: category || undefined }),
    [query, category, searchArticles],
  );
  const articles = useHelpRequest(loadArticles, 'Could not load help articles.');
  const submitSearch = () => setQuery(search.trim());

  return <Screen edges={['top', 'bottom', 'left', 'right']}>
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
      contentContainerClassName="w-full max-w-2xl self-center gap-4 p-4 pb-8">
      <Button label="Back" variant="ghost" fullWidth={false} className="self-start"
        onPress={() => backOr(router, mobileHome(user))} />
      <Text accessibilityRole="header" className="text-2xl font-bold text-neutral-900">Help Centre</Text>
      {canUseRequesterSupport(user, 'support.view_own') || canUseRequesterSupport(user, 'support.create') ? (
        <View className="gap-2">
          {canUseRequesterSupport(user, 'support.view_own') ? <Button label="My tickets" variant="outline"
            onPress={() => router.push('/help/tickets')} /> : null}
          {canUseRequesterSupport(user, 'support.create') ? <Button label="Contact support" variant="outline"
            onPress={() => router.push({ pathname: '/help/new', params: {
              categoryId: categories.data?.find(item => item.slug === category)?.id,
              ...(typeof courseId === 'string' ? { courseId } : {}),
            } })} /> : null}
        </View>
      ) : null}
      {!user && contact.data?.signedOutUrl ? <SignedOutSupportLink url={contact.data.signedOutUrl} /> : null}
      <Input label="Search help articles" accessibilityLabel="Search help articles" value={search}
        onChangeText={setSearch} onSubmitEditing={submitSearch} maxLength={200} returnKeyType="search" />
      <Button label="Search" onPress={submitSearch} />

      <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">Categories</Text>
      {categories.loading ? <LoadingView message="Loading categories…" /> : null}
      {categories.error ? <ErrorBanner message={categories.error} onRetry={categories.retry} /> : null}
      {categories.data?.length === 0 ? <Text className="text-neutral-700">No categories available.</Text> : null}
      {categories.data && categories.data.length > 0 ? <View className="flex-row flex-wrap gap-2">
        <Button label="All topics" variant={category === '' ? 'secondary' : 'outline'} fullWidth={false}
          accessibilityState={{ selected: category === '' }} onPress={() => setCategory('')} />
        {categories.data.map(item => <Button key={item.id} label={item.name} fullWidth={false}
          variant={category === item.slug ? 'secondary' : 'outline'}
          accessibilityState={{ selected: category === item.slug }} onPress={() => setCategory(item.slug)} />)}
      </View> : null}

      <Text accessibilityRole="header" className="text-lg font-bold text-neutral-900">Articles</Text>
      {articles.loading ? <LoadingView message="Loading articles…" /> : null}
      {articles.error ? <ErrorBanner message={articles.error} onRetry={articles.retry} /> : null}
      {articles.data?.length === 0 ? <EmptyState icon="search-outline" title="No articles found"
        message="Try a different search or category." /> : null}
      {articles.data?.map(article => <Pressable key={article.id} accessibilityRole="link"
        className="min-h-[48px] justify-center rounded-xl border border-neutral-200 bg-white px-4 py-3 active:bg-neutral-100"
        onPress={() => router.push({
          pathname: '/help/articles/[slug]',
          params: { slug: article.slug, ...(typeof courseId === 'string' ? { courseId } : {}) },
        })}>
        <Text className="font-semibold text-neutral-900">{article.title}</Text>
      </Pressable>)}
    </ScrollView>
  </Screen>;
}
