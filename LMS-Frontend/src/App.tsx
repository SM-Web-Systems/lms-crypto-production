import React, { Suspense, useEffect, useRef } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useNavigate, useLocation, Link } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { useAuth } from './context/useAuth';
import { DataProvider } from './context/DataContext';
import { ThemeProvider } from './context/ThemeContext';
import Layout from './components/Layout';
import Login from './pages/Login';
import SignUp from './pages/SignUp';
import Landing from './pages/Landing';
import CourseEnrolment from './pages/CourseEnrolment';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import RewardClaimReturn from './pages/RewardClaimReturn';
import SsoCallback from './pages/SsoCallback';
import CertificateVerification from './pages/CertificateVerification';
import CertificatePdfView from './pages/CertificatePdfView';
import { UserRoleManager } from './components/UserRoleManager';
import { Loader2 } from 'lucide-react';
import { rememberSsoReturn, resumeSsoReturn, ssoReturnFor } from './utils/ssoReturn';
import { ToastProvider } from './components/ToastProvider';
import { ErrorBoundary } from './components/ErrorBoundary';
import { availableWorkspaces, canAccessPath, homeForUser } from './utils/authorization';
import { signOutToLogin } from './utils/signOut';
import type { User, Workspace } from './types/api';

// Lazy-loaded pages — split into separate chunks per route
const Messages = React.lazy(() => import('./pages/Messages'));
const Profile = React.lazy(() => import('./pages/Profile'));
const CourseMembers = React.lazy(() => import('./pages/CourseMembers'));
const StudentDashboard = React.lazy(() => import('./pages/StudentDashboard'));
const StudentSubmissions = React.lazy(() => import('./pages/StudentSubmissions'));
const StudentPayments = React.lazy(() => import('./pages/StudentPayments'));
const BadgeGallery = React.lazy(() => import('./pages/BadgeGallery'));
const StudentDocuments = React.lazy(() => import('./pages/StudentDocuments'));
const StudentCourse = React.lazy(() => import('./pages/StudentCourse'));
const HelpLayout = React.lazy(() => import('./components/HelpLayout'));
const HelpCenter = React.lazy(() => import('./pages/HelpCenter'));
const HelpArticle = React.lazy(() => import('./pages/HelpArticle'));
const Forum = React.lazy(() => import('./pages/Forum'));
const StudentQuizzes = React.lazy(() => import('./pages/StudentQuizzes'));
const StudentProgress = React.lazy(() => import('./pages/StudentProgress'));
const NotificationSettings = React.lazy(() => import('./pages/NotificationSettings'));
const SupportNew = React.lazy(() => import('./pages/SupportNew'));
const MyTickets = React.lazy(() => import('./pages/MyTickets'));
const SupportQueue = React.lazy(() => import('./pages/SupportQueue'));
const SupportContactRequests = React.lazy(() => import('./pages/SupportContactRequests'));
const Contact = React.lazy(() => import('./pages/Contact'));
const TicketDetail = React.lazy(() => import('./pages/TicketDetail'));
const AdminDashboard = React.lazy(() => import('./pages/AdminDashboard'));
const AdminHelpArticles = React.lazy(() => import('./pages/AdminHelpArticles'));
const AdminStudents = React.lazy(() => import('./pages/AdminStudents'));
const AdminSubmissions = React.lazy(() => import('./pages/AdminSubmissions'));
const AdminDocuments = React.lazy(() => import('./pages/AdminDocuments'));
const AdminCourse = React.lazy(() => import('./pages/AdminCourse'));
const AdminQuizzes = React.lazy(() => import('./pages/AdminQuizzes'));
const AdminCertificates = React.lazy(() => import('./pages/AdminCertificates'));
const AdminAuditLog = React.lazy(() => import('./pages/AdminAuditLog'));
const AdminRewards = React.lazy(() => import('./pages/AdminRewards'));
const AdminPlatformCredit = React.lazy(() => import('./pages/AdminPlatformCredit'));
const SponsorDashboard = React.lazy(() => import('./pages/SponsorDashboard'));
const LecturerDashboard = React.lazy(() => import('./pages/LecturerDashboard'));
const LecturerCourseStudents = React.lazy(() => import('./pages/LecturerCourseStudents'));
const LecturerSubmissions = React.lazy(() => import('./pages/LecturerSubmissions'));
const LecturerCertificates = React.lazy(() => import('./pages/LecturerCertificates'));
const TADashboard = React.lazy(() => import('./pages/TADashboard'));
const EmployerDashboard = React.lazy(() => import('./pages/EmployerDashboard'));
const ParentDashboard = React.lazy(() => import('./pages/ParentDashboard'));
const ParentGroups = React.lazy(() => import('./pages/ParentGroups'));
const TeacherDashboard = React.lazy(() => import('./pages/TeacherDashboard'));

