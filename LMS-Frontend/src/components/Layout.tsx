import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import { messageService } from '../services/messageService';
import { signOutToLogin } from '../utils/signOut';
import {
  LogOut,
  Users,
  FileText,
  LayoutDashboard,
  BookOpen,
  MessageCircle,
  ClipboardList,
  Mail,
  User,
  UserCircle,
  Menu,
  X,
  Award,
  BarChart2,
  Tag,
  CreditCard,
  Briefcase,
  Heart,
  GraduationCap,
  Gift,
  Shield,
  History,
  Bell,
  ChevronDown,
} from 'lucide-react';
import WalletLinkingBanner from './WalletLinkingBanner';
import NotificationBell from './NotificationBell';
import GlobalSearchBar from './GlobalSearchBar';
import { activeWorkspace, availableWorkspaces, canAccessPath, rememberWorkspace, rememberedWorkspace, workspacePaths } from '../utils/authorization';

interface LayoutProps {
  children: React.ReactNode;
}

const Layout: React.FC<LayoutProps> = ({ children }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Shared pages (Profile, Messages) stay in the workspace the user came from, not the default one.
  const workspace = activeWorkspace(user, location.pathname, rememberedWorkspace());
  useEffect(() => { if (workspace) rememberWorkspace(workspace); }, [workspace]);
  const workspaces = availableWorkspaces(user);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const navTrigger = useRef<HTMLButtonElement>(null);
  const navClose = useRef<HTMLButtonElement>(null);
  const navDrawer = useRef<HTMLElement>(null);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [walletBannerDismissed, setWalletBannerDismissed] = useState(false);

  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const userMenuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setMobileNavOpen(false);
    setUserMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const opener = navTrigger.current;
    navClose.current?.focus();
    const desktop = window.matchMedia?.('(min-width: 1024px)');
    const closeOnDesktop = () => { if (desktop?.matches) setMobileNavOpen(false); };
    desktop?.addEventListener('change', closeOnDesktop);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobileNavOpen(false);
      }
      if (event.key !== 'Tab') return;
      const controls = navDrawer.current?.querySelectorAll<HTMLElement>('button:not([disabled]), select, a[href]');
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      const inside = navDrawer.current?.contains(document.activeElement);
      if (event.shiftKey && (document.activeElement === first || !inside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      desktop?.removeEventListener('change', closeOnDesktop);
      requestAnimationFrame(() => { if (!desktop?.matches && opener?.isConnected) opener.focus(); });
    };
  }, [mobileNavOpen]);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setUserMenuOpen(false); userMenuButtonRef.current?.focus(); } };
    // Closes on a click or a Tab that lands outside the menu.
    const onOutside = (e: Event) => { if (!userMenuRef.current?.contains(e.target as Node)) setUserMenuOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('focusin', onOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('focusin', onOutside);
    };
  }, [userMenuOpen]);

  const refreshUnread = useCallback(async () => {
    if (!user) return;
    const count = await messageService.getUnreadCount();
    setUnreadMessages(count);
  }, [user]);

  // Poll unread count: on mount, when path changes, and every 30 s
  useEffect(() => {
    refreshUnread();
    const id = setInterval(refreshUnread, 30_000);
    return () => clearInterval(id);
  }, [refreshUnread, location.pathname]);

  const handleLogout = () => { void signOutToLogin(logout); };

  /** Dashboard paths are prefixes of every other app route — only exact match for those. */
  const dashboardPaths = ['/student', '/admin', '/lecturer', '/ta', '/sponsor', '/employer', '/parent', '/teacher'];
  const isActive = (path: string) => {
    if (location.pathname === path) return true;
    if (dashboardPaths.includes(path)) return false;
    return location.pathname.startsWith(path + '/');
  };

  // These workspaces have no own Messages/Profile pages; the shared ones work for every signed-in user.
  const sharedPartnerNav = [
    { name: 'Messages', path: '/messages', icon: Mail },
    { name: 'Profile', path: '/profile', icon: User },
  ];

  const navigationMap: Record<string, Array<{ name: string; path: string; icon: typeof LayoutDashboard }>> = {
    admin: [
      { name: 'Dashboard', path: '/admin', icon: LayoutDashboard },
      { name: 'Support queue', path: '/support/queue', icon: BookOpen },
      { name: 'Students', path: '/admin/students', icon: Users },
      { name: 'Submissions', path: '/admin/submissions', icon: FileText },
      { name: 'Course', path: '/admin/course', icon: BookOpen },
      { name: 'Quizzes', path: '/admin/quizzes', icon: ClipboardList },
      { name: 'Resources', path: '/admin/documents', icon: BookOpen },
      { name: 'Certificates', path: '/admin/certificates', icon: Award },
      { name: 'Help articles', path: '/admin/help/articles', icon: BookOpen },
      { name: 'Rewards to authorize', path: '/admin/rewards', icon: Gift },
      { name: 'Platform credit', path: '/admin/platform-credit', icon: CreditCard },
      { name: 'Sponsor Portal', path: '/admin/sponsor', icon: Tag },
      { name: 'User Roles', path: '/admin/users', icon: Shield },
      { name: 'Audit log', path: '/admin/audit-log', icon: History },
      { name: 'Forum', path: '/admin/forum', icon: MessageCircle },
      { name: 'Messages', path: '/admin/messages', icon: Mail },
      { name: 'Course members', path: '/admin/course-members', icon: UserCircle },
      { name: 'Profile', path: '/admin/profile', icon: User },
    ],
    lecturer: [
      { name: 'Dashboard', path: '/lecturer', icon: LayoutDashboard },
      { name: 'Support queue', path: '/support/queue', icon: BookOpen },
      { name: 'Course Editor', path: '/lecturer/course', icon: BookOpen },
      { name: 'Quizzes', path: '/lecturer/quizzes', icon: ClipboardList },
      { name: 'Submissions', path: '/lecturer/submissions', icon: FileText },
      { name: 'Certificates', path: '/lecturer/certificates', icon: Award },
      { name: 'Course members', path: '/lecturer/course-members', icon: Users },
      { name: 'Messages', path: '/lecturer/messages', icon: Mail },
      { name: 'Profile', path: '/lecturer/profile', icon: User },
    ],
    'teaching-assistant': [
      { name: 'Dashboard', path: '/ta', icon: LayoutDashboard },
      { name: 'Support queue', path: '/support/queue', icon: BookOpen },
      ...sharedPartnerNav,
    ],
    sponsor: [
      { name: 'Dashboard', path: '/sponsor', icon: LayoutDashboard },
      { name: 'Cohorts', path: '/sponsor/cohorts', icon: Users },
      { name: 'Rewards', path: '/sponsor/rewards', icon: Gift },
      { name: 'Impact Report', path: '/sponsor/impact', icon: BarChart2 },
      { name: 'Billing', path: '/sponsor/billing', icon: CreditCard },
      ...sharedPartnerNav,
    ],
    employer: [
      { name: 'Dashboard', path: '/employer', icon: LayoutDashboard },
      { name: 'Rewards', path: '/employer/rewards', icon: Gift },
      { name: 'Teams', path: '/employer/teams', icon: Briefcase },
      ...sharedPartnerNav,
    ],
    parent: [
      { name: 'Dashboard', path: '/parent', icon: LayoutDashboard },
      { name: 'Rewards', path: '/parent/rewards', icon: Gift },
      { name: 'Children', path: '/parent/children', icon: Heart },
      { name: 'Groups', path: '/parent/groups', icon: Users },
      ...sharedPartnerNav,
    ],
    teacher: [
      { name: 'Dashboard', path: '/teacher', icon: LayoutDashboard },
      { name: 'Rewards', path: '/teacher/rewards', icon: Gift },
      { name: 'Classes', path: '/teacher/classes', icon: GraduationCap },
      ...sharedPartnerNav,
    ],
    student: [
      { name: 'Dashboard', path: '/student', icon: LayoutDashboard },
      { name: 'My Progress', path: '/student/progress', icon: BarChart2 },
      { name: 'My submissions', path: '/student/submissions', icon: FileText },
      { name: 'Payments', path: '/student/payments', icon: CreditCard },
      { name: 'Rewards', path: '/student/rewards', icon: Gift },
      { name: 'Certificates', path: '/student/badges', icon: Award },
      { name: 'My courses', path: '/student/course', icon: BookOpen },
      { name: 'Quizzes', path: '/student/quizzes', icon: ClipboardList },
      { name: 'Resources', path: '/student/documents', icon: BookOpen },
      { name: 'Class discussions', path: '/student/forum', icon: MessageCircle },
      { name: 'Messages', path: '/student/messages', icon: Mail },
      { name: 'Course members', path: '/student/course-members', icon: UserCircle },
      { name: 'Profile', path: '/student/profile', icon: User },
    ],
  };

  const navigation = (workspace ? navigationMap[workspace] ?? [] : []).filter(item => canAccessPath(user, item.path));

  // Each page names its browser tab and history entry after the menu item it sits under (WL-14).
  useEffect(() => {
    const current = navigation.find((item) => isActive(item.path));
    document.title = current ? `${current.name} · SM Web Systems LMS` : 'SM Web Systems LMS';
  });

  return (
    <div className="min-h-screen bg-neutral-50 flex">
      {mobileNavOpen && (
        <button
          type="button"
          className="fixed inset-0 bg-neutral-900/40 z-40 lg:hidden"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      <a href="#main-content" inert={mobileNavOpen} className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[60] focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg">
        Skip to main content
      </a>

      {/* App navigation rail */}
      <aside
        id="app-navigation"
        ref={navDrawer}
        role={mobileNavOpen ? 'dialog' : undefined}
        aria-modal={mobileNavOpen || undefined}
        aria-label={mobileNavOpen ? 'Navigation' : undefined}
        className={[
          'fixed lg:sticky top-0 z-50 h-dvh w-56 xl:w-60 shrink-0 flex flex-col bg-gradient-to-b from-white to-neutral-50/95 border-r border-neutral-200/90 shadow-sm lg:shadow-none',
          'transition-transform duration-200 ease-out lg:translate-x-0',
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full invisible lg:visible lg:translate-x-0',
        ].join(' ')}
      >
        <div className="p-4 border-b border-neutral-200/80 flex items-center gap-3 min-h-[4rem]">
          <img src="/logo.png" alt="SM Web Systems" className="h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <p className="text-sm font-bold text-primary-dark leading-tight truncate">SM Web Systems</p>
            <p className="text-[11px] text-neutral-500 truncate">Learning Management</p>
          </div>
          <button
            type="button"
            className="lg:hidden ml-auto p-2 rounded-md text-neutral-600 hover:bg-neutral-100"
            ref={navClose}
            aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {workspaces.length > 1 && <div className="p-3">
          <label htmlFor="workspace-select" className="block text-xs text-neutral-500 mb-1">Workspace</label>
          <select id="workspace-select" value={workspace} onChange={event => navigate(workspacePaths[event.target.value as keyof typeof workspacePaths])}
            className="w-full rounded border border-neutral-300 p-2 text-sm">
            {workspaces.map(w => <option key={w} value={w}>{w === 'teaching-assistant' ? 'Teaching assistant' : w.charAt(0).toUpperCase() + w.slice(1)}</option>)}
          </select>
        </div>}
        <nav className="flex-1 overflow-y-auto py-3 px-2 space-y-0.5" aria-label="Main navigation">
          {navigation.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.path);
            const isMessages = item.name === 'Messages';
            const badge = isMessages && unreadMessages > 0 ? unreadMessages : 0;
            return (
              // WS-050: real links, so middle-click, open in new tab and the URL preview work.
              <Link
                key={item.path}
                to={item.path}
                aria-current={active ? 'page' : undefined}
                onClick={() => setMobileNavOpen(false)}
                className={[
                  'w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium transition-all duration-200',
                  active
                    ? 'bg-white text-primary-dark shadow-card ring-1 ring-neutral-900/5 shadow-[inset_3px_0_0_0_#3d7a8c]'
                    : 'text-neutral-600 hover:bg-white/80 hover:text-neutral-900',
                ].join(' ')}
              >
                <Icon className={`h-5 w-5 shrink-0 ${active ? 'text-accent-teal' : 'text-neutral-400'}`} />
                <span className="min-w-0 flex-1 break-words">{item.name}</span>
                {badge > 0 && (
                  <span className="ml-auto inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-red-500 px-1.5 text-[11px] font-bold text-white tabular-nums">
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      </aside>

      {/* Main column */}
      <div inert={mobileNavOpen} className="flex-1 flex flex-col min-w-0 min-h-screen">
        {/* backdrop-blur makes the header its own stacking layer; lift it so its dropdowns (notifications) open above page content. */}
        <header className="relative z-30 h-14 shrink-0 bg-white/90 backdrop-blur-md border-b border-neutral-200/90 flex items-center justify-between gap-3 px-4 lg:px-6">
          <button
            type="button"
            className="touch-target lg:hidden inline-flex items-center justify-center p-2 rounded-md text-neutral-700 hover:bg-neutral-100"
            ref={navTrigger}
            aria-label="Open navigation menu"
            aria-controls="app-navigation"
            aria-expanded={mobileNavOpen}
            onClick={() => { setUserMenuOpen(false); setMobileNavOpen(true); }}
          >
            <Menu className="h-6 w-6" />
          </button>
          <div className="flex-1 flex items-center lg:justify-start">
            <GlobalSearchBar />
          </div>
          <div className="flex items-center gap-3 sm:gap-4">
            <Link to="/help" className="inline-flex min-h-11 items-center font-medium text-primary-dark hover:underline">Help</Link>
            {canAccessPath(user, "/support/tickets") && <Link to="/support/tickets" className="hidden min-h-11 items-center font-medium text-primary-dark hover:underline sm:inline-flex">My tickets</Link>}
            <NotificationBell />
            <div className="relative" ref={userMenuRef}>
              <button
                ref={userMenuButtonRef}
                type="button"
                aria-label="Account menu"
                aria-expanded={userMenuOpen}
                aria-controls={userMenuOpen ? 'user-menu' : undefined}
                onClick={() => setUserMenuOpen(open => !open)}
                className="touch-target inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-neutral-100 focus:outline-none focus:ring-2 focus:ring-accent-teal"
              >
                <UserCircle className="h-6 w-6 text-neutral-500 shrink-0" aria-hidden />
                <span className="hidden sm:block min-w-0">
                  <span className="block text-sm font-medium text-neutral-800 truncate max-w-[140px] sm:max-w-[200px]">{user?.name}</span>
                  <span className="block text-xs text-neutral-500 capitalize">{workspace?.replace(/-/g, ' ')}</span>
                </span>
                <ChevronDown className="h-4 w-4 text-neutral-400 shrink-0" aria-hidden />
              </button>
              {userMenuOpen && (
                <div id="user-menu" className="absolute right-0 mt-2 w-56 rounded-lg border border-neutral-200 bg-white py-1 shadow-lg">
                  <p className="px-4 py-2 text-sm font-medium text-neutral-800 truncate sm:hidden">{user?.name}</p>
                  <Link to="/profile" className="flex items-center gap-2 px-4 py-2 text-sm text-neutral-700 hover:bg-neutral-50 focus:bg-neutral-50 focus:outline-none">
                    <User className="h-4 w-4" aria-hidden />Profile
                  </Link>
                  {canAccessPath(user, '/support/tickets') && (
                    <Link to="/support/tickets" className="flex min-h-11 items-center gap-2 px-4 py-2 text-sm text-neutral-700 hover:bg-neutral-50 focus:bg-neutral-50 focus:outline-none sm:hidden">
                      <BookOpen className="h-4 w-4" aria-hidden />My tickets
                    </Link>
                  )}
                  <Link to="/settings/notifications" className="flex items-center gap-2 px-4 py-2 text-sm text-neutral-700 hover:bg-neutral-50 focus:bg-neutral-50 focus:outline-none">
                    <Bell className="h-4 w-4" aria-hidden />Notification settings
                  </Link>
                  <button type="button" onClick={handleLogout} className="w-full flex items-center gap-2 px-4 py-2 text-left text-sm text-neutral-700 hover:bg-neutral-50 focus:bg-neutral-50 focus:outline-none">
                    <LogOut className="h-4 w-4" aria-hidden />Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* lg: clip sideways overflow instead of making <main> a scroll box, so sticky panels (Manage Roles) stick to the window. */}
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 overflow-auto lg:overflow-visible lg:overflow-x-clip p-4 sm:p-6 lg:p-8">
          {workspace === 'student' &&
            user?.walletLinkingStatus === 'existing_account' &&
            !walletBannerDismissed && (
              <WalletLinkingBanner onDismiss={() => setWalletBannerDismissed(true)} />
            )}
          {children}
        </main>
      </div>
    </div>
  );
};

export default Layout;
