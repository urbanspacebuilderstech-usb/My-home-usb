import { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Bell, LogOut, UserCircle, Moon, Sun, ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import axios from 'axios';
import { toast } from 'sonner';
import { useTheme } from '../hooks/useTheme';
import USBLookupBar from './USBLookupBar';
import GreetingBar from './GreetingBar';

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

// ═══ ROLE-BASED NAVIGATION ═══
// Also read by MobileBottomNav, which puts any of these it doesn't already
// show into its More drawer — this header nav is hidden below `lg`.

export const ROLE_NAV = {
  super_admin: [
    { label: 'Dashboard', path: '/super-admin-dashboard' },
    { label: 'Finance Board', path: '/finance-board' },
    { label: 'Planning', path: '/planning-board' },
    { label: 'Sales', path: '/sales-board' },
    { label: 'Marketing Board', path: '/marketing-board' },
    { label: 'HR', path: '/hr-portal' },
    // Aug 29 2026 — "Users" moved to HR Portal's own Users tab (next to
    // Roles & Credentials), "User App" moved to Settings' User App tab
    // (next to CRE Module) — both routes still exist standalone, just no
    // longer linked from the top nav. See HRPortal.jsx / Settings.jsx.
    { label: 'Settings', path: '/settings' },
  ],
  accountant: [
    { label: 'Cashbook', path: '/accounts-board?tab=cashbook' },
    { label: 'Approvals', path: '/accounts-board?tab=approvals' },
    { label: 'Expense', path: '/accounts-board?tab=cashbook&sub=expense' },
    { label: 'Cheque Management', path: '/accounts-board?tab=cheques' },
    { label: 'Carry Forward', path: '/accounts-board?tab=carry-forward' },
    { label: 'Suspense A/c', path: '/suspense-account' },
    { label: 'Other Accounts', path: '/other-accounts' },
    { label: 'Project Wise', path: '/accounts-board?tab=projects' },
  ],
  general_manager: [
    { label: 'Command Center', path: '/gm-dashboard' },
    { label: 'Projects', path: '/projects' },
    { label: 'Planning Board', path: '/planning-board' },
    { label: 'Financial', path: '/financial-overview' },
    { label: 'Approvals', path: '/approvals' },
    { label: 'Procurement', path: '/procurement-board-v2' },
  ],
  project_manager: [
    { label: 'Dashboard', path: '/pm-dashboard' },
  ],
  planning: [
    { label: 'Planning Board', path: '/planning-board' },
    { label: 'Projects', path: '/projects' },
    { label: 'Vendors', path: '/vendor-management' },
    { label: 'Contractors', path: '/contractor-management' },
    { label: 'BOQ', path: '/planning-board?tab=boq' },
  ],
  planning_person: [
    { label: 'Planning Board', path: '/planning-board' },
  ],
  procurement: [
    { label: 'Procurement', path: '/procurement-board-v2' },
    // Projects + Vendor Management used to live here. They were moved into
    // the Procurement Dashboard sub-tabs (All Projects · Material Vendors)
    // so the operator stays on one page for the entire flow.
  ],
  cre: [],  // CRE has all sub-tabs inside the CRE Board page; no top nav
  pre_sales: [
    { label: 'Pre-Sales CRM', path: '/crm-pre-sales' },
    { label: 'User App', path: '/user-app' },
  ],
  sales: [
    { label: 'Sales CRM', path: '/crm-sales' },
    { label: 'User App', path: '/user-app' },
  ],
  // Same destinations as Sales; the backend decides that a Sales Head sees
  // the whole pipeline rather than only their own leads.
  sales_head: [
    { label: 'Priority Board', path: '/priority-board' },
    { label: 'Sales Masterview', path: '/sales-board' },
    { label: 'Pre Sales', path: '/crm-pre-sales' },
    { label: 'Sales', path: '/crm-sales' },
    { label: 'CRE Board', path: '/cre-board' },
  ],
  site_engineer: [
    { label: 'Dashboard', path: '/site-engineer' },
  ],
  architect: [
    { label: 'My Projects', path: '/architect-dashboard' },
  ],
  hr: [
    { label: 'HR Portal', path: '/hr-portal' },
    { label: 'Projects', path: '/projects' },
  ],
  quality_check: [
    { label: 'QC Dashboard', path: '/qc-dashboard' },
  ],
  drawlead_marketing: [
    { label: 'All Projects', path: '/marketing-projects' },
  ],
  prospect: [],  // mobile app uses its own footer nav; AppHeader is hidden
};

// ═══ SUB-MENUS (used by super_admin and accountant) ═══

const ROLE_SUB_MENUS = {
  super_admin: {
    '/projects': [{ label: 'All Projects', path: '/projects' }],
    '/financial-overview': [
      { label: 'Financial Overview', path: '/financial-overview' },
      { label: 'Approvals', path: '/approvals' },
      { label: 'Expenses', path: '/expenses' },
      { label: 'Indirect Costs', path: '/indirect-costs' },
    ],
    '/hr-portal': [
      { label: 'HR Portal', path: '/hr-portal' },
    ],
    '/planning-board': [
      { label: 'Planning Board', path: '/planning-board' },
      { label: 'BOQ', path: '/planning-board?tab=boq' },
      { label: 'Vendors', path: '/vendor-management' },
      { label: 'Contractors', path: '/contractor-management' },
    ],
    // Aug 29 2026 — Pre-Sales CRM / Sales CRM moved under the new /sales-board
    // sub-menu below (a page's route can only resolve to ONE sub-menu row —
    // see getModuleKey/buildPathMap — so they can't stay listed in both).
    '/marketing-board': [
      { label: 'Marketing Board', path: '/marketing-board' },
      { label: 'CRE Board', path: '/cre-board' },
      { label: 'RE Projects', path: '/crm/re-projects' },
      { label: 'Custom Fields', path: '/crm/custom-fields' },
      { label: 'CSV Import', path: '/crm/import-csv' },
    ],
    '/sales-board': [
      { label: 'Sales Masterview', path: '/sales-board' },
      { label: 'Pre Sales', path: '/crm-pre-sales' },
      { label: 'Sales', path: '/crm-sales' },
    ],
    '/gm-dashboard': [
      { label: 'GM Command Center', path: '/gm-dashboard' },
      { label: 'PM Dashboard', path: '/pm-dashboard' },
      { label: 'QC Dashboard', path: '/qc-dashboard' },
      { label: 'Procurement', path: '/procurement-board-v2' },
      { label: 'Work Orders', path: '/work-order-management' },
    ],
    '/users': [{ label: 'User Management', path: '/users' }],
    '/settings': [
      { label: 'Settings', path: '/settings' },
      { label: 'Materials', path: '/materials' },
      { label: 'Vendors', path: '/vendor-management' },
    ],
  },
  // Accountant has no sub-menus (all items are in the main nav)
};

// Build path-to-module maps per role
function buildPathMap(subMenus) {
  const map = {};
  if (!subMenus) return map;
  Object.entries(subMenus).forEach(([moduleKey, items]) => {
    items.forEach(item => { map[item.path] = moduleKey; });
  });
  return map;
}

function getModuleKey(pathname, role) {
  const subMenus = ROLE_SUB_MENUS[role];
  if (!subMenus) return null;
  const pathMap = buildPathMap(subMenus);
  if (pathMap[pathname]) return pathMap[pathname];
  if (pathname.startsWith('/projects/')) return '/projects';
  if (pathname.startsWith('/boq/')) return '/planning-board';
  return null;
}

// Friendly display label for the role badge (top-left + profile dropdown).
// Falls back to `role.replace('_', ' ')` for any role not mapped here.
const ROLE_LABEL_MAP = {
  planning: 'Planning Head',
  planning_person: 'Planning Person',
  drawlead_marketing: 'Drawlead Marketing',
};
const roleLabel = (r) => (r ? (ROLE_LABEL_MAP[r] || r.replace(/_/g, ' ')) : '…');

// The last unread count the header fetched, so the bell keeps its badge
// while the next page fetches it again.
let lastUnreadCount = 0;

// Dec 10 2026 — new-lead pop-up. The new_lead notifications already shown
// (or present at sign-in) this session, so a page change doesn't repeat them.
let knownNewLeadIds = null;
const NOTIF_POLL_MS = 30000;

function announceNewLeads(notifs, navigate) {
  const newLeads = (notifs || []).filter(n => n.type === 'new_lead' && !n.read);
  const first = knownNewLeadIds === null;
  if (first) knownNewLeadIds = new Set();
  const unseen = newLeads.filter(n => !knownNewLeadIds.has(n.notification_id));
  unseen.forEach(n => knownNewLeadIds.add(n.notification_id));
  if (!unseen.length) return;
  // Pre-Sales board listens and refreshes, so the NEW card shows at once.
  window.dispatchEvent(new CustomEvent('erp:new-leads'));
  const open = (link) => ({ label: 'Open', onClick: () => navigate(link || '/crm-pre-sales') });
  if (first || unseen.length > 3) {
    toast.info(first ? `You have ${unseen.length} new lead${unseen.length > 1 ? 's' : ''}` : `${unseen.length} new leads assigned to you`,
      { action: open('/crm-pre-sales'), duration: 8000 });
    return;
  }
  unseen.forEach(n => toast.info(n.message || 'New lead assigned', { action: open(n.link), duration: 8000 }));
}

export function AppHeader({ user, unreadNotifs, customNav, activeCustomNav, onCustomNavChange, headerActions, hideNav = false, subNavOnPhone = true, hideGreeting = false, backTo = null, greetingClass = 'max-w-7xl mx-auto px-4 sm:px-6' }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { isDark, toggleTheme } = useTheme();

  // Nov 4 2026 — only a few pages (Sales Masterview, Dashboard, …) pass
  // `unreadNotifs`, so the bell had no count on Pre Sales, Sales and most
  // other pages. When it isn't passed, the header counts the unread ones
  // itself, the same way those pages do.
  const countsOwnUnread = unreadNotifs === undefined;
  const [ownUnread, setOwnUnread] = useState(lastUnreadCount);
  useEffect(() => {
    if (!countsOwnUnread || !user?.user_id) return undefined;
    let embedded = false;
    try { embedded = window.self !== window.top || new URLSearchParams(window.location.search).get('embedded') === '1'; } catch { embedded = true; }
    if (embedded) return undefined;
    let cancelled = false;
    // Dec 10 2026 — was fetched once per page load, so a lead assigned while
    // Pre-Sales sat on one page never showed. Poll, and pop up new leads.
    const load = () => axios.get(`${API}/notifications`)
      .then(r => {
        if (cancelled) return;
        lastUnreadCount = (r.data || []).filter(n => !n.read).length;
        setOwnUnread(lastUnreadCount);
        announceNewLeads(r.data, navigate);
      })
      .catch(() => {});
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, NOTIF_POLL_MS);
    return () => { cancelled = true; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countsOwnUnread, user?.user_id]);
  const unreadCount = countsOwnUnread ? ownUnread : unreadNotifs;

  // Embedded mode: hosted inside Finance Board (or another) iframe.
  // - `?embedded=1` alone → render nothing (parent already has its own header).
  // - `?embedded=1&navRole=<role>` → render a slim sub-nav strip using that role's
  //   ROLE_NAV (e.g. show Cashbook/Approvals/Expense for super_admin viewing
  //   /accounts-board through the Finance Board's Accounts tab).
  // - Defense-in-depth: if we are inside an iframe (window.parent !== window)
  //   but the embedded=1 flag was somehow lost (e.g. internal navigate() without
  //   query-string preservation), still suppress the full header — render nothing.
  //   This eliminates the "double header" bug seen on the Super Admin Finance Board.
  if (typeof window !== 'undefined') {
    const qs = new URLSearchParams(window.location.search);
    let inIframe = false;
    try { inIframe = window.self !== window.top; } catch { inIframe = true; }
    if (qs.get('embedded') === '1' || inIframe) {
      const navRole = qs.get('navRole');
      const embeddedNav = navRole ? (ROLE_NAV[navRole] || []) : [];
      if (embeddedNav.length === 0) return null;
      const currentFull = location.pathname + (location.search || '');
      const isEmbedActive = (path) => {
        // Strip the embedded= and navRole= params before comparing
        const target = path.includes('?')
          ? `${path}${path.includes('&') ? '&' : '&'}embedded=1&navRole=${navRole}`
          : `${path}?embedded=1&navRole=${navRole}`;
        // Loose match — strip query and compare base path + tab param if present
        const [tp, tq] = target.split('?');
        const [cp, cq] = currentFull.split('?');
        if (tp !== cp) return false;
        const tparams = new URLSearchParams(tq || '');
        const cparams = new URLSearchParams(cq || '');
        return tparams.get('tab') === cparams.get('tab');
      };
      return (
        <>
        <div className="bg-white border-b border-gray-200 px-4 lg:px-6 sticky top-0 z-40 dark:bg-gray-900 dark:border-gray-800" data-testid="embedded-sub-nav">
          <nav className="flex items-center gap-1 overflow-x-auto py-1.5 scrollbar-hide">
            {embeddedNav.map((item) => {
              // Preserve embedded flags when navigating between sub-nav items
              const sep = item.path.includes('?') ? '&' : '?';
              const target = `${item.path}${sep}embedded=1&navRole=${navRole}`;
              return (
                <button
                  key={item.path}
                  data-testid={`embed-nav-${item.label.toLowerCase().replace(/\s/g, '-')}`}
                  onClick={() => navigate(target)}
                  className={`px-3 py-1 rounded text-xs font-medium whitespace-nowrap transition-colors ${
                    isEmbedActive(item.path)
                      ? 'bg-amber-50 text-amber-700 font-semibold'
                      : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>
        {/* Oct 31 2026 — on the Finance Board (Super Admin) the greeting sits
            under this strip, just above the page's summary cards; the board
            leaves it out for these tabs. */}
        {user && (
          <div className={`w-full ${greetingClass} pt-3 sm:pt-4`}>
            <GreetingBar user={user} />
          </div>
        )}
        </>
      );
    }
  }

  const handleLogout = async () => {
    try { await axios.post(`${API}/auth/logout`, {}, { withCredentials: true }); } catch {}
    // Clear auth cache
    if (window.__clearAuthCache) window.__clearAuthCache();
    navigate('/login', { replace: true });
  };

  // While the user object is loading on a page, fall back to the cached
  // user from sessionStorage so the nav renders instantly. Avoids the
  // "empty header on /hr-portal until /auth/me resolves" flash.
  let effectiveUser = user;
  if (!effectiveUser && typeof window !== 'undefined') {
    try {
      const raw = sessionStorage.getItem('mhu_user_cache');
      if (raw) effectiveUser = JSON.parse(raw);
    } catch { /* ignore */ }
  }
  const role = effectiveUser?.role;
  const navItems = role ? (ROLE_NAV[role] || []) : [];
  const currentPath = location.pathname;
  const currentSearch = location.search || '';
  const moduleKey = getModuleKey(currentPath, role);
  const subMenus = ROLE_SUB_MENUS[role];
  const subItems = moduleKey && subMenus ? subMenus[moduleKey] : null;
  const hasCustomNav = customNav && customNav.length > 0;

  const isMainActive = (path) => {
    if (subMenus) {
      const mk = getModuleKey(currentPath, role);
      return mk === path;
    }
    // If path contains query string (e.g. ?tab=cashbook), match full path+search
    if (path.includes('?')) {
      return (currentPath + currentSearch) === path;
    }
    // If current URL has a query string but nav item doesn't, this nav is NOT active
    // (prevents e.g. /accounts-board from matching when user is on /accounts-board?tab=approvals)
    if (currentSearch && path === currentPath) return false;
    if (path === currentPath) return true;
    if (path !== '/' && currentPath.startsWith(path)) return true;
    return false;
  };

  const isSubActive = (path) => currentPath === path || currentPath.startsWith(path + '/');

  // For super_admin, never let a page's customNav replace the main top nav.
  // Instead, render the customNav as a sub-strip below — this way Super Admin's
  // shell (Finance Board · Planning · Marketing · HR · Users · …) is always
  // visible no matter which inner page they're on.
  const customNavAsSub = role === 'super_admin' && hasCustomNav;
  const showMainNav = !hasCustomNav || customNavAsSub;

  return (
    <>
      <div className="sticky top-0 z-50 bg-white dark:bg-gray-900">
        {/* Main Header */}
        <header data-testid="app-header" className="bg-white border-b border-gray-200 shadow-sm dark:bg-gray-900 dark:border-gray-800">
          <div className="flex items-center justify-between gap-2 lg:gap-0 px-4 lg:px-6 h-14">
            {/* Left: Logo + Brand (+ optional page Back button). Aug 6 2026 —
                a page-level "Back" button used to be squeezed in on the right
                via headerActions, crammed next to the unrelated theme/bell/
                profile icons with no visual grouping. It now lives on the
                left, right next to the brand it's returning from — the
                wordmark text collapses on mobile (icon-only) to make room. */}
            {/* Sep 30 2026 — the brand text may shorten ("My Home…") on the
                narrowest phones so the right-hand icons never push the page
                wider than the screen; the logo and icons keep their size. */}
            <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
              <div className="flex items-center gap-2.5 cursor-pointer min-w-0" onClick={() => navigate(navItems[0]?.path || '/dashboard')} data-testid="header-brand">
                <img src="/logo.webp" alt="My Home USB" className="h-9 w-9 object-contain shrink-0" style={{ mixBlendMode: 'multiply' }} />
                <div className={`leading-tight min-w-0 ${backTo ? 'hidden sm:block' : ''}`}>
                  <span className="font-bold text-base text-gray-900 block truncate">My Home USB</span>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-600 block truncate">
                    {roleLabel(role)}
                  </span>
                </div>
              </div>
              {backTo && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate(backTo)}
                  className="h-8 px-2 sm:px-3 text-xs border-amber-300 text-amber-700 hover:bg-amber-50 gap-1 shrink-0"
                  data-testid="app-header-back-btn"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Back
                </Button>
              )}
            </div>

            {/* Center: Desktop Nav (hidden when caller passes hideNav) */}
            <nav className="hidden lg:flex items-center gap-0.5 mx-4 overflow-x-auto" data-testid="header-nav">
              {hideNav ? null : hasCustomNav && !customNavAsSub ? (
                customNav.map((item) => (
                  <button
                    key={item.value}
                    data-testid={`nav-${item.value.replace(/_/g, '-')}`}
                    onClick={() => onCustomNavChange?.(item.value)}
                    className={`px-3 py-1.5 rounded-md text-sm font-medium whitespace-nowrap transition-colors ${
                      activeCustomNav === item.value
                        ? 'bg-amber-50 text-amber-700 font-semibold'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    {item.label}
                  </button>
                ))
              ) : showMainNav && navItems.length > 1 ? (
                navItems.map((item) => (
                  <button
                    key={item.path}
                    data-testid={`nav-${item.label.toLowerCase().replace(/\s/g, '-')}`}
                    onClick={() => navigate(item.path)}
                    className={`px-3 py-1.5 rounded-md text-sm font-medium whitespace-nowrap transition-colors ${
                      isMainActive(item.path)
                        ? 'bg-amber-50 text-amber-700 font-semibold'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    {item.label}
                  </button>
                ))
              ) : null}
            </nav>

            {/* Right: Theme + Notifs + Profile + User + Logout */}
            <div className="flex items-center gap-1 sm:gap-2 shrink-0">
              {role === 'super_admin' && <USBLookupBar />}
              {headerActions}
              <Button
                variant="ghost"
                size="icon"
                onClick={toggleTheme}
                className="h-9 w-9 text-gray-500 hover:text-amber-500 dark:text-gray-300"
                data-testid="header-theme-toggle"
                title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
                aria-label="Toggle theme"
              >
                {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </Button>
              <Button variant="ghost" size="icon" onClick={() => navigate('/notifications')} className="relative h-9 w-9" data-testid="header-notifications">
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 bg-red-500 text-white text-[10px] rounded-full h-4 w-4 flex items-center justify-center">{unreadCount}</span>
                )}
              </Button>
              <Button variant="ghost" size="icon" onClick={() => navigate('/profile')} className="h-9 w-9 text-gray-500 hover:text-amber-600" data-testid="header-profile">
                <UserCircle className="h-5 w-5" />
              </Button>
              {/* Oct 31 2026 — phones/tablets get Logout right after Profile
                  (the desktop one sits in the lg-only name block below). */}
              <Button variant="ghost" size="icon" onClick={handleLogout} className="lg:hidden h-9 w-9 text-gray-400 hover:text-red-500" data-testid="header-logout-mobile" title="Logout" aria-label="Logout">
                <LogOut className="h-4 w-4" />
              </Button>
              <div className="hidden lg:flex items-center gap-2 pl-2 border-l border-gray-200">
                <div className="text-right leading-tight">
                  <p className="text-sm font-semibold text-gray-900" data-testid="header-username">{effectiveUser?.name || ''}</p>
                  <p className="text-[10px] uppercase tracking-wide text-gray-400">{roleLabel(role)}</p>
                </div>
                <Button variant="ghost" size="icon" onClick={handleLogout} className="h-9 w-9 text-gray-400 hover:text-red-500" data-testid="header-logout">
                  <LogOut className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </div>
        </header>

        {/* Sub-navigation bar — for super_admin we surface the page's customNav
            here so the Super Admin shell stays visible at the top. Other roles
            get the same strip below `lg`, where the header nav that normally
            carries a page's customNav is hidden (otherwise phones could only
            ever see the page's first tab). Oct 31 2026 — a page whose tabs are
            already on the phone bottom bar passes subNavOnPhone={false}. */}
        {!hideNav && hasCustomNav && (customNavAsSub || subNavOnPhone) && (
          <div className={`bg-gray-50 border-b border-gray-200 px-4 lg:px-6 ${customNavAsSub ? '' : 'lg:hidden'}`} data-testid="sub-nav">
            <div className="flex items-center gap-1 overflow-x-auto py-1.5 scrollbar-hide">
              {customNav.map((item) => (
                <button
                  key={item.value}
                  data-testid={`subnav-${item.value.replace(/_/g, '-')}`}
                  onClick={() => onCustomNavChange?.(item.value)}
                  className={`px-3 py-1 rounded text-xs font-medium whitespace-nowrap transition-colors ${
                    activeCustomNav === item.value
                      ? 'bg-white text-gray-900 shadow-sm border border-gray-200'
                      : 'text-gray-500 hover:text-gray-700 hover:bg-white/60'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Sub-navigation bar (only for roles with sub-menus, hidden when custom nav is active) */}
        {!hideNav && !hasCustomNav && subItems && subItems.length > 1 && (
          <div className="bg-gray-50 border-b border-gray-200 px-4 lg:px-6" data-testid="sub-nav">
            <div className="flex items-center gap-1 overflow-x-auto py-1.5 scrollbar-hide">
              {subItems.map((item) => (
                <button
                  key={item.path}
                  data-testid={`subnav-${item.label.toLowerCase().replace(/\s/g, '-')}`}
                  onClick={() => navigate(item.path)}
                  className={`px-3 py-1 rounded text-xs font-medium whitespace-nowrap transition-colors ${
                    isSubActive(item.path)
                      ? 'bg-white text-gray-900 shadow-sm border border-gray-200'
                      : 'text-gray-500 hover:text-gray-700 hover:bg-white/60'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Oct 30 2026 — greeting + water / lunch check for every user, as the
          first line of the page (scrolls away; not part of the sticky header).
          `greetingClass` lines it up with the page's own content container. */}
      {effectiveUser && !hideGreeting && (
        <div className={`w-full ${greetingClass} pt-3 sm:pt-4`}>
          <GreetingBar user={effectiveUser} />
        </div>
      )}
    </>
  );
}