export const AccessDenied: React.FC = () => {
  const { user, logout } = useAuth();
  return <div className="p-8 space-y-4" role="alert"><h1 className="text-xl font-bold">Access unavailable</h1>
    <p>Your current access does not include this page. Contact your administrator if you need access.</p>
    <div className="flex flex-wrap items-center gap-4">
      {availableWorkspaces(user).length > 0 && <Link className="font-medium text-accent-teal underline" to={homeForUser(user)}>Return to your workspace</Link>}
      {/* UX-025: a user with no workspace has no Layout, so this is their only way to switch account. */}
      <button type="button" className="font-medium text-accent-teal underline" onClick={() => { void signOutToLogin(logout); }}>Sign out</button>
    </div></div>;
};

export const PageNotAvailable: React.FC = () => {
  const { user, isAuthenticated, isLoading } = useAuth();
  if (isLoading) return <LoadingScreen />;
  const body = <div className="max-w-xl p-8 space-y-4">
    <h1 className="text-xl font-bold text-neutral-900">This page is not available</h1>
    <p className="text-neutral-600">It is not built yet, or the link is wrong.</p>
    <div className="flex gap-4">
      <Link className="font-medium text-accent-teal underline" to={isAuthenticated && user ? homeForUser(user) : '/'}>Go to your home page</Link>
      {!isAuthenticated && <Link className="font-medium text-accent-teal underline" to="/login">Sign in</Link>}
    </div>
  </div>;
  return isAuthenticated && user ? <Layout>{body}</Layout> : body;
};

const LoadingScreen: React.FC = () => (
  <div className="min-h-screen bg-gray-50 flex items-center justify-center">
    <div className="text-center">
      <Loader2 className="h-12 w-12 animate-spin text-primary-600 mx-auto" />
      <p className="mt-4 text-gray-600">Loading...</p>
    </div>
  </div>
);

export const ProtectedRoute: React.FC<{
  children: React.ReactNode;
  allowedWorkspace?: Workspace;
  allowedWorkspaces?: Workspace[];
}> = ({ children, allowedWorkspace, allowedWorkspaces }) => {
  const { isAuthenticated, user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <LoadingScreen />;
  }

  if (!isAuthenticated) {
    // Kept through password and AmmaWallet sign-in, so a deep link or a reward-claim return is not lost.
    rememberSsoReturn(location.pathname + location.search + location.hash);
    return <Navigate to="/login" replace />;
  }

  const workspaces = availableWorkspaces(user);
  if ((allowedWorkspaces && !allowedWorkspaces.some(role => workspaces.includes(role)))
    || (allowedWorkspace && !workspaces.includes(allowedWorkspace))
    || !canAccessPath(user, location.pathname)) {
    return <AccessDenied />;
  }

  return <>{children}</>;
};

