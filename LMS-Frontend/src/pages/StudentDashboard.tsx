import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { catalogueCourse, catalogueCourseSlug } from '../utils/courseCatalogue';
import { CourseInvitationCard } from '../components/dashboard/CourseInvitationCard';
import { useAuth } from '../context/useAuth';
import { useData } from '../context/DataContext';
import { Button } from '../components/Button';
import { quizService } from '../services/quizService';
import { courseService } from '../services/courseService';
import { courseCompletionService } from '../services/courseCompletionService';
import type { QuizCompletion } from '../types/quiz';
import type { CourseProgress, NftApplication } from '../types/api';
import type { Course } from '../types/course';
import { AnnouncementsPanel } from '../components/AnnouncementsPanel';
import StudentWalletStatusCard from '../components/StudentWalletStatusCard';
import QuickActionsGrid from '../components/dashboard/QuickActionsGrid';
import DashboardHero from '../components/dashboard/DashboardHero';
import RecentSubmissionsCard from '../components/dashboard/RecentSubmissionsCard';
import EngagementStats from '../components/dashboard/EngagementStats';
import NftBadgesSection from '../components/dashboard/NftBadgesSection';
import LmsCertificatesSection from '../components/dashboard/LmsCertificatesSection';
import OnboardingChecklist from '../components/dashboard/OnboardingChecklist';
import CertEligibilitySection from '../components/dashboard/CertEligibilitySection';
import { StudentRewardsPanel } from '../components/StudentRewardsPanel';
import { InvitationRequests } from '../components/InvitationRequests';
import { getErrorMessage } from '../utils/apiError';
import { SuspendedCoursesNote } from '../components/CourseArchive';

