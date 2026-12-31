import { useState, useEffect } from 'react';
import axios from 'axios';
import { Building2, LogOut, Settings as SettingsIcon, Users, Package, Truck, Save, Building, ArrowDownRight, GitBranch, Headphones, Wifi, RefreshCw, Circle, Smartphone, ShieldCheck, AlertTriangle, Plug, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import MobileBottomNav from '../components/MobileBottomNav';
import { AppHeader } from '../components/AppHeader';
import { NumericInput } from '../components/NumericInput';
import { useIsMobile } from '../hooks/useIsMobile';
import McpConnectorTab from '../components/McpConnectorTab';
import WhatsAppSetupTab from '../components/WhatsAppSetupTab';

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
const API = `${BACKEND_URL}/api`;

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const CURRENCIES = [
  { value: 'INR', label: 'Indian Rupee (INR)' },
  { value: 'USD', label: 'US Dollar (USD)' },
  { value: 'EUR', label: 'Euro (EUR)' },
  { value: 'GBP', label: 'British Pound (GBP)' },
  { value: 'AED', label: 'UAE Dirham (AED)' }
];

const ADMIN_EVENTS_PAGE = 50;

const fmtShortStamp = (s) => (s
  ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })
  : '—');

export default function Settings() {
  const [user, setUser] = useState(null);
  const [activeTab, setActiveTab] = useState('company');
  // Nov 2 2026 — phones get cards instead of the Login Details / Admin Login
  // History tables (they scrolled sideways and cut off name and email).
  const isMobile = useIsMobile();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [summary, setSummary] = useState(null);
  
  const [companySettings, setCompanySettings] = useState({
    company_name: '',
    logo_url: '',
    address: '',
    contact_number: '',
    email: '',
    gst_number: '',
    default_currency: 'INR',
    financial_year_start: 'April',
    indirect_cost_percent: 20
  });

  // CRE Module settings (Super Admin only)
  const [creModuleSettings, setCreModuleSettings] = useState({
    show_all_projects_tab: false,
    show_income_tab: false,
  });
  const [creSaving, setCreSaving] = useState(false);

  useEffect(() => {
    axios.get(`${API}/settings/cre-module`).then(r => {
      setCreModuleSettings({
        show_all_projects_tab: !!r.data?.show_all_projects_tab,
        show_income_tab: !!r.data?.show_income_tab,
      });
    }).catch(() => {});
  }, []);

  const handleCreSettingChange = async (key, value) => {
    const next = { ...creModuleSettings, [key]: value };
    setCreModuleSettings(next);
    setCreSaving(true);
    try {
      await axios.patch(`${API}/settings/cre-module`, next);
      toast.success('CRE module settings updated');
    } catch (err) {
      toast.error(err.response?.data?.detail || 'Failed to update');
      // revert on failure
      setCreModuleSettings(creModuleSettings);
    } finally {
      setCreSaving(false);
    }
  };

  // Feb 26 2026 — Branding (Super Admin only).
  const [branding, setBranding] = useState(null);
  const [brandName, setBrandName] = useState('');
  const [brandSaving, setBrandSaving] = useState(false);

  useEffect(() => {
    axios.get(`${API}/branding`).then(r => {
      setBranding(r.data);
      setBrandName(r.data?.app_name || '');
    }).catch(() => {});
  }, []);

  const saveBrandName = async () => {
    const n = (brandName || '').trim();
    if (!n) { toast.error('App name cannot be empty'); return; }
    setBrandSaving(true);
    try {
      const r = await axios.patch(`${API}/admin/branding`, { app_name: n });
      setBranding(r.data);
      try { document.title = n; } catch (e) { /* ignore */ }
      toast.success('App name updated.');
    } catch (e) {
      toast.error(e?.response?.data?.detail || 'Failed to save app name');
    } finally { setBrandSaving(false); }
  };

  const uploadBrandAsset = async (slot, fileEvt) => {
    const f = fileEvt?.target?.files?.[0];
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) { toast.error('Max 2 MB'); return; }
    const fd = new FormData();
    fd.append('file', f);
    try {
      const r = await axios.post(`${API}/admin/branding/upload?slot=${slot}`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setBranding(r.data);
      toast.success(`${slot === 'logo' ? 'Logo' : 'Favicon'} uploaded. New version live.`);
    } catch (e) {
      toast.error(e?.response?.data?.detail || `Failed to upload ${slot}`);
    } finally {
      try { fileEvt.target.value = ''; } catch (e) { /* ignore */ }
    }
  };

  // Aug 27 2026 — Login Details (Super Admin only). Loaded lazily, only
  // when that tab is opened, and refetched whenever it's reopened so the
  // live count doesn't go stale while the accountant is on another tab.
  const [loginDetails, setLoginDetails] = useState(null);
  const [loginDetailsLoading, setLoginDetailsLoading] = useState(false);
  const fetchLoginDetails = async () => {
    setLoginDetailsLoading(true);
    try {
      const r = await axios.get(`${API}/admin/login-details`);
      setLoginDetails(r.data);
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load login details');
    } finally {
      setLoginDetailsLoading(false);
    }
  };

  // Sep 10 2026 — Admin Login History (Super Admin only). Reads audit_logs,
  // which has stamped an entry on every login and every failed attempt all
  // along, so this shows real history rather than starting from today.
  const [adminHistory, setAdminHistory] = useState(null);
  const [adminHistoryLoading, setAdminHistoryLoading] = useState(false);
  const [adminHistoryDays, setAdminHistoryDays] = useState(0); // 0 = all time
  const [adminHistoryFailed, setAdminHistoryFailed] = useState(true);
  // Phone event cards are built this many at a time (the log holds up to 500).
  const [adminEventsVisible, setAdminEventsVisible] = useState(ADMIN_EVENTS_PAGE);
  const fetchAdminHistory = async (days = adminHistoryDays, withFailed = adminHistoryFailed) => {
    setAdminHistoryLoading(true);
    setAdminEventsVisible(ADMIN_EVENTS_PAGE);
    try {
      const r = await axios.get(`${API}/admin/superadmin-login-history`, {
        params: { days, include_failed: withFailed, limit: 500 },
      });
      setAdminHistory(r.data);
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load admin login history');
    } finally {
      setAdminHistoryLoading(false);
    }
  };
  const fmtStamp = (s) => {
    if (!s) return '—';
    try {
      return new Date(s).toLocaleString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      });
    } catch { return s; }
  };
  // Long UA strings are unreadable in a table cell; show the recognisable part
  // and keep the full string on hover rather than truncating information away.
  const shortDevice = (ua) => {
    if (!ua) return '—';
    const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android'
      : /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Mac OS X|Macintosh/i.test(ua) ? 'macOS'
      : /Linux/i.test(ua) ? 'Linux' : '';
    const br = /Edg\//i.test(ua) ? 'Edge' : /OPR\/|Opera/i.test(ua) ? 'Opera'
      : /Chrome\//i.test(ua) ? 'Chrome' : /Firefox\//i.test(ua) ? 'Firefox'
      : /Safari\//i.test(ua) ? 'Safari' : '';
    return [br, os].filter(Boolean).join(' · ') || ua.slice(0, 28);
  };

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async (showLoader = true) => {
    try {
      if (showLoader) setLoading(true);
      const [userRes, settingsRes, summaryRes] = await Promise.all([
        axios.get(`${API}/auth/me`),
        axios.get(`${API}/settings/company`),
        axios.get(`${API}/settings/summary`)
      ]);
      setUser(userRes.data);
      if (settingsRes.data) {
        setCompanySettings({
          company_name: settingsRes.data.company_name || '',
          logo_url: settingsRes.data.logo_url || '',
          address: settingsRes.data.address || '',
          contact_number: settingsRes.data.contact_number || '',
          email: settingsRes.data.email || '',
          gst_number: settingsRes.data.gst_number || '',
          default_currency: settingsRes.data.default_currency || 'INR',
          financial_year_start: settingsRes.data.financial_year_start || 'April',
          indirect_cost_percent: settingsRes.data.indirect_cost_percent ?? 20
        });
      }
      setSummary(summaryRes.data);
    } catch (error) {
      console.error('Failed to fetch data:', error);
      toast.error('Failed to load settings');
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await axios.post(`${API}/auth/logout`);
      window.location.href = '/login';
    } catch (error) {
      console.error('Logout failed');
    }
  };

  const handleSaveCompanySettings = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      await axios.post(`${API}/settings/company`, companySettings);
      toast.success('Company settings saved successfully');
      fetchData(false);
    } catch (error) {
      toast.error(typeof error.response?.data?.detail === 'string' ? error.response.data.detail : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  if (loading || !user) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-lg font-semibold">Loading...</div>
      </div>
    );
  }

  if (user.role !== 'super_admin') {
    return (
      <div className="flex items-center justify-center min-h-screen px-4">
        <Card className="w-96 max-w-full">
          <CardContent className="pt-6 text-center">
            <SettingsIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
            <h2 className="text-xl font-bold text-gray-900 mb-2">Access Denied</h2>
            <p className="text-gray-600 mb-4">Only Super Admin can access system settings.</p>
            <Button onClick={() => window.location.href = '/dashboard'}>Go to Dashboard</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Navigation */}
      <AppHeader user={user} />

      <div className="max-w-7xl mx-auto px-4 py-4 sm:px-6 sm:py-8">
        {/* Header */}
        <div className="flex items-center justify-between mb-4 sm:mb-8 flex-wrap gap-2">
          <div>
            <h2 data-testid="settings-title" className="text-xl sm:text-3xl font-bold text-gray-900">System Settings</h2>
            <p className="text-sm sm:text-base text-gray-600 mt-1">Manage company profile, materials, and users</p>
          </div>
          <Button
            onClick={() => window.location.href = '/settings/slots'}
            className="bg-indigo-600 hover:bg-indigo-700 text-white gap-1"
            data-testid="settings-slots-link"
          >
            👥 Slot Management
          </Button>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4 mb-4 sm:mb-8">
          <Card className="bg-gradient-to-br from-blue-50 to-blue-100 border-blue-200 cursor-pointer hover:shadow-md transition-shadow active:bg-amber-50" onClick={() => setActiveTab('company')}>
            <CardHeader className="pb-1 sm:pb-2 p-3 sm:p-6">
              <CardTitle className="text-xs sm:text-sm font-medium text-gray-600">Company Profile</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
              <div className="flex items-center gap-1 sm:gap-2">
                <Building className="h-4 w-4 sm:h-6 sm:w-6 text-amber-600" />
                <span className="text-xs sm:text-lg font-bold text-amber-700 truncate">{summary?.company_name || 'Not Set'}</span>
              </div>
            </CardContent>
          </Card>
          <Card className="bg-gradient-to-br from-green-50 to-green-100 border-green-200 cursor-pointer hover:shadow-md transition-shadow active:bg-green-100" onClick={() => window.location.href = '/materials'}>
            <CardHeader className="pb-1 sm:pb-2 p-3 sm:p-6">
              <CardTitle className="text-xs sm:text-sm font-medium text-gray-600">Materials</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
              <div className="flex items-center gap-1 sm:gap-2">
                <Package className="h-4 w-4 sm:h-6 sm:w-6 text-green-600" />
                <span className="text-lg sm:text-2xl font-bold text-green-700">{summary?.materials_count || 0}</span>
              </div>
            </CardContent>
          </Card>
          <Card className="bg-gradient-to-br from-purple-50 to-purple-100 border-purple-200 cursor-pointer hover:shadow-md transition-shadow active:bg-purple-100" onClick={() => window.location.href = '/vendor-management'}>
            <CardHeader className="pb-1 sm:pb-2 p-3 sm:p-6">
              <CardTitle className="text-xs sm:text-sm font-medium text-gray-600">Vendors</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
              <div className="flex items-center gap-1 sm:gap-2">
                <Truck className="h-4 w-4 sm:h-6 sm:w-6 text-purple-600" />
                <span className="text-lg sm:text-2xl font-bold text-purple-700">{summary?.vendors_count || 0}</span>
              </div>
            </CardContent>
          </Card>
          <Card className="bg-gradient-to-br from-orange-50 to-orange-100 border-orange-200 cursor-pointer hover:shadow-md transition-shadow active:bg-orange-100" onClick={() => window.location.href = '/users'}>
            <CardHeader className="pb-1 sm:pb-2 p-3 sm:p-6">
              <CardTitle className="text-xs sm:text-sm font-medium text-gray-600">Users</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
              <div className="flex items-center gap-1 sm:gap-2">
                <Users className="h-4 w-4 sm:h-6 sm:w-6 text-orange-600" />
                <span className="text-lg sm:text-2xl font-bold text-orange-700">{summary?.users_count || 0}</span>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={(v) => { setActiveTab(v); if (v === 'login-details') fetchLoginDetails(); if (v === 'admin-login-history') fetchAdminHistory(); }}>
          {/* Phones: the tabs wrap onto rows instead of a sideways scroll that
              hid the first ones off the left edge. */}
          <TabsList className="mb-4 sm:mb-6 flex flex-wrap h-auto w-full gap-1 sm:inline-flex sm:flex-nowrap sm:w-auto sm:h-9">
            <TabsTrigger value="company" className="gap-1 sm:gap-2 text-xs sm:text-sm flex-1 sm:flex-none px-2 sm:px-3">
              <Building className="h-3 w-3 sm:h-4 sm:w-4" /> <span className="hidden sm:inline">Company</span> Profile
            </TabsTrigger>
            <TabsTrigger value="quick-links" className="gap-1 sm:gap-2 text-xs sm:text-sm flex-1 sm:flex-none px-2 sm:px-3">
              <SettingsIcon className="h-3 w-3 sm:h-4 sm:w-4" /> Quick Links
            </TabsTrigger>
            {user?.role === 'super_admin' && (
              <TabsTrigger value="cre-module" className="gap-1 sm:gap-2 text-xs sm:text-sm flex-1 sm:flex-none px-2 sm:px-3" data-testid="settings-cre-module-tab">
                <Headphones className="h-3 w-3 sm:h-4 sm:w-4" /> CRE Module
              </TabsTrigger>
            )}
            {user?.role === 'super_admin' && (
              <TabsTrigger value="user-app" className="gap-1 sm:gap-2 text-xs sm:text-sm flex-1 sm:flex-none px-2 sm:px-3" data-testid="settings-user-app-tab">
                <Smartphone className="h-3 w-3 sm:h-4 sm:w-4" /> User App
              </TabsTrigger>
            )}
            {user?.role === 'super_admin' && (
              <TabsTrigger value="branding" className="gap-1 sm:gap-2 text-xs sm:text-sm flex-1 sm:flex-none px-2 sm:px-3" data-testid="settings-branding-tab">
                <Building2 className="h-3 w-3 sm:h-4 sm:w-4" /> Branding
              </TabsTrigger>
            )}
            {user?.role === 'super_admin' && (
              <TabsTrigger value="login-details" className="gap-1 sm:gap-2 text-xs sm:text-sm flex-1 sm:flex-none px-2 sm:px-3" data-testid="settings-login-details-tab">
                <Wifi className="h-3 w-3 sm:h-4 sm:w-4" /> Login Details
              </TabsTrigger>
            )}
            {user?.role === 'super_admin' && (
              <TabsTrigger value="admin-login-history" className="gap-1 sm:gap-2 text-xs sm:text-sm flex-1 sm:flex-none px-2 sm:px-3" data-testid="settings-admin-login-history-tab">
                <ShieldCheck className="h-3 w-3 sm:h-4 sm:w-4" /> Admin Login History
              </TabsTrigger>
            )}
            {user?.role === 'super_admin' && (
              <TabsTrigger value="mcp-connector" className="gap-1 sm:gap-2 text-xs sm:text-sm flex-1 sm:flex-none px-2 sm:px-3" data-testid="settings-mcp-connector-tab">
                <Plug className="h-3 w-3 sm:h-4 sm:w-4" /> MCP Connector
              </TabsTrigger>
            )}
            {user?.role === 'super_admin' && (
              <TabsTrigger value="whatsapp-setup" className="gap-1 sm:gap-2 text-xs sm:text-sm flex-1 sm:flex-none px-2 sm:px-3" data-testid="settings-whatsapp-setup-tab">
                <MessageCircle className="h-3 w-3 sm:h-4 sm:w-4" /> WhatsApp Setup
              </TabsTrigger>
            )}
          </TabsList>

          {user?.role === 'super_admin' && (
            <TabsContent value="mcp-connector">
              <McpConnectorTab />
            </TabsContent>
          )}
          {user?.role === 'super_admin' && (
            <TabsContent value="whatsapp-setup">
              <WhatsAppSetupTab />
            </TabsContent>
          )}

          <TabsContent value="company">
            <Card>
              <CardHeader className="p-4 sm:p-6">
                <CardTitle className="text-base sm:text-lg">Company Profile</CardTitle>
                <CardDescription className="text-xs sm:text-sm">Configure your company information that appears across the system</CardDescription>
              </CardHeader>
              <CardContent className="p-4 sm:p-6 pt-0">
                <form onSubmit={handleSaveCompanySettings} className="space-y-4 sm:space-y-6">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
                    <div className="space-y-2">
                      <Label htmlFor="company_name">Company Name *</Label>
                      <Input
                        id="company_name"
                        data-testid="company-name-input"
                        value={companySettings.company_name}
                        onChange={(e) => setCompanySettings({...companySettings, company_name: e.target.value})}
                        placeholder="Your Company Name"
                        required
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="email">Company Email</Label>
                      <Input
                        id="email"
                        type="email"
                        data-testid="company-email-input"
                        value={companySettings.email}
                        onChange={(e) => setCompanySettings({...companySettings, email: e.target.value})}
                        placeholder="company@example.com"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="contact_number">Contact Number</Label>
                      <Input
                        id="contact_number"
                        data-testid="company-phone-input"
                        value={companySettings.contact_number}
                        onChange={(e) => setCompanySettings({...companySettings, contact_number: e.target.value})}
                        placeholder="+91 98765 43210"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="gst_number">GST Number</Label>
                      <Input
                        id="gst_number"
                        data-testid="company-gst-input"
                        value={companySettings.gst_number}
                        onChange={(e) => setCompanySettings({...companySettings, gst_number: e.target.value})}
                        placeholder="22AAAAA0000A1Z5"
                      />
                    </div>
                    <div className="space-y-2 md:col-span-2">
                      <Label htmlFor="address">Address</Label>
                      <Input
                        id="address"
                        data-testid="company-address-input"
                        value={companySettings.address}
                        onChange={(e) => setCompanySettings({...companySettings, address: e.target.value})}
                        placeholder="123 Main Street, City, State, PIN"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="default_currency">Default Currency</Label>
                      <Select
                        value={companySettings.default_currency}
                        onValueChange={(v) => setCompanySettings({...companySettings, default_currency: v})}
                      >
                        <SelectTrigger data-testid="company-currency-select">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CURRENCIES.map(c => (
                            <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="financial_year_start">Financial Year Starts</Label>
                      <Select
                        value={companySettings.financial_year_start}
                        onValueChange={(v) => setCompanySettings({...companySettings, financial_year_start: v})}
                      >
                        <SelectTrigger data-testid="company-fy-select">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {MONTHS.map(m => (
                            <SelectItem key={m} value={m}>{m}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="indirect_cost_percent">Indirect Cost %</Label>
                      <div className="flex items-center gap-3">
                        <NumericInput
                          id="indirect_cost_percent"
                          
                          min="1"
                          max="50"
                          step="1"
                          data-testid="indirect-cost-percent-input"
                          value={companySettings.indirect_cost_percent}
                          onChange={(e) => setCompanySettings({...companySettings, indirect_cost_percent: parseFloat(e.target.value) || 0})}
                          className="w-24"
                        />
                        <div className="flex-1 text-xs text-gray-500 bg-gray-50 rounded-lg p-2">
                          <span className="font-semibold text-blue-700">Direct: {100 - (companySettings.indirect_cost_percent || 0)}%</span>
                          <span className="mx-2">|</span>
                          <span className="font-semibold text-violet-700">Indirect: {companySettings.indirect_cost_percent || 0}%</span>
                        </div>
                      </div>
                      <p className="text-[10px] text-gray-400 mt-0.5">Split of project value between direct costs and indirect/overhead costs</p>
                    </div>
                    <div className="space-y-2 md:col-span-2">
                      <Label htmlFor="logo_url">Logo URL</Label>
                      <Input
                        id="logo_url"
                        data-testid="company-logo-input"
                        value={companySettings.logo_url}
                        onChange={(e) => setCompanySettings({...companySettings, logo_url: e.target.value})}
                        placeholder="https://example.com/logo.png"
                      />
                      {companySettings.logo_url && (
                        <div className="mt-2">
                          <img src={companySettings.logo_url} alt="Logo preview" className="h-16 object-contain" />
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button type="submit" disabled={saving} className="gap-2">
                      <Save className="h-4 w-4" />
                      {saving ? 'Saving...' : 'Save Settings'}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="quick-links">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-6">
              <Card className="hover:shadow-md transition-shadow cursor-pointer active:bg-gray-50" onClick={() => window.location.href = '/packages'}>
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
                    <Package className="h-4 w-4 sm:h-5 sm:w-5 text-indigo-600" />
                    Package Management
                  </CardTitle>
                  <CardDescription className="text-xs sm:text-sm">Define project packages with scope, materials & labour</CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
                  <p className="text-xl sm:text-2xl font-bold text-indigo-600">Packages A, B, C</p>
                </CardContent>
              </Card>
              
              <Card className="hover:shadow-md transition-shadow cursor-pointer active:bg-gray-50" onClick={() => window.location.href = '/materials'}>
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
                    <Package className="h-4 w-4 sm:h-5 sm:w-5 text-green-600" />
                    Material Management
                  </CardTitle>
                  <CardDescription className="text-xs sm:text-sm">Manage material master data, categories, and units</CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
                  <p className="text-xl sm:text-2xl font-bold text-green-600">{summary?.materials_count || 0} Materials</p>
                </CardContent>
              </Card>
              
              <Card className="hover:shadow-md transition-shadow cursor-pointer active:bg-gray-50" onClick={() => window.location.href = '/vendor-management'}>
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
                    <Truck className="h-4 w-4 sm:h-5 sm:w-5 text-purple-600" />
                    Vendor Management
                  </CardTitle>
                  <CardDescription className="text-xs sm:text-sm">Manage vendor master data and payment terms</CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
                  <p className="text-xl sm:text-2xl font-bold text-purple-600">{summary?.vendors_count || 0} Vendors</p>
                </CardContent>
              </Card>
              
              <Card className="hover:shadow-md transition-shadow cursor-pointer active:bg-gray-50 sm:col-span-2 lg:col-span-1" onClick={() => window.location.href = '/users'}>
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
                    <Users className="h-4 w-4 sm:h-5 sm:w-5 text-orange-600" />
                    User Management
                  </CardTitle>
                  <CardDescription className="text-xs sm:text-sm">Manage users and their role assignments</CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
                  <p className="text-xl sm:text-2xl font-bold text-orange-600">{summary?.users_count || 0} Users</p>
                </CardContent>
              </Card>

              <Card className="hover:shadow-md transition-shadow cursor-pointer active:bg-gray-50" onClick={() => window.location.href = '/settings/stages?type=pre_sales'} data-testid="quick-link-presales-stages">
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
                    <ArrowDownRight className="h-4 w-4 sm:h-5 sm:w-5 text-indigo-600" />
                    Pre-Sales Stages
                  </CardTitle>
                  <CardDescription className="text-xs sm:text-sm">Manage pipeline stages for the pre-sales CRM module</CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
                  <p className="text-xl sm:text-2xl font-bold text-indigo-600">Pipeline Config</p>
                </CardContent>
              </Card>

              <Card className="hover:shadow-md transition-shadow cursor-pointer active:bg-gray-50" onClick={() => window.location.href = '/settings/stages?type=sales'} data-testid="quick-link-sales-stages">
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
                    <GitBranch className="h-4 w-4 sm:h-5 sm:w-5 text-emerald-600" />
                    Sales Stages
                  </CardTitle>
                  <CardDescription className="text-xs sm:text-sm">Manage pipeline stages for the sales CRM module</CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
                  <p className="text-xl sm:text-2xl font-bold text-emerald-600">Pipeline Config</p>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* ────────── CRE Module Settings (Super Admin) ────────── */}
          {user?.role === 'super_admin' && (
            <TabsContent value="cre-module">
              <Card>
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="text-base sm:text-lg flex items-center gap-2">
                    <Headphones className="h-5 w-5 text-amber-600" /> CRE Module
                  </CardTitle>
                  <CardDescription className="text-xs sm:text-sm">
                    Control which optional tabs appear on every CRE Board. Changes apply to all CRE users immediately.
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-4 sm:p-6 pt-0 space-y-4">
                  <div className="flex items-start justify-between gap-4 p-4 rounded-lg border bg-slate-50">
                    <div className="flex-1">
                      <p className="text-sm font-semibold text-gray-900">Show "All Projects" tab</p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        When ON, every CRE sees a full project listing tab on their board. Turn this OFF to keep CREs focused on Payment Schedule, Final Estimate and DT-level work.
                      </p>
                    </div>
                    <Switch
                      checked={creModuleSettings.show_all_projects_tab}
                      onCheckedChange={(v) => handleCreSettingChange('show_all_projects_tab', v)}
                      disabled={creSaving}
                      data-testid="settings-toggle-all-projects"
                    />
                  </div>
                  <div className="flex items-start justify-between gap-4 p-4 rounded-lg border bg-slate-50">
                    <div className="flex-1">
                      <p className="text-sm font-semibold text-gray-900">Show "Income" tab</p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        When ON, every CRE sees an income-history tab listing approved/rejected income records. Turn this OFF for a leaner workflow.
                      </p>
                    </div>
                    <Switch
                      checked={creModuleSettings.show_income_tab}
                      onCheckedChange={(v) => handleCreSettingChange('show_income_tab', v)}
                      disabled={creSaving}
                      data-testid="settings-toggle-income"
                    />
                  </div>
                  <p className="text-[11px] text-gray-400 pt-2 border-t">
                    Settings are saved instantly. CRE users will see the change on their next page load.
                  </p>
                </CardContent>
              </Card>
            </TabsContent>
          )}

          {/* Aug 29 2026 — moved here from the top-nav "User App" item, right
              after CRE Module. Embeds the existing /user-app page unchanged
              (same iframe + ?embedded=1 pattern used to host Accounts Board
              inside Finance Board) rather than duplicating its logic —
              AppHeader auto-suppresses its own header when it detects
              embedded=1 / being inside an iframe. */}
          {user?.role === 'super_admin' && (
            <TabsContent value="user-app">
              <Card>
                <CardContent className="p-0">
                  <iframe
                    src="/user-app?embedded=1"
                    title="User App"
                    className="w-full border-0 rounded-lg"
                    style={{ height: 'calc(100vh - 260px)', minHeight: 500 }}
                    data-testid="settings-user-app-iframe"
                  />
                </CardContent>
              </Card>
            </TabsContent>
          )}

          {user?.role === 'super_admin' && (
            <TabsContent value="branding">
              <Card>
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="text-base sm:text-lg flex items-center gap-2">
                    <Building2 className="h-5 w-5 text-indigo-600" /> App Branding
                  </CardTitle>
                  <CardDescription className="text-xs sm:text-sm">
                    Change the app name, login logo, and favicon. New images take effect immediately for everyone (browsers will auto-bust the cache via a version query string).
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-4 sm:p-6 pt-0 space-y-5">
                  <div className="space-y-1.5">
                    <Label htmlFor="brand-name-input" className="text-sm">App Name</Label>
                    <div className="flex gap-2">
                      <Input
                        id="brand-name-input"
                        value={brandName}
                        onChange={(e) => setBrandName(e.target.value)}
                        placeholder="My Home USB"
                        maxLength={80}
                        data-testid="branding-name-input"
                      />
                      <Button onClick={saveBrandName} disabled={brandSaving} data-testid="branding-name-save">
                        <Save className="h-4 w-4 mr-1" /> {brandSaving ? 'Saving…' : 'Save'}
                      </Button>
                    </div>
                    <p className="text-[11px] text-gray-500">Shown on the browser tab, login screen, and sidebar header.</p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-lg border p-4 bg-slate-50">
                      <p className="text-sm font-semibold mb-2">Login Logo</p>
                      <div className="h-24 w-24 mx-auto rounded-md bg-white border flex items-center justify-center overflow-hidden">
                        {branding?.logo_url && (
                          <img src={branding.logo_url} alt="logo" className="max-h-full max-w-full object-contain" data-testid="branding-logo-preview" />
                        )}
                      </div>
                      <p className="text-[11px] text-gray-500 mt-2 text-center">Recommended: 500 × 500 PNG / WebP, ≤ 2 MB</p>
                      <Input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(e) => uploadBrandAsset('logo', e)} className="mt-2" data-testid="branding-logo-upload" />
                    </div>
                    <div className="rounded-lg border p-4 bg-slate-50">
                      <p className="text-sm font-semibold mb-2">Favicon</p>
                      <div className="h-24 w-24 mx-auto rounded-md bg-white border flex items-center justify-center overflow-hidden">
                        {branding?.favicon_url && (
                          <img src={branding.favicon_url} alt="favicon" className="max-h-full max-w-full object-contain" data-testid="branding-favicon-preview" />
                        )}
                      </div>
                      <p className="text-[11px] text-gray-500 mt-2 text-center">Recommended: 512 × 512 PNG, ≤ 2 MB (used for browser tab + PWA install)</p>
                      <Input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => uploadBrandAsset('favicon', e)} className="mt-2" data-testid="branding-favicon-upload" />
                    </div>
                  </div>

                  <p className="text-[11px] text-gray-400 pt-2 border-t">
                    Last updated: {branding?.updated_at ? new Date(branding.updated_at).toLocaleString() : '—'} · Logo v{branding?.logo_version ?? 0} · Favicon v{branding?.favicon_version ?? 0}
                  </p>
                </CardContent>
              </Card>
            </TabsContent>
          )}

          {user?.role === 'super_admin' && (
            <TabsContent value="login-details">
              <Card>
                <CardHeader className="p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <CardTitle className="text-base sm:text-lg flex items-center gap-2">
                      <Wifi className="h-5 w-5 text-emerald-600" /> Login Details
                    </CardTitle>
                    <CardDescription className="text-xs sm:text-sm">
                      Who's logged in right now, and every user's last login / last logout. "Live" means their session cookie hasn't expired yet — closing a tab without logging out still shows Online until it expires naturally.
                    </CardDescription>
                  </div>
                  <Button variant="outline" size="sm" onClick={fetchLoginDetails} disabled={loginDetailsLoading} className="self-start sm:self-auto shrink-0" data-testid="login-details-refresh">
                    <RefreshCw className={`h-3.5 w-3.5 mr-1 ${loginDetailsLoading ? 'animate-spin' : ''}`} /> Refresh
                  </Button>
                </CardHeader>
                <CardContent className="p-4 sm:p-6 pt-0">
                  {!loginDetails ? (
                    <p className="text-sm text-gray-400 py-8 text-center">{loginDetailsLoading ? 'Loading…' : 'No data yet'}</p>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-5">
                        <div className="rounded-lg border bg-emerald-50 border-emerald-200 p-3">
                          <p className="text-[10px] uppercase font-semibold text-emerald-700">Live Now</p>
                          <p className="text-2xl font-extrabold text-emerald-800" data-testid="login-details-live-count">{loginDetails.live_count}</p>
                        </div>
                        <div className="rounded-lg border bg-gray-50 p-3">
                          <p className="text-[10px] uppercase font-semibold text-gray-500">Total Users</p>
                          <p className="text-2xl font-extrabold text-gray-800">{loginDetails.total_users}</p>
                        </div>
                        <div className="rounded-lg border bg-gray-50 p-3 col-span-2 sm:col-span-1">
                          <p className="text-[10px] uppercase font-semibold text-gray-500">As of</p>
                          <p className="text-sm font-semibold text-gray-700 mt-1">{new Date(loginDetails.as_of).toLocaleString('en-IN')}</p>
                        </div>
                      </div>

                      {isMobile ? (
                        <div className="divide-y border rounded-lg" data-testid="login-details-cards">
                          {(loginDetails.users || [])
                            .slice()
                            .sort((a, b) => (Number(b.is_online) - Number(a.is_online)) || (new Date(b.last_login || 0) - new Date(a.last_login || 0)))
                            .map(u => (
                            <div key={u.user_id} className="p-3" data-testid={`login-details-card-${u.user_id}`}>
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-sm font-medium text-gray-800 truncate">{u.name}</p>
                                  <p className="text-xs text-gray-500 truncate">{u.email}</p>
                                  <p className="text-[11px] text-gray-500 capitalize">
                                    {(u.role || '').replace(/_/g, ' ')}
                                    {u.is_online && u.ip_address && <span className="normal-case text-gray-400"> · {u.ip_address}</span>}
                                  </p>
                                </div>
                                {u.is_online ? (
                                  <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-full">
                                    <Circle className="h-2 w-2 fill-emerald-500 text-emerald-500" /> Online
                                  </span>
                                ) : (
                                  <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-semibold text-gray-500 bg-gray-50 border border-gray-200 px-1.5 py-0.5 rounded-full">
                                    <Circle className="h-2 w-2 fill-gray-400 text-gray-400" /> Offline
                                  </span>
                                )}
                              </div>
                              <div className="grid grid-cols-2 gap-2 mt-1.5 text-[11px]">
                                <p className="text-gray-400">Last login <span className="block text-gray-700">{fmtShortStamp(u.last_login)}</span></p>
                                <p className="text-gray-400">Last logout <span className="block text-gray-700">{fmtShortStamp(u.last_logout)}</span></p>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs" data-testid="login-details-table">
                          <thead className="bg-gray-50 border-b">
                            <tr>
                              <th className="px-3 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Status</th>
                              <th className="px-3 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Name</th>
                              <th className="px-3 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Email</th>
                              <th className="px-3 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Role</th>
                              <th className="px-3 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Last Login</th>
                              <th className="px-3 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Last Logout</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y">
                            {(loginDetails.users || [])
                              .slice()
                              .sort((a, b) => (Number(b.is_online) - Number(a.is_online)) || (new Date(b.last_login || 0) - new Date(a.last_login || 0)))
                              .map(u => (
                              <tr key={u.user_id} className="hover:bg-gray-50" data-testid={`login-details-row-${u.user_id}`}>
                                <td className="px-3 py-2">
                                  {u.is_online ? (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-full">
                                      <Circle className="h-2 w-2 fill-emerald-500 text-emerald-500" /> Online
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-gray-500 bg-gray-50 border border-gray-200 px-1.5 py-0.5 rounded-full">
                                      <Circle className="h-2 w-2 fill-gray-400 text-gray-400" /> Offline
                                    </span>
                                  )}
                                </td>
                                <td className="px-3 py-2 font-medium text-gray-800">
                                  {u.name}
                                  {u.is_online && u.ip_address && <span className="block text-[10px] text-gray-400 font-normal">{u.ip_address}</span>}
                                </td>
                                <td className="px-3 py-2 text-gray-600">{u.email}</td>
                                <td className="px-3 py-2 text-gray-600 capitalize">{(u.role || '').replace(/_/g, ' ')}</td>
                                <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{u.last_login ? new Date(u.last_login).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                                <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{u.last_logout ? new Date(u.last_logout).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          )}

          {user?.role === 'super_admin' && (
            <TabsContent value="admin-login-history">
              <Card>
                <CardHeader className="p-4 sm:p-6 flex flex-row items-center justify-between gap-3 flex-wrap">
                  <div>
                    <CardTitle className="text-base sm:text-lg flex items-center gap-2">
                      <ShieldCheck className="h-5 w-5 text-indigo-600" /> Super Admin Login History
                    </CardTitle>
                    <CardDescription className="text-xs sm:text-sm">
                      Every Super Admin sign-in on record — date, time, IP address, method and device — plus failed attempts. Reconstructed from the audit log, so it covers history already recorded, not only from today.
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Select
                      value={String(adminHistoryDays)}
                      onValueChange={(v) => { setAdminHistoryDays(Number(v)); fetchAdminHistory(Number(v), adminHistoryFailed); }}
                    >
                      <SelectTrigger className="h-8 w-[130px] text-xs" data-testid="admin-history-range"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="0">All time</SelectItem>
                        <SelectItem value="7">Last 7 days</SelectItem>
                        <SelectItem value="30">Last 30 days</SelectItem>
                        <SelectItem value="90">Last 90 days</SelectItem>
                      </SelectContent>
                    </Select>
                    <label className="flex items-center gap-1.5 text-[11px] text-gray-600 cursor-pointer">
                      <Switch
                        checked={adminHistoryFailed}
                        onCheckedChange={(v) => { setAdminHistoryFailed(v); fetchAdminHistory(adminHistoryDays, v); }}
                        data-testid="admin-history-failed-toggle"
                      />
                      Failed attempts
                    </label>
                    <Button variant="outline" size="sm" onClick={() => fetchAdminHistory()} disabled={adminHistoryLoading} data-testid="admin-history-refresh">
                      <RefreshCw className={`h-3.5 w-3.5 mr-1 ${adminHistoryLoading ? 'animate-spin' : ''}`} /> Refresh
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="p-4 sm:p-6 pt-0">
                  {!adminHistory ? (
                    <p className="text-sm text-gray-400 py-8 text-center">{adminHistoryLoading ? 'Loading…' : 'No data yet'}</p>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 mb-4">
                        {[
                          { label: 'Total Logins', value: adminHistory.summary?.total_logins ?? 0, cls: 'border-l-emerald-500 text-emerald-700' },
                          { label: 'Failed Attempts', value: adminHistory.summary?.failed_attempts ?? 0, cls: 'border-l-rose-500 text-rose-700' },
                          { label: 'Distinct IPs', value: adminHistory.summary?.distinct_ip_count ?? 0, cls: 'border-l-indigo-500 text-indigo-700' },
                          { label: 'Super Admins', value: adminHistory.summary?.super_admin_count ?? 0, cls: 'border-l-amber-500 text-amber-700' },
                          { label: 'Showing', value: adminHistory.count ?? 0, cls: 'border-l-gray-400 text-gray-700', wide: true },
                        ].map((t) => (
                          <div key={t.label} className={`rounded-lg border-l-4 bg-white p-3 shadow-sm ${t.cls.split(' ')[0]} ${t.wide ? 'col-span-2 sm:col-span-1' : ''}`}>
                            <p className="text-[10px] uppercase tracking-wider text-gray-500 font-semibold">{t.label}</p>
                            <p className={`text-lg font-bold ${t.cls.split(' ')[1]}`}>{t.value}</p>
                          </div>
                        ))}
                      </div>

                      <p className="text-[11px] text-gray-500 mb-3">
                        First recorded login: <strong>{fmtStamp(adminHistory.summary?.first_login)}</strong> · Most recent: <strong>{fmtStamp(adminHistory.summary?.last_login)}</strong> · Range: {adminHistory.scope}
                      </p>

                      {adminHistory.ip_accuracy_note && (
                        <div className="flex items-start gap-2 rounded border border-amber-200 bg-amber-50 px-3 py-2 mb-4">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-600 mt-0.5 shrink-0" />
                          <p className="text-[11px] text-amber-800">{adminHistory.ip_accuracy_note}</p>
                        </div>
                      )}

                      {(adminHistory.per_admin || []).length > 0 && (
                        <div className="mb-5">
                          <p className="text-xs font-semibold text-gray-700 mb-1.5">Per Super Admin</p>
                          {isMobile ? (
                            <div className="divide-y border rounded-lg" data-testid="admin-history-per-admin-cards">
                              {adminHistory.per_admin.map((a) => (
                                <div key={a.user_id} className="p-3">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <p className="text-sm font-medium truncate">{a.name || '—'}</p>
                                      <p className="text-xs text-gray-500 truncate">{a.email || '—'}</p>
                                    </div>
                                    <div className="shrink-0 text-right text-xs">
                                      <p><span className="font-bold text-emerald-700">{a.login_count}</span> <span className="text-gray-500">logins</span></p>
                                      <p className="text-gray-500">{a.distinct_ips} IPs</p>
                                    </div>
                                  </div>
                                  <div className="grid grid-cols-2 gap-2 mt-1.5 text-[11px]">
                                    <p className="text-gray-400">First login <span className="block text-gray-700">{fmtStamp(a.first_login)}</span></p>
                                    <p className="text-gray-400">Last login <span className="block text-gray-700">{fmtStamp(a.last_login)}</span></p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                          <div className="overflow-x-auto border rounded">
                            <table className="w-full text-xs">
                              <thead className="bg-gray-50">
                                <tr>
                                  <th className="text-left px-3 py-2 font-medium text-gray-500">Name</th>
                                  <th className="text-left px-3 py-2 font-medium text-gray-500">Email</th>
                                  <th className="text-right px-3 py-2 font-medium text-gray-500">Logins</th>
                                  <th className="text-right px-3 py-2 font-medium text-gray-500">Distinct IPs</th>
                                  <th className="text-left px-3 py-2 font-medium text-gray-500">First Login</th>
                                  <th className="text-left px-3 py-2 font-medium text-gray-500">Last Login</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y">
                                {adminHistory.per_admin.map((a) => (
                                  <tr key={a.user_id} className="hover:bg-gray-50">
                                    <td className="px-3 py-2 font-medium">{a.name || '—'}</td>
                                    <td className="px-3 py-2 text-gray-600">{a.email || '—'}</td>
                                    <td className="px-3 py-2 text-right font-bold text-emerald-700">{a.login_count}</td>
                                    <td className="px-3 py-2 text-right">{a.distinct_ips}</td>
                                    <td className="px-3 py-2 text-gray-600">{fmtStamp(a.first_login)}</td>
                                    <td className="px-3 py-2 text-gray-600">{fmtStamp(a.last_login)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          )}
                        </div>
                      )}

                      <p className="text-xs font-semibold text-gray-700 mb-1.5">Full event log ({adminHistory.count})</p>
                      {isMobile ? (
                        <div className="border rounded-lg" data-testid="admin-history-event-cards">
                          {(adminHistory.events || []).length === 0 ? (
                            <p className="px-4 py-8 text-center text-xs text-gray-400">No login events recorded in this range.</p>
                          ) : (
                            <div className="divide-y">
                              {adminHistory.events.slice(0, adminEventsVisible).map((e, i) => (
                                <div key={e.audit_id || i} className="p-3 text-xs">
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="text-gray-400 tabular-nums shrink-0">{i + 1}.</span>
                                      <span className={`shrink-0 inline-flex text-[10px] font-semibold px-1.5 py-0.5 rounded-full border ${
                                        e.action === 'login' ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                                        : e.action === 'logout' ? 'text-gray-600 bg-gray-50 border-gray-200'
                                        : 'text-rose-700 bg-rose-50 border-rose-200'}`}>
                                        {e.action === 'login' ? 'Login' : e.action === 'logout' ? 'Logout' : 'Failed'}
                                      </span>
                                      <span className="font-medium truncate">{e.name || '—'}</span>
                                    </div>
                                    <span className="shrink-0 text-[11px] text-gray-500 tabular-nums">{fmtShortStamp(e.timestamp)}</span>
                                  </div>
                                  {e.reason && <p className="mt-0.5 text-[10px] text-rose-600 break-words">{e.reason}</p>}
                                  <p className="mt-1 text-[11px] text-gray-500 truncate">{e.email || '—'}</p>
                                  <p className="text-[11px] text-gray-500 break-words">
                                    <span className="font-mono text-gray-700">{e.ip_address || '—'}</span>
                                    {' · '}{e.method || '—'}{' · '}<span title={e.user_agent || ''}>{shortDevice(e.user_agent)}</span>
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}
                          {(adminHistory.events || []).length > adminEventsVisible && (
                            <button
                              type="button"
                              onClick={() => setAdminEventsVisible(v => v + ADMIN_EVENTS_PAGE)}
                              className="w-full py-3 text-sm font-medium text-indigo-600 border-t active:bg-indigo-50"
                              data-testid="admin-history-show-more"
                            >
                              Show {Math.min(ADMIN_EVENTS_PAGE, adminHistory.events.length - adminEventsVisible)} more · {adminHistory.events.length - adminEventsVisible} left
                            </button>
                          )}
                        </div>
                      ) : (
                      <div className="overflow-x-auto border rounded max-h-[520px] overflow-y-auto">
                        <table className="w-full text-xs">
                          <thead className="bg-gray-50 sticky top-0">
                            <tr>
                              <th className="text-left px-3 py-2 font-medium text-gray-500">#</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-500">Date &amp; Time</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-500">Event</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-500">Name</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-500">Email</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-500">IP Address</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-500">Method</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-500">Device</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y">
                            {(adminHistory.events || []).length === 0 ? (
                              <tr><td colSpan={8} className="px-4 py-8 text-center text-gray-400">No login events recorded in this range.</td></tr>
                            ) : adminHistory.events.map((e, i) => (
                              <tr key={e.audit_id || i} className="hover:bg-gray-50">
                                <td className="px-3 py-2 text-gray-400">{i + 1}</td>
                                <td className="px-3 py-2 whitespace-nowrap">{fmtStamp(e.timestamp)}</td>
                                <td className="px-3 py-2">
                                  <span className={`inline-flex text-[10px] font-semibold px-1.5 py-0.5 rounded-full border ${
                                    e.action === 'login' ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                                    : e.action === 'logout' ? 'text-gray-600 bg-gray-50 border-gray-200'
                                    : 'text-rose-700 bg-rose-50 border-rose-200'}`}>
                                    {e.action === 'login' ? 'Login' : e.action === 'logout' ? 'Logout' : 'Failed'}
                                  </span>
                                  {e.reason && <span className="ml-1 text-[10px] text-rose-600">{e.reason}</span>}
                                </td>
                                <td className="px-3 py-2 font-medium">{e.name || '—'}</td>
                                <td className="px-3 py-2 text-gray-600">{e.email || '—'}</td>
                                <td className="px-3 py-2 font-mono text-[11px]">{e.ip_address}</td>
                                <td className="px-3 py-2 text-gray-600">{e.method || '—'}</td>
                                <td className="px-3 py-2 text-gray-600" title={e.user_agent || ''}>{shortDevice(e.user_agent)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          )}
        </Tabs>
      </div>
      <MobileBottomNav user={user} />
    </div>
  );
}