const HomeRoute: React.FC = () => {
  const { user, isAuthenticated, isLoading } = useAuth();
  const navigate = useNavigate();
  const showCatalogue = useLocation().hash === '#topics';

  useEffect(() => {
    if (!isLoading && isAuthenticated && user && !showCatalogue) {
      navigate(homeForUser(user), { replace: true });
    }
  }, [isAuthenticated, user, navigate, isLoading, showCatalogue]);

  if (isLoading) {
    return <LoadingScreen />;
  }
  if (isAuthenticated && user && !showCatalogue) {
    return null;
  }
  return <Landing />;
};

/** Sends a just-signed-in user to the page they were sent to sign in from, else to their workspace home. */
const ReturnAfterSignIn: React.FC<{ user: User }> = ({ user }) => {
  const navigate = useNavigate();
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return; // the return path is read once; StrictMode re-runs effects
    done.current = true;
    navigate(ssoReturnFor(user, homeForUser(user)), { replace: true });
  }, [navigate, user]);
  return null;
};

export const LoginRoute: React.FC = () => {
  const { isAuthenticated, user, isLoading } = useAuth();

  if (isLoading) {
    return <LoadingScreen />;
  }

  if (isAuthenticated && user) {
    return <ReturnAfterSignIn user={user} />;
  }

  return <SignedOut><Login /></SignedOut>;
};

/** Reaching a sign-in page ends the pause an explicit sign-out set, so later deep links are kept again. */
const SignedOut: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  useEffect(() => { resumeSsoReturn(); }, []);
  return <>{children}</>;
};

export const SignUpRoute: React.FC = () => {
  const { isAuthenticated, user, isLoading } = useAuth();
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const invite = params.get('invite');

  if (isLoading) {
    return <LoadingScreen />;
  }

  if (isAuthenticated && user) {
    if ((invite || params.has('courseInvitationUnavailable')) && !canAccessPath(user, '/student')) {
      return (
        <main className="mx-auto max-w-lg space-y-4 px-5 py-12">
          <h1 className="text-2xl font-bold text-primary-dark">Course invitation</h1>
          <p>This account has no learner workspace. Sign in with the email address your invitation was sent to, then open the invitation link again.</p>
          <Link to={homeForUser(user)} className="inline-flex min-h-11 items-center font-semibold text-accent-teal underline">Return to your workspace</Link>
        </main>
      );
    }
    if (invite) return <Navigate to={'/student?' + new URLSearchParams({ invite })} replace />;
    return <ReturnAfterSignIn user={user} />;
  }

  return <SignedOut><SignUp invite={invite} /></SignedOut>;
};

