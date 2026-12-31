import { useState, useEffect, useRef } from 'react';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff, Mail, Lock, Shield } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import axios from 'axios';
import { toast } from 'sonner';
import LoginCelebration from '@/components/LoginCelebration';
import LoginFireworks, { isNewYearSeason } from '@/components/LoginFireworks';

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
const API = `${BACKEND_URL}/api`;

// Oct 5 2026 — A deploy restarts the backend, and for those seconds nginx
// answers 502/504 (or the connection drops). That used to surface as a bare
// "Login failed", which reads like a wrong password. Sign-in requests now
// wait for the server to come back (~40 s) before giving up. Retrying is safe
// here: a repeated login only creates one more session.
const SERVER_DOWN_STATUSES = new Set([502, 503, 504]);
const SERVER_DOWN_RETRY_DELAYS_MS = [2000, 3000, 5000, 5000, 5000, 10000, 10000];
const SERVER_WAIT_TOAST_ID = 'login-server-wait';

function isServerUnavailable(error) {
  if (error.response) return SERVER_DOWN_STATUSES.has(error.response.status);
  return Boolean(error.request);
}

async function postAuth(url, body) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await axios.post(url, body, { withCredentials: true });
    } catch (error) {
      if (!isServerUnavailable(error) || attempt >= SERVER_DOWN_RETRY_DELAYS_MS.length) throw error;
      toast.loading('Server is restarting after an update. Signing you in as soon as it is back…', { id: SERVER_WAIT_TOAST_ID });
      await new Promise(resolve => setTimeout(resolve, SERVER_DOWN_RETRY_DELAYS_MS[attempt]));
    }
  }
}

function loginErrorMessage(error) {
  if (typeof error.response?.data?.detail === 'string') return error.response.data.detail;
  if (isServerUnavailable(error)) {
    return navigator.onLine === false
      ? 'No internet connection. Check your network and try again.'
      : 'Server is still restarting. Please try again in a minute.';
  }
  return 'Login failed';
}

function getRoleRedirect(role) {
  const roleRoutes = {
    site_engineer: '/site-engineer',
    sr_site_engineer: '/site-engineer',
    pre_sales: '/crm-pre-sales',
    sales: '/crm-sales',
    sales_head: '/priority-board',
    general_manager: '/gm-dashboard',
    accountant: '/accounts-board',
    planning: '/planning-board',
    procurement: '/procurement-board-v2',
    cre: '/cre-board',
    project_manager: '/pm-dashboard',
    associate_pm: '/pm-dashboard',
    client: '/client-portal',
    vendor: '/vendor-portal',
    marketing_head: '/marketing-board',
    drawlead_marketing: '/marketing-projects',
    architect: '/architect-dashboard',
    super_architect: '/workflow-master',
    hr: '/hr-portal',
    prospect: '/prospect-app',
    // Sep 30 2026 — on phones/tablets (where the bottom bar shows) Super
    // Admin opens on Accounts, per their request; desktop keeps the Finance
    // Board, whose first tab is Accounts anyway.
    super_admin: window.matchMedia('(max-width: 1023px)').matches ? '/accounts-board' : '/finance-board'
  };
  return roleRoutes[role] || '/dashboard';
}

const DEMO_USERS = [
  { email: 'admin@constructionos.com', name: 'Super Admin', role: 'super_admin' },
  { email: 'gm@constructionos.com', name: 'General Manager', role: 'general_manager' },
  { email: 'cre@constructionos.com', name: 'CRE', role: 'cre' },
  { email: 'accountant@constructionos.com', name: 'Accountant', role: 'accountant' },
  { email: 'pm@constructionos.com', name: 'Project Manager', role: 'project_manager' },
  { email: 'planning@constructionos.com', name: 'Planning', role: 'planning' },
  { email: 'procurement@constructionos.com', name: 'Procurement', role: 'procurement' },
  { email: 'engineer@constructionos.com', name: 'Site Engineer', role: 'site_engineer' },
  { email: 'presales@constructionos.com', name: 'Pre-Sales', role: 'pre_sales' },
  { email: 'sales@constructionos.com', name: 'Sales', role: 'sales' },
  { email: 'architect@constructionos.com', name: 'Architect', role: 'architect' },
  { email: 'hr@constructionos.com', name: 'HR', role: 'hr' },
  { email: 'raj@client.com', name: 'Mr. Raj (Client)', role: 'client' },
  { email: 'mohan@client.com', name: 'Mr. Mohan (Client)', role: 'client' },
];