const StudentDashboardContent: React.FC = () => {
  const { user } = useAuth();
  const location = useLocation();
  const { submissions, submissionsLoading, submissionsError, fetchSubmissions } = useData();
  const isRewardsSection = location.pathname.includes('/rewards');

  // Quiz completions — needed by checklist + stats + engagement hint
  const [quizCompletions, setQuizCompletions] = useState<QuizCompletion[] | null>(null);
  // W09-R3: track quiz load failure so stats and checklist don't show a false zero.
  const [quizCompletionsError, setQuizCompletionsError] = useState<string | null>(null);
  const [quizRetryCount, setQuizRetryCount] = useState(0);
  const retryLoadQuizCompletions = useCallback(() => setQuizRetryCount((c) => c + 1), []);

  // Course data — needed by cert eligibility + checklist (D1: orchestrator owns fetch)
  const [courses, setCourses] = useState<Course[]>([]);
  const [coursesLoading, setCoursesLoading] = useState(true);
  const [learningLoading, setLearningLoading] = useState(true);
  // W09-R3: track course load failure so cert section and checklist don't silently hide.
  const [coursesError, setCoursesError] = useState<string | null>(null);
  const [coursesRetryCount, setCoursesRetryCount] = useState(0);
  const retryLoadCourses = useCallback(() => setCoursesRetryCount((c) => c + 1), []);

  const [progressMap, setProgressMap] = useState<Record<string, CourseProgress>>({});
  const [appStatusMap, setAppStatusMap] = useState<Record<string, NftApplication | null>>({});
  // W09-R3: track per-course progress load failures so CertEligibilitySection
  // doesn't falsely claim 'not_eligible' when progress data is unknown.
  const [progressErrorIds, setProgressErrorIds] = useState<Set<string>>(new Set());
  // W09-R4: track per-course application fetch failures separately from a confirmed empty result.
  // Prevents unknown status from being treated as "no application".
  const [appErrorIds, setAppErrorIds] = useState<Set<string>>(new Set());
  // W09-R5: track per-course application fetches that are in-flight (retry pending).
  // Prevents the retry window from briefly treating unknown status as "no application":
  // setAppErrorIds(new Set()) was eager (W09-R4), clearing the guard before the request
  // settled. appLoadingIds replaces that eager clear — errors stay visible until settled.
  const [appLoadingIds, setAppLoadingIds] = useState<Set<string>>(new Set());
  const [appRetryCount, setAppRetryCount] = useState(0);
  const retryLoadApplications = useCallback(() => setAppRetryCount((c) => c + 1), []);

  useEffect(() => {
    fetchSubmissions({view: 'own'});
  }, [fetchSubmissions]);

  useEffect(() => {
    const uid = user?.id;
    if (!uid) return;
    let cancelled = false;
    setQuizCompletionsError(null);
    quizService
      .getCompletionsForUser(uid)
      .then((list) => {
        if (!cancelled) setQuizCompletions(list);
      })
      .catch((err) => {
        // W09-R3: leave quizCompletions null on failure — do not map to [] which
        // would falsely claim no quizzes attempted.
        if (!cancelled) setQuizCompletionsError(getErrorMessage(err, 'Could not load quiz history.'));
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, quizRetryCount]);

  // Load enrolled courses + progress + existing application status
  useEffect(() => {
    if (!user) {
      setLearningLoading(false);
      setCoursesLoading(false);
      return;
    }
    let cancelled = false;
    setCoursesError(null);
    setCoursesLoading(true);
    setLearningLoading(true);
    courseService.fetchCourses({access: 'enrolled'}).then(async (list) => {
      if (cancelled) return;
      setCourses(list);
      const progress = Promise.all(list.map(async ({ id }) => {
        try {
          return { id, value: await courseCompletionService.getCourseProgress(id) };
        } catch {
          return { id, failed: true };
        }
      })).then(results => {
        if (cancelled) return;
        const newProgress: Record<string, CourseProgress> = {};
        const failedIds = new Set<string>();
        for (const { id, value, failed } of results) {
          if (value) newProgress[id] = value;
          if (failed) failedIds.add(id);
        }
        setProgressMap(newProgress);
        setProgressErrorIds(failedIds);
        setLearningLoading(false);
      });
      const applications = Promise.all(list.map(async ({ id }) => {
        try {
          const apps = await courseCompletionService.getCourseApplications(id, 'own');
          return { id, value: apps[0] ?? null };
        } catch {
          return { id, failed: true };
        }
      })).then(results => {
        if (cancelled) return;
        const newApps: Record<string, NftApplication | null> = {};
        const newAppErrorIds = new Set<string>();
        for (const { id, value, failed } of results) {
          if (failed) newAppErrorIds.add(id);
          else newApps[id] = value ?? null;
        }
        // W09-R7: use a functional update instead of a full replace so that a
        // committed mutation result (handleAppStatusChange) or 409 re-fetch that
        // resolved before a same-user auth-refresh-triggered courses-effect fetch
        // is not silently wiped by a stale empty server read. Preserve prev[id]
        // when the server returns null but prev already has a non-null confirmed
        // status — the same guard used by the W09-R5 app-retry merge effect.
        setAppStatusMap((prev) => {
          const merged: Record<string, NftApplication | null> = { ...newApps };
          for (const id of Object.keys(newApps)) {
            if (newApps[id] === null && prev[id] != null) {
              merged[id] = prev[id];
            }
          }
          return merged;
        });
        setAppErrorIds(newAppErrorIds);
      });
      await Promise.all([progress, applications]);
    }).catch((err) => {
      // W09-R3: surface course load failure instead of silently swallowing it.
      if (!cancelled) {
        setCoursesError(getErrorMessage(err, 'Could not load courses.'));
        setLearningLoading(false);
      }
    }).finally(() => {
      if (!cancelled) setCoursesLoading(false);
    });
    return () => { cancelled = true; };
  }, [user, coursesRetryCount]);

  // W09-R4/R5: app retry effect — triggered by appRetryCount > 0 only (initial fetch is
  // handled by the course effect above). Scoped to application fetches so retrying a
  // failed app check does not also re-fetch courses and progress data.
  //
  // W09-R5: replaces the eager setAppErrorIds(new Set()) with appLoadingIds so the
  // unknown/error state is maintained throughout the in-flight window. appErrorIds is
  // only updated when results settle — not before.
  // The retry reads the failed IDs at the moment it runs; keyed on them it would retry again every time they change.
  const appErrorIdsRef = useRef(appErrorIds);
  useEffect(() => { appErrorIdsRef.current = appErrorIds; }, [appErrorIds]);
  useEffect(() => {
    if (!user || courses.length === 0 || appRetryCount === 0) return;
    let cancelled = false;
    // Only retry courses whose application fetch previously failed — courses with a confirmed
    // status are not disturbed. This avoids one course's stalled retry blocking a
    // neighbouring course that already has a known (button-eligible) status.
    const coursesToRetry = courses.filter((c) => appErrorIdsRef.current.has(c.id));
    if (coursesToRetry.length === 0) return;
    // Mark only the failed courses as loading — do NOT clear appErrorIds yet.
    // Errors remain visible until the retry settles so the UI never briefly
    // treats an unknown application status as "no application".
    setAppLoadingIds(new Set(coursesToRetry.map((c) => c.id)));
    Promise.all(
      coursesToRetry.map(async (c) => {
        const apps = await courseCompletionService.getCourseApplications(c.id, 'own').then(
          (a) => ({ ok: true as const, value: a }),
          () => ({ ok: false as const, value: null }),
        );
        return { id: c.id, apps };
      })
    ).then((results) => {
      if (cancelled) return;
      const newApps: Record<string, NftApplication | null> = {};
      const retriedErrorIds = new Set<string>();
      for (const { id, apps } of results) {
        if (apps.ok) {
          newApps[id] = apps.value.length > 0 ? apps.value[0] : null;
        } else {
          retriedErrorIds.add(id);
        }
      }
      // Merge: preserves statuses committed via handleAppStatusChange (successful apply
      // or 409 recovery). W09-R5: also prevents a stale empty result from overwriting a
      // confirmed non-null status set by a later mutation.
      setAppStatusMap((prev) => {
        const merged: Record<string, NftApplication | null> = { ...prev, ...newApps };
        for (const id of Object.keys(merged)) {
          // Don't let an empty retry result overwrite a status committed by a later mutation.
          if (newApps[id] === null && prev[id] != null) {
            merged[id] = prev[id];
          }
        }
        return merged;
      });
      // Update errors: remove retried courses that succeeded, keep those that failed.
      // Scoped update: only touch the IDs we actually retried so unrelated errors are preserved.
      setAppErrorIds((prev) => {
        const next = new Set(prev);
        for (const { id, apps } of results) {
          if (apps.ok) {
            next.delete(id);
          } else {
            next.add(id);
          }
        }
        return next;
      });
      setAppLoadingIds(new Set());
    });
    return () => {
      cancelled = true;
      // Clear loading state on cleanup — covers both unmount and dependency change
      // (user identity switch or courses list update) so stale indicators don't leak
      // into a new identity's or a fresh courses-load's view.
      setAppLoadingIds(new Set());
    };
  }, [user, courses, appRetryCount]);

  const quizPassed = useMemo(() => (quizCompletions ?? []).filter((c) => c.passed).length, [quizCompletions]);

  const handleAppStatusChange = (courseId: string, app: NftApplication) => {
    setAppStatusMap((m) => ({ ...m, [courseId]: app }));
  };

  if (isRewardsSection) {
    return (
      <div className="pb-10 space-y-6">
        <h1 className="text-xl font-bold text-neutral-900">My Rewards</h1>
        <InvitationRequests />
        <StudentRewardsPanel />
      </div>
    );
  }

  const params = new URLSearchParams(location.search);
  const invite = params.get('invite');
  const catalogue = catalogueCourse(params.get('catalogue'));

  return (
    <div className="pb-10 space-y-8">
      {invite && user && <CourseInvitationCard key={invite} token={invite} email={user.email} />}
      <InvitationRequests>
        {catalogue && (
          <p className="rounded-lg border border-neutral-200 p-4 text-sm text-neutral-700">
            Looking for <strong>{catalogue.name}</strong>? Check My courses if you’ve already joined, or return to <Link to={'/enrol?course=' + catalogueCourseSlug(catalogue)} className="font-semibold text-accent-teal underline">course enrolment</Link>.
          </p>
        )}
        <DashboardHero userId={user?.id} userName={user?.name ?? 'there'} courses={courses}
          progress={progressMap} loading={learningLoading} error={coursesError} onRetry={retryLoadCourses} />
        {submissionsLoading ? <p role="status" className="text-neutral-600">Loading recent submissions…</p>
          : submissionsError ? (
            <div className="rounded-lg border border-red-200 p-4">
              <p role="alert" className="text-red-800">We couldn’t load your recent submissions.</p>
              <Button type="button" variant="outline" className="mt-2" onClick={() => fetchSubmissions({view: 'own'})}>Try again</Button>
            </div>
          ) : <RecentSubmissionsCard submissions={submissions} />}
        <AnnouncementsPanel isAdmin={false} />
      </InvitationRequests>
      {/* A course of mine that was suspended is hidden from my list; say so, and name its newer version. */}
      <SuspendedCoursesNote />
      {user && <StudentWalletStatusCard user={user} />}

      {user?.id && (
        <OnboardingChecklist
          userId={user.id}
          walletConnected={Boolean(user.walletAddress)}
          // W09-R3: pass null for course/quiz-dependent steps when their data is unavailable,
          // so failed loads do not falsely show prerequisites as incomplete.
          enrolled={coursesError ? null : courses.length > 0}
          // W09-R4: three-state derivation for hasCompletedLesson.
          // confirmed positive: any progress shows completedLessonItems > 0 (even if others failed).
          // confirmed negative: all progress loaded with none completed.
          // unknown (null): no confirmed positive AND any progress fetch failed.
          hasCompletedLesson={
            coursesError
              ? null
              : Object.values(progressMap).some((p) => p.completedLessonItems > 0)
                ? true
                : progressErrorIds.size > 0
                  ? null
                  : false
          }
          quizPassed={quizCompletionsError ? null : quizPassed > 0}
          // W09-R4/R5: three-state derivation for hasApplied.
          // confirmed positive: any app found in appStatusMap (even if others errored/loading).
          // confirmed negative: all apps loaded with none found, none loading.
          // unknown (null): no confirmed positive AND any fetch errored OR is still in flight.
          hasApplied={
            coursesError
              ? null
              : Object.values(appStatusMap).some((app) => app !== null)
                ? true
                : (appErrorIds.size > 0 || appLoadingIds.size > 0)
                  ? null
                  : false
          }
        />
      )}

      <QuickActionsGrid />

      <NftBadgesSection walletAddress={user?.walletAddress} />

      <LmsCertificatesSection />

      <CertEligibilitySection
        userWalletAddress={user?.walletAddress}
        courses={courses}
        coursesLoading={coursesLoading}
        coursesError={coursesError}
        onRetryLoadCourses={retryLoadCourses}
        progressMap={progressMap}
        progressErrorIds={progressErrorIds}
        appStatusMap={appStatusMap}
        appErrorIds={appErrorIds}
        appLoadingIds={appLoadingIds}
        onRetryLoadApplications={retryLoadApplications}
        onAppStatusChange={handleAppStatusChange}
      />

      <EngagementStats
        submissions={submissions}
        quizCompletions={quizCompletions}
        quizCompletionsError={quizCompletionsError}
        onRetryLoadQuizCompletions={retryLoadQuizCompletions}
      />
    </div>
  );
};

// Same-user auth refreshes retain state, but an identity change must discard
// the previous student's course and application state and in-flight callbacks.
const StudentDashboard: React.FC = () => {
  const { user } = useAuth();
  return <StudentDashboardContent key={user?.id ?? 'signed-out'} />;
};

export default StudentDashboard;