/** Every app route. Exported so routing can be tested without the providers in App. */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login/*" element={<LoginRoute />} />
      <Route path="/enrol" element={<CourseEnrolment />} />
      <Route path="/help" element={<HelpLayout />}>
        <Route index element={<HelpCenter />} />
        <Route path="articles/:slug" element={<HelpArticle />} />
      </Route>
      <Route path="/contact" element={<Contact />} />
      <Route path="/sign-up/*" element={<SignUpRoute />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      {/* AmmaWallet SSO callback — must be outside ProtectedRoute */}
      <Route path="/sso-callback" element={<SsoCallback />} />
      {/* Public certificate verification — no auth required */}
      <Route path="/verify/:credentialId" element={<CertificateVerification />} />
      {/* In-app certificate PDF viewer with a Back button (iPhone home-screen app has no browser controls) */}
      <Route path="/certificate/:credentialId/pdf" element={<CertificatePdfView />} />
      <Route path="/" element={<HomeRoute />} />
      <Route path="/access-denied" element={<ProtectedRoute><AccessDenied /></ProtectedRoute>} />
      <Route path="/admin/help/articles" element={<ProtectedRoute allowedWorkspace="admin"><Layout><AdminHelpArticles /></Layout></ProtectedRoute>} />
      <Route path="/support/new" element={<ProtectedRoute><Layout><SupportNew /></Layout></ProtectedRoute>} />
      <Route path="/support/tickets" element={<ProtectedRoute><Layout><MyTickets /></Layout></ProtectedRoute>} />
      <Route path="/support/tickets/:id" element={<ProtectedRoute><Layout><TicketDetail view="own" /></Layout></ProtectedRoute>} />
      <Route path="/support/queue" element={<ProtectedRoute><Layout><SupportQueue /></Layout></ProtectedRoute>} />
      <Route path="/support/queue/:id" element={<ProtectedRoute><Layout><TicketDetail view="staff" /></Layout></ProtectedRoute>} />
      <Route path="/support/contact-requests" element={<ProtectedRoute><Layout><SupportContactRequests /></Layout></ProtectedRoute>} />
      <Route path="/profile" element={<ProtectedRoute><Layout><Profile /></Layout></ProtectedRoute>} />
      <Route path="/profile/:userId" element={<ProtectedRoute><Layout><Profile /></Layout></ProtectedRoute>} />
      <Route path="/messages" element={<ProtectedRoute><Layout><Messages /></Layout></ProtectedRoute>} />
      <Route path="/forum" element={<ProtectedRoute><Layout><Forum /></Layout></ProtectedRoute>} />
      <Route path="/lecturer/course-members" element={<ProtectedRoute allowedWorkspace="lecturer"><Layout><CourseMembers /></Layout></ProtectedRoute>} />

      {/* Student Routes */}
      <Route
        path="/student"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <StudentDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/submissions"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <StudentSubmissions />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/payments"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <StudentPayments />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/rewards"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <StudentDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/rewards/claim"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <RewardClaimReturn />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/badges"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <BadgeGallery />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/documents"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <StudentDocuments />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/course"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <StudentCourse />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/forum"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <Forum />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/messages"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <Messages />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/quizzes"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <StudentQuizzes />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/progress"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <StudentProgress />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/profile"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <Profile />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/profile/:userId"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <Profile />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/course-members"
        element={
          <ProtectedRoute allowedWorkspace="student">
            <Layout>
              <CourseMembers />
            </Layout>
          </ProtectedRoute>
        }
      />

      {/* Admin Routes */}
      <Route
        path="/admin"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <AdminDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/students"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <AdminStudents />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/submissions"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <AdminSubmissions />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/documents"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <AdminDocuments />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/course"
        element={
          <ProtectedRoute allowedWorkspaces={['admin', 'lecturer']}>
            <Layout>
              <AdminCourse />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/quizzes"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <AdminQuizzes />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/forum"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <Forum />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/messages"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <Messages />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/profile"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <Profile />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/profile/:userId"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <Profile />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/course-members"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <CourseMembers />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/platform-credit"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <AdminPlatformCredit />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/rewards"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <AdminRewards />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/audit-log"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <AdminAuditLog />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/certificates"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <AdminCertificates />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/sponsor/:tab?"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <SponsorDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/users"
        element={
          <ProtectedRoute allowedWorkspace="admin">
            <Layout>
              <UserRoleManager />
            </Layout>
          </ProtectedRoute>
        }
      />

      {/* Lecturer Routes */}
      <Route
        path="/lecturer"
        element={
          <ProtectedRoute allowedWorkspace="lecturer">
            <Layout>
              <LecturerDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/courses/:courseId"
        element={
          <ProtectedRoute allowedWorkspace="lecturer">
            <Layout>
              <LecturerCourseStudents />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/course"
        element={
          <ProtectedRoute allowedWorkspace="lecturer">
            <Layout>
              <AdminCourse />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/quizzes"
        element={
          <ProtectedRoute allowedWorkspace="lecturer">
            <Layout>
              <AdminQuizzes />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/submissions"
        element={
          <ProtectedRoute allowedWorkspace="lecturer">
            <Layout>
              <LecturerSubmissions />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/certificates"
        element={
          <ProtectedRoute allowedWorkspace="lecturer">
            <Layout>
              <LecturerCertificates />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/messages"
        element={
          <ProtectedRoute allowedWorkspace="lecturer">
            <Layout>
              <Messages />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/profile"
        element={
          <ProtectedRoute allowedWorkspace="lecturer">
            <Layout>
              <Profile />
            </Layout>
          </ProtectedRoute>
        }
      />

      {/* TA Routes */}
      <Route
        path="/ta"
        element={
          <ProtectedRoute allowedWorkspace="teaching-assistant">
            <Layout>
              <TADashboard />
            </Layout>
          </ProtectedRoute>
        }
      />

      {/* Paystack returns the learner here after a certificate card payment (LMS-Server payments.ts callback_url). */}
      <Route path="/payment/callback" element={<ProtectedRoute allowedWorkspace="student"><Navigate to="/student/payments" replace /></ProtectedRoute>} />

      {/* /ta/courses and /ta/grade were the same page as /ta; old links land there. */}
      <Route path="/ta/courses" element={<Navigate to="/ta" replace />} />
      <Route path="/ta/grade" element={<Navigate to="/ta" replace />} />

      {/* Sponsor Routes (self-service) */}
      <Route
        path="/sponsor/:tab?"
        element={
          <ProtectedRoute allowedWorkspace="sponsor">
            <Layout>
              <SponsorDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />

      {/* Employer Routes */}
      <Route
        path="/employer"
        element={
          <ProtectedRoute allowedWorkspace="employer">
            <Layout>
              <EmployerDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/employer/rewards"
        element={
          <ProtectedRoute allowedWorkspace="employer">
            <Layout>
              <EmployerDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/employer/teams"
        element={
          <ProtectedRoute allowedWorkspace="employer">
            <Layout>
              <EmployerDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />

      {/* Parent Routes */}
      <Route
        path="/parent"
        element={
          <ProtectedRoute allowedWorkspace="parent">
            <Layout>
              <ParentDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/parent/rewards"
        element={
          <ProtectedRoute allowedWorkspace="parent">
            <Layout>
              <ParentDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/parent/children"
        element={
          <ProtectedRoute allowedWorkspace="parent">
            <Layout>
              <ParentDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/parent/groups"
        element={
          <ProtectedRoute allowedWorkspace="parent">
            <Layout>
              <ParentGroups />
            </Layout>
          </ProtectedRoute>
        }
      />

      {/* Teacher Routes */}
      <Route
        path="/teacher"
        element={
          <ProtectedRoute allowedWorkspace="teacher">
            <Layout>
              <TeacherDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/teacher/rewards"
        element={
          <ProtectedRoute allowedWorkspace="teacher">
            <Layout>
              <TeacherDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/teacher/classes"
        element={
          <ProtectedRoute allowedWorkspace="teacher">
            <Layout>
              <TeacherDashboard />
            </Layout>
          </ProtectedRoute>
        }
      />

      {/* Settings — available to all authenticated roles */}
      <Route
        path="/settings/notifications"
        element={
          <ProtectedRoute>
            <Layout>
              <NotificationSettings />
            </Layout>
          </ProtectedRoute>
        }
      />

      {/* Unknown and not-yet-built pages (e.g. /employer/billing) say so instead of silently redirecting. */}
      <Route path="*" element={<PageNotAvailable />} />
    </Routes>
  );
}

function App() {
  return (
    <ThemeProvider>
    <Router>
      <ToastProvider>
        <AuthProvider>
          <SessionDataProvider>
            <ErrorBoundary>
            <Suspense fallback={<LoadingScreen />}>
            <AppRoutes />
            </Suspense>
            </ErrorBoundary>
          </SessionDataProvider>
        </AuthProvider>
      </ToastProvider>
    </Router>
    </ThemeProvider>
  );
}

export default App;

/** Clear cached rosters/submissions when identity or effective permissions change. */
const SessionDataProvider: React.FC<{children: React.ReactNode}> = ({children}) => {
  const { user } = useAuth();
  return <DataProvider key={JSON.stringify([user?.id, user?.permissions, user?.workspaces, user?.assignedCourses])}>{children}</DataProvider>;
};
