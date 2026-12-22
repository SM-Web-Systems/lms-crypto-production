import { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, Pressable, RefreshControl } from 'react-native';
import { useRouter } from 'expo-router';
import { Button } from '@/components/ui/Button';
import { Ionicons } from '@expo/vector-icons';
import { useLessonProgress } from '@/hooks/useLessonProgress';
import { useSavedProgress } from '@/hooks/useSavedProgress';
import { mergeProgress } from '@/utils/savedProgress';
import { courseService } from '@/services/courseService';
import { getManagedVideoLessons, type ManagedVideoLesson } from '@/services/courseVideoService';
import { mergeManagedVideos } from '@/utils/managedVideos';
import { MaterialViewer } from '@/components/MaterialViewer';
import { LoadingView } from '@/components/LoadingView';
import { ErrorBanner } from '@/components/ErrorBanner';
import { EmptyState } from '@/components/EmptyState';
import { KeyboardAvoid } from '@/components/KeyboardAvoid';
import { useInScreenBack } from '@/utils/navigation';
import { OfflineLearningPanel } from '@/components/OfflineLearningPanel';
import { getCourseWeeks, type Course, type CourseItem, type CourseSection } from '@/types/course';
import { getErrorMessage } from '@/utils/apiError';
import { brand } from '@/theme/colors';
import { useAuth } from '@/context/AuthContext';

const isConnectionError = (message: string) => /^Unable to reach the server|^The request took too long/.test(message);