export default function Login() {
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const nextUrl = sp.get('next');
  const [isLoading, setIsLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loginTab, setLoginTab] = useState('password');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [selectedEmail, setSelectedEmail] = useState('admin@constructionos.com');
  const [needs2FA, setNeeds2FA] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  // First-time pairing: set when an admin has required 2FA on this account but
  // no authenticator is attached yet. Holds the QR + secret to scan.
  const [setup2FA, setSetup2FA] = useState(null);

  // Feb 26 2026 — Branding (app name + logo URL) loaded from /api/branding
  // so the Super Admin can change them without a deploy.
  const [branding, setBranding] = useState({
    app_name: 'My Home USB',
    logo_url: '/logo.webp',
  });
  useEffect(() => {
    axios.get(`${API}/branding`).then(r => setBranding(r.data)).catch(() => {});
  }, []);
  // Oct 30 2026 — Diwali mascot + fireworks, only inside the dates set in
  // HR Portal → Settings → Animation.
  const loginCardRef = useRef(null);
  const [demoMode, setDemoMode] = useState(false);

  // Check if setup is needed
  useEffect(() => {
    axios.get(`${API}/auth/setup-status`).then(res => {
      if (!res.data.setup_complete) {
        navigate('/setup', { replace: true });
      }
      setDemoMode(res.data.demo_mode && !window.location.hostname.includes('myhomeusb.com'));
    }).catch(() => {});
  }, [navigate]);

  const handlePasswordLogin = async (e) => {
    e.preventDefault();
    if (!email || !password) {
      toast.error('Please enter email and password');
      return;
    }
    if ((needs2FA || setup2FA) && (!totpCode || totpCode.length !== 6)) {
      toast.error('Please enter your 6-digit authenticator code');
      return;
    }
    setIsLoading(true);
    try {
      // Mid-pairing the code proves the client scanned the QR, so it goes to the
      // enrol endpoint, which attaches the device and signs them in in one step.
      const response = setup2FA
        ? await postAuth(`${API}/auth/2fa/enroll`, { email, password, code: totpCode })
        : await postAuth(`${API}/auth/login`, needs2FA ? { email, password, totp_code: totpCode } : { email, password });
      toast.dismiss(SERVER_WAIT_TOAST_ID);
      const data = response.data;
      if (data.requires_2fa) {
        setNeeds2FA(true);
        setTotpCode('');
        toast.info('Enter your Google Authenticator code');
        setIsLoading(false);
        return;
      }
      if (data.requires_2fa_setup) {
        setSetup2FA({ qr: data.qr_code, secret: data.secret });
        setTotpCode('');
        toast.info('Set up Google Authenticator to continue');
        setIsLoading(false);
        return;
      }
      toast.success(`Welcome, ${data.name}!`);
      // Invalidate any stale auth cache from a prior session in this browser
      // so the next ProtectedRoute load uses *this* user, not the old one.
      if (window.__clearAuthCache) window.__clearAuthCache();
      // Seed the cache with the freshly authenticated user so the next
      // route hydrates instantly without an extra /auth/me round-trip.
      try { sessionStorage.setItem('mhu_user_cache', JSON.stringify(data)); } catch {}
      // If user came from a protected URL (e.g. /fe/:token), send them back there.
      if (nextUrl && nextUrl.startsWith('/')) {
        navigate(nextUrl, { replace: true });
        return;
      }
      const target = getRoleRedirect(data.role);
      navigate(target, { replace: true });
    } catch (error) {
      toast.dismiss(SERVER_WAIT_TOAST_ID);
      toast.error(loginErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  };

  const handleDemoLogin = async (emailOverride = null) => {
    const emailToUse = (typeof emailOverride === 'string') ? emailOverride : selectedEmail;
    setIsLoading(true);
    try {
      const response = await postAuth(`${API}/auth/demo-login`, { email: emailToUse });
      toast.dismiss(SERVER_WAIT_TOAST_ID);
      const user = response.data;
      toast.success(`Welcome, ${user.name}!`);
      if (window.__clearAuthCache) window.__clearAuthCache();
      if (nextUrl && nextUrl.startsWith('/')) {
        navigate(nextUrl, { replace: true });
        return;
      }
      const target = getRoleRedirect(user.role);
      navigate(target, { replace: true });
    } catch (error) {
      toast.dismiss(SERVER_WAIT_TOAST_ID);
      toast.error(loginErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  };

  // 100dvh, not 100vh: on phones 100vh is taller than the screen while the
  // address bar shows, which made the page scroll and pushed the card off-centre.
  return (
    <div className="min-h-screen supports-[min-height:100dvh]:min-h-dvh flex items-center justify-center p-4 relative overflow-hidden bg-white">
      {/* Subtle background decoration */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-[-120px] left-[-80px] w-[400px] h-[400px] rounded-full bg-amber-100/60 blur-3xl" />
        <div className="absolute bottom-[-100px] right-[-60px] w-[350px] h-[350px] rounded-full bg-slate-200/70 blur-3xl" />
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-[500px] rounded-full bg-amber-50/40 blur-3xl" />
      </div>

      {/* Celebration window (HR Portal → Settings → Animation): New Year season
          (20 Dec–10 Jan) shows only the fireworks show + X / fireworks buttons;
          any other window (e.g. Diwali) shows the mascot with flower pots. */}
      {branding.login_animation?.active && (isNewYearSeason()
        ? <LoginFireworks autoPlay />
        : <LoginCelebration cardRef={loginCardRef} />)}

      {/* Glassmorphism Card */}
      <div
        ref={loginCardRef}
        data-testid="login-card"
        className="relative z-10 w-full max-w-md rounded-2xl border border-white/40 shadow-2xl [color-scheme:light]"
        style={{
          background: 'rgba(255, 255, 255, 0.55)',
          backdropFilter: 'blur(20px)',
          WebkitBackdropFilter: 'blur(20px)',
          boxShadow: '0 8px 32px rgba(0, 0, 0, 0.08), inset 0 1px 0 rgba(255,255,255,0.7)',
        }}
      >
        {/* Header / Branding */}
        <div className="flex flex-col items-center pt-8 pb-4 px-6">
          <img
            src={branding.logo_url || '/logo.webp'}
            alt={branding.app_name || 'App logo'}
            className="w-28 object-contain mb-3"
            style={{ mixBlendMode: 'multiply' }}
            data-testid="login-logo"
          />
          <h1
            className="text-3xl font-extrabold tracking-tight text-slate-800"
            data-testid="login-title"
          >
            {branding.app_name || 'My Home USB'}
          </h1>
          <p
            className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-600/80 mt-1 text-center text-balance"
            data-testid="login-subtitle"
          >
            Powered by Urban Space Builders
          </p>
        </div>

        {/* Content */}
        <div className="px-6 pb-8 space-y-4">
          <Tabs value={loginTab} onValueChange={setLoginTab}>
            {/* A lone tab drops the list's padding so its box lines up with the inputs. */}
            <TabsList className={`grid w-full ${demoMode ? 'grid-cols-2' : 'grid-cols-1 p-0'} bg-white/50`} data-testid="login-tabs">
              <TabsTrigger value="password" className="h-full" data-testid="tab-password">Login</TabsTrigger>
              {demoMode && <TabsTrigger value="demo" className="h-full" data-testid="tab-demo">Demo Access</TabsTrigger>}
            </TabsList>

            {/* Password Login Tab */}
            <TabsContent value="password" className="space-y-4 mt-4">
              <form onSubmit={handlePasswordLogin} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email" className="text-slate-700 text-sm font-medium">Email</Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                    <Input
                      id="email"
                      data-testid="email-input"
                      type="email"
                      placeholder="you@company.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="pl-10 h-11 bg-white/70 border-slate-200/80 text-slate-900 placeholder:text-slate-400 [color-scheme:light] focus:border-amber-400 focus:ring-amber-400/20"
                      required
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password" className="text-slate-700 text-sm font-medium">Password</Label>
                    <Link to="/forgot-password" className="text-xs text-[#d97706cc] hover:text-amber-700 hover:underline" data-testid="forgot-password-link">
                      Forgot password?
                    </Link>
                  </div>
                  <div className="relative">
                    <Lock className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                    <Input
                      id="password"
                      data-testid="password-input"
                      type={showPassword ? 'text' : 'password'}
                      placeholder="Enter your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="pl-10 pr-10 h-11 bg-white/70 border-slate-200/80 text-slate-900 placeholder:text-slate-400 [color-scheme:light] focus:border-amber-400 focus:ring-amber-400/20"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-3 text-slate-400 hover:text-slate-600 transition-colors"
                      data-testid="toggle-password"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* First-time pairing — QR to scan, then the code it produces. */}
                {setup2FA && (
                  <div className="space-y-2 rounded-lg border border-blue-200 bg-blue-50/40 p-3" data-testid="2fa-setup-section">
                    <p className="text-sm font-medium text-slate-700 flex items-center gap-1.5">
                      <Shield className="h-3.5 w-3.5 text-blue-600" /> Set up Google Authenticator
                    </p>
                    <ol className="text-[11px] text-slate-600 list-decimal list-inside space-y-0.5">
                      <li>Install <span className="font-medium">Google Authenticator</span> on your phone.</li>
                      <li>Tap <span className="font-medium">+</span> → <span className="font-medium">Scan a QR code</span>.</li>
                      <li>Enter the 6-digit code it shows below.</li>
                    </ol>
                    {setup2FA.qr && (
                      <img
                        src={setup2FA.qr}
                        alt="Authenticator QR code"
                        className="mx-auto h-40 w-40 rounded bg-white p-1.5 border border-blue-200"
                        data-testid="2fa-setup-qr"
                      />
                    )}
                    <p className="text-[10px] text-center text-slate-500">
                      Can&apos;t scan? Enter this key manually:
                      <br />
                      <span className="font-mono text-[11px] text-slate-700 break-all">{setup2FA.secret}</span>
                    </p>
                  </div>
                )}

                {/* 2FA Code Field */}
                {(needs2FA || setup2FA) && (
                  <div className="space-y-2" data-testid="2fa-login-section">
                    <Label className="text-slate-700 text-sm font-medium flex items-center gap-1.5">
                      <Shield className="h-3.5 w-3.5 text-blue-600" /> {setup2FA ? 'Confirm Code from App' : 'Authenticator Code'}
                    </Label>
                    <Input
                      data-testid="totp-code-input"
                      type="text"
                      inputMode="numeric"
                      placeholder="000000"
                      maxLength={6}
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      className="h-11 text-center text-xl tracking-[0.4em] font-mono bg-blue-50/50 border-blue-200 text-slate-900 placeholder:text-slate-400 [color-scheme:light] focus:border-blue-400 focus:ring-blue-400/20"
                      autoFocus
                    />
                    <p className="text-[10px] text-blue-500 text-center">
                      {setup2FA ? 'Enter the code shown after scanning to finish setup' : 'Enter the 6-digit code from Google Authenticator'}
                    </p>
                  </div>
                )}

                <Button
                  type="submit"
                  data-testid="login-submit-btn"
                  disabled={isLoading}
                  className="w-full h-11 text-base font-bold bg-slate-800 hover:bg-slate-900 text-white rounded-lg transition-all duration-200"
                >
                  {isLoading ? 'Logging in...' : (setup2FA ? 'Verify & Login' : 'Login')}
                </Button>
              </form>

              <p className="text-xs text-center text-slate-400 mt-4">
                Only invited users can login. Contact your admin for access.
              </p>
            </TabsContent>

            {/* Demo Tab */}
            <TabsContent value="demo" className="space-y-4 mt-4">
              <div className="bg-white/40 border border-amber-200/50 rounded-xl p-4">
                <p className="text-xs font-semibold text-center mb-3 uppercase tracking-wide text-slate-500">Demo Mode</p>

                <div className="space-y-3">
                  <Select value={selectedEmail} onValueChange={setSelectedEmail}>
                    <SelectTrigger data-testid="demo-user-select" className="h-11 bg-white/70 border-slate-200/80">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {DEMO_USERS.map((user) => (
                        <SelectItem key={user.email} value={user.email}>
                          <span className="font-semibold">{user.name}</span>
                          <span className="text-xs text-muted-foreground ml-2">{user.email}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Button
                    data-testid="demo-login-btn"
                    onClick={() => handleDemoLogin()}
                    disabled={isLoading}
                    className="w-full h-11 font-bold bg-slate-800 hover:bg-slate-900 text-white rounded-lg transition-all duration-200"
                  >
                    {isLoading ? 'Logging in...' : 'Login as Demo User'}
                  </Button>
                </div>

                <div className="border-t border-slate-200/50 mt-3 pt-3">
                  <p className="text-xs text-center text-slate-400 mb-2">Quick Access:</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {DEMO_USERS.map((quick) => (
                      <Button
                        key={quick.email}
                        data-testid={`quick-${quick.name.toLowerCase().replace(/\s/g, '-')}`}
                        variant="outline"
                        size="sm"
                        className="text-xs h-8 bg-white/50 border-slate-200/60 hover:bg-amber-50 hover:border-amber-300 transition-all duration-150"
                        onClick={() => handleDemoLogin(quick.email)}
                        disabled={isLoading}
                      >
                        {quick.name}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
            </TabsContent>
          </Tabs>
        </div>
      </div>

      {/* Oct 23 2026 - public legal links. Google's OAuth review expects the
          privacy policy and terms to be reachable WITHOUT signing in, and the
          login screen is the only page a signed-out visitor ever sees. Both
          routes are public (see App.js), so these never bounce to /login.
          `relative z-10` keeps them above the blurred background circles,
          which are absolutely positioned over the whole screen. */}
      <div className="absolute bottom-0 left-0 p-4 sm:p-5 z-10">
        <div className="flex items-center gap-3 text-[11px] sm:text-xs text-slate-400">
          <Link to="/privacy" className="hover:text-slate-600 hover:underline transition-colors">
            Privacy Policy
          </Link>
          <span aria-hidden="true" className="text-slate-300">|</span>
          <Link to="/terms" className="hover:text-slate-600 hover:underline transition-colors">
            Terms of Service
          </Link>
        </div>
      </div>
    </div>
  );
}