export default function CourseScreen() {
  const router = useRouter();
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  // Imported videos the LMS plays itself come from the content manifest, not the course's sections. Offline,
  // the request fails and the course shows only what it has, so these videos stay out of saved copies.
  const [managedVideos, setManagedVideos] = useState<Record<string, ManagedVideoLesson[]>>({});
  useEffect(() => {
    if (!selectedCourseId) return;
    const controller = new AbortController();
    getManagedVideoLessons(selectedCourseId, controller.signal)
      .then((videos) => { if (!controller.signal.aborted) setManagedVideos((prev) => ({ ...prev, [selectedCourseId]: videos })); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [selectedCourseId]);
  const selectedCourse = useMemo(() => {
    const course = courses.find((entry) => entry.id === selectedCourseId) ?? null;
    return course ? mergeManagedVideos(course, managedVideos[course.id]) : null;
  }, [courses, selectedCourseId, managedVideos]);
  const learning = useLessonProgress(selectedCourse?.id);
  // Until the server's progress loads (it never does offline), show the progress saved with the offline copy.
  const savedProgress = useSavedProgress(selectedCourse?.id, learning.loading);
  const records = useMemo(() => learning.loading ? mergeProgress(savedProgress, learning.records) : learning.records,
    [learning.loading, learning.records, savedProgress]);
  const [selectedWeekId, setSelectedWeekId] = useState<string | null>(null);
  const [selectedMaterial, setSelectedMaterial] = useState<{ section: CourseSection; item: CourseItem } | null>(null);
  const { sessionError } = useAuth();

  const load = useCallback(async () => {
    setError(null);
    try {
      const list = await courseService.fetchCourses();
      setCourses(list);
      setSelectedCourseId((current) => list.some((course) => course.id === current) ? current : list.length === 1 ? list[0].id : null);
    } catch (e) {
      setError(getErrorMessage(e, 'Could not load courses.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // The session banner already says when the server is unreachable; don't repeat it on this screen,
  // and reload once the session reconnects so the course list does not stay stale.
  const courseError = error && error !== sessionError ? error : null;
  const progressError = learning.error && learning.error !== sessionError ? learning.error : null;
  const [hadSessionError, setHadSessionError] = useState(false);
  useEffect(() => {
    if (sessionError) setHadSessionError(true);
    else if (hadSessionError) {
      setHadSessionError(false);
      if (error) void load();
      if (learning.error) void learning.refresh();
    }
  }, [sessionError, hadSessionError, error, load, learning]);

  const weeks = useMemo(() => (selectedCourse ? getCourseWeeks(selectedCourse) : []), [selectedCourse]);
  const activeWeek = weeks.find((w) => w.id === selectedWeekId) ?? weeks[0] ?? null;

  // Reconcile selections with refreshed course content and enrollment changes.
  useEffect(() => {
    setSelectedMaterial(null);
    setSelectedWeekId(null);
  }, [selectedCourseId]);

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([load(), learning.refresh()]);
    setSelectedMaterial(null);
    setRefreshing(false);
  };

  // Android Back: lesson -> course materials -> course list, before leaving the tab.
  const flushProgress = learning.flush;
  const stepBack = useCallback(() => {
    if (selectedMaterial) { void flushProgress(); setSelectedMaterial(null); return true; }
    if (selectedCourseId && courses.length > 1) { setSelectedCourseId(null); setSelectedWeekId(null); return true; }
    return false;
  }, [selectedMaterial, selectedCourseId, courses.length, flushProgress]);
  useInScreenBack(stepBack);

  if (loading && !refreshing) return <LoadingView message="Loading courses…" />;

  if (selectedMaterial && selectedCourse) {
    return (
      <KeyboardAvoid><ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" className="flex-1 bg-neutral-50" contentContainerClassName="p-4">
        {progressError ? <ErrorBanner message={progressError} onRetry={learning.refresh} /> : null}
        {/* Wait for server progress before opening a lesson, except with no connection: progress cannot arrive then,
            and the lesson can still show the copy saved for offline use (its progress syncs when back online). */}
        {learning.loading && !(learning.error && isConnectionError(learning.error)) ? <>
          {!progressError && !learning.error ? <LoadingView message="Loading lesson progress…" /> : null}
          <Pressable onPress={() => setSelectedMaterial(null)} accessibilityRole="button" className="min-h-[44px] justify-center self-start"><Text className="font-semibold text-neutral-800">Back to materials</Text></Pressable>
        </> : <MaterialViewer
          key={`${selectedCourse.id}:${selectedMaterial.item.id}`}
          courseId={selectedCourse.id}
          weekId={activeWeek?.id}
          progress={learning.records[selectedMaterial.item.id]}
          onComplete={() => learning.complete(selectedMaterial.item.id)}
          onProgress={(position, percent) => { void learning.progress(selectedMaterial.item.id, position, percent); }}
          onAssessmentSubmitted={() => { void learning.refresh(); }}
          section={selectedMaterial.section}
          item={selectedMaterial.item}
          onClose={() => { void learning.flush(); setSelectedMaterial(null); }}
        />}
      </ScrollView></KeyboardAvoid>
    );
  }

  return (
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
      className="flex-1 bg-neutral-50"
      contentContainerClassName="p-4 gap-4 pb-8"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.accent.teal} />}>
      {courseError ? <ErrorBanner message={courseError} onRetry={load} /> : null}
      {progressError ? <ErrorBanner message={progressError} onRetry={learning.refresh} /> : null}
      <OfflineLearningPanel courseId={selectedCourse?.id} />

      {!selectedCourse ? (
        <>
          <Text className="text-lg font-bold text-neutral-900">Your courses</Text>
          {courses.length === 0 && error ? null : courses.length === 0 ? (
            <EmptyState icon="book-outline" title="No courses yet" message="Courses will appear here once you're enrolled." />
          ) : (
            courses.map((course) => (
              <Pressable
                key={course.id}
                accessibilityRole="button"
                onPress={() => {
                  setSelectedCourseId(course.id);
                  const w = getCourseWeeks(course);
                  setSelectedWeekId(w[0]?.id ?? null);
                }}
                className="rounded-2xl border border-neutral-200 bg-white p-4 active:opacity-90">
                <Text className="text-lg font-bold text-neutral-900">{course.title}</Text>
                {course.description ? <Text className="mt-1 text-sm text-neutral-600">{course.description}</Text> : null}
                <View className="mt-3 flex-row items-center gap-1">
                  <Text className="text-sm font-semibold text-accent-teal">Open course</Text>
                  <Ionicons name="chevron-forward" size={16} color={brand.accent.teal} />
                </View>
              </Pressable>
            ))
          )}
        </>
      ) : (
        <>
          <Pressable
            onPress={() => {
              if (courses.length > 1) {
                setSelectedCourseId(null);
                setSelectedWeekId(null);
              }
            }}
            disabled={courses.length <= 1}
            accessibilityRole={courses.length > 1 ? 'button' : undefined}
            className="min-h-[44px] flex-row items-center gap-2 self-start">
            {courses.length > 1 ? <Ionicons name="arrow-back" size={18} color={brand.primary.dark} /> : null}
            <Text className="text-xl font-bold text-neutral-900">{selectedCourse.title}</Text>
          </Pressable>
          {selectedCourse.description ? <Text className="text-sm text-neutral-600">{selectedCourse.description}</Text> : null}

          <Button label="Get help" variant="outline" fullWidth={false} className="self-start"
            onPress={() => router.push({ pathname: '/help', params: { courseId: selectedCourse.id } })} />

          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="-mx-1">
            <View className="flex-row gap-2 px-1">
              {weeks.map((week) => (
                <Pressable
                  key={week.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: activeWeek?.id === week.id }}
                  onPress={() => setSelectedWeekId(week.id)}
                  className={`rounded-full px-4 py-2 ${activeWeek?.id === week.id ? 'bg-accent-teal' : 'bg-white border border-neutral-200'}`}>
                  <Text className={`text-sm font-semibold ${activeWeek?.id === week.id ? 'text-white' : 'text-neutral-700'}`}>
                    {week.title}
                  </Text>
                </Pressable>
              ))}
            </View>
          </ScrollView>

          {!activeWeek || activeWeek.sections.length === 0 ? (
            <EmptyState icon="folder-open-outline" title="No materials yet" message="This week has no content yet." />
          ) : (
            activeWeek.sections.map((section) => (
              <View key={section.id} className="rounded-2xl border border-neutral-200 bg-white p-4">
                <Text className="font-bold text-neutral-900">{section.title}</Text>
                {section.objective ? <Text className="mt-1 text-sm text-neutral-500">{section.objective}</Text> : null}
                {section.outcome ? <Text className="mt-1 text-sm text-neutral-500">{section.outcome}</Text> : null}
                <View className="mt-3 gap-2">
                  {[...section.items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((item) => (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityLabel={`${item.title}, ${item.type}, ${records[item.id]?.completedAt ? 'completed' : 'not completed'}`}
                      onPress={() => setSelectedMaterial({ section, item })}
                      className="flex-row items-center gap-3 rounded-xl border border-neutral-100 bg-neutral-50 p-3 active:opacity-80">
                      <View className="h-9 w-9 items-center justify-center rounded-lg bg-primary-50">
                        <Ionicons
                          name={item.type === 'video' ? 'play-circle-outline' : item.type === 'audio' ? 'headset-outline' : item.type === 'quiz' ? 'clipboard-outline' : item.type === 'assignment' ? 'cloud-upload-outline' : item.type === 'download' ? 'download-outline' : item.type === 'pdf' || item.type === 'text' ? 'document-text-outline' : 'link-outline'}
                          size={20}
                          color={brand.accent.teal}
                        />
                      </View>
                      <View className="flex-1">
                        <Text className="font-medium text-neutral-900">{item.title}</Text>
                        <Text className="text-xs capitalize text-neutral-400">{item.type}</Text>
                        <Text className="text-xs text-accent-teal">{records[item.id]?.completedAt ? 'Completed' : records[item.id]?.progressPct ? `${records[item.id].progressPct}% in progress` : 'Not completed'}</Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color={brand.neutral[400]} />
                    </Pressable>
                  ))}
                </View>
              </View>
            ))
          )}
        </>
      )}
    </ScrollView>
  );
}
