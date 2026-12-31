// Settings > WhatsApp Setup (Super Admin): connect the Meta WhatsApp Cloud API
// used by the Sales flow. Ported from DrawleadOS (Campaigns > Setup).
// Backend: backend/routes/whatsapp.py (prefix /api/whatsapp).
import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, Copy, Pencil, Plus, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

const API = `${process.env.REACT_APP_BACKEND_URL}/api/whatsapp`;

const TIMEZONE_OPTIONS = [
  ['Asia/Kolkata', 'India (IST)'], ['Asia/Dubai', 'UAE (GST)'], ['Asia/Riyadh', 'Saudi Arabia'], ['Asia/Qatar', 'Qatar'],
  ['Asia/Kuwait', 'Kuwait'], ['Asia/Bahrain', 'Bahrain'], ['Asia/Muscat', 'Oman'], ['Asia/Singapore', 'Singapore'],
  ['Asia/Kuala_Lumpur', 'Malaysia'], ['Asia/Colombo', 'Sri Lanka'], ['Asia/Dhaka', 'Bangladesh'], ['Asia/Kathmandu', 'Nepal'],
  ['Europe/London', 'United Kingdom'], ['Europe/Paris', 'Central Europe'],
  ['America/New_York', 'US Eastern'], ['America/Los_Angeles', 'US Pacific'], ['UTC', 'UTC'],
];

// Tokens a template can use — filled from the Sales / Pre-Sales lead when sent.
const TEMPLATE_TOKENS = ['name', 'phone', 'city', 'sales_person', 'company', 'package'];
const SAMPLE = {
  name: 'Ravi Kumar', phone: '+919876543210', city: 'Chennai', location: 'Chennai',
  sales_person: 'Arun', company: 'Urban Space Builders', package: 'Premium Home Package',
};
// Stored bodies use Meta's {{1}}, {{2}}…; turn them back into named tokens for editing.
const SOURCE_TOKEN = { name: 'name', phone: 'phone', city: 'city', sales_person: 'sales_person', company_name: 'company', package_name: 'package' };

const templateStatusColor = (s) => ({
  APPROVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  PENDING: 'bg-amber-50 text-amber-700 border-amber-200',
  REJECTED: 'bg-red-50 text-red-700 border-red-200',
}[s] || 'bg-gray-50 text-gray-600 border-gray-200');

const detail = (e, fallback) => e?.response?.data?.detail || fallback;
const errText = (er) => er && `code ${er.code}${er.subcode ? `, subcode ${er.subcode}` : ''}${er.fbtrace_id ? `, fbtrace_id ${er.fbtrace_id}` : ''} — ${er.message}`;
const copyText = async (v) => {
  try { await navigator.clipboard.writeText(v); toast.success('Copied'); } catch { toast.error('Could not copy. Select the text and copy it.'); }
};

export default function WhatsAppSetupTab() {
  const [settings, setSettings] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showNewTemplate, setShowNewTemplate] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [businessId, setBusinessId] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [discovery, setDiscovery] = useState(null);
  const [tokenChecking, setTokenChecking] = useState(false);
  const [tokenCheck, setTokenCheck] = useState(null);

  const loadSettings = useCallback(async () => {
    try {
      const s = (await axios.get(`${API}/settings`)).data;
      setSettings(s);
      setShowGuide((g) => g || !s.configured);
      setForm({
        access_token: '', app_secret: '',
        phone_number_id: s.phone_number_id, waba_id: s.waba_id, verify_token: s.verify_token, app_id: s.app_id || '',
        api_version: s.api_version, local_country_code: s.local_country_code,
        international_country_code: s.international_country_code, daily_send_cap: s.daily_send_cap,
        default_timezone: s.default_timezone || 'Asia/Kolkata',
      });
    } catch (e) {
      toast.error(detail(e, 'Could not load WhatsApp settings'));
    }
  }, []);
  const loadTemplates = useCallback(async () => {
    try { setTemplates((await axios.get(`${API}/templates`)).data || []); } catch { /* shown as empty */ }
  }, []);
  useEffect(() => { loadSettings(); loadTemplates(); }, [loadSettings, loadTemplates]);

  if (!settings || !form) return <p className="text-sm text-gray-500 p-4">Loading…</p>;
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const webhookUrl = settings.webhook_url;

  const save = async () => {
    setSaving(true);
    try {
      await axios.put(`${API}/settings`, { ...form, daily_send_cap: Number(form.daily_send_cap) || 250 });
      toast.success('WhatsApp settings saved');
      loadSettings();
    } catch (e) { toast.error(detail(e, 'Failed to save settings')); } finally { setSaving(false); }
  };
  const test = async () => {
    setTesting(true); setTestResult(null);
    try { setTestResult((await axios.post(`${API}/settings/test`)).data); toast.success('Connected to WhatsApp'); }
    catch (e) { toast.error(detail(e, 'Connection test failed'), { duration: 30000 }); } finally { setTesting(false); }
  };
  const sync = async () => {
    setSyncing(true);
    try {
      const res = await axios.post(`${API}/templates/sync`);
      toast.success(`Synced ${res.data.total} templates · ${res.data.approved} approved`);
      loadTemplates();
    } catch (e) { toast.error(detail(e, 'Failed to sync templates'), { duration: 30000 }); } finally { setSyncing(false); }
  };
  const discoverWaba = async () => {
    setDiscovering(true); setDiscovery(null);
    try { setDiscovery((await axios.post(`${API}/settings/discover-waba`, { business_id: businessId })).data); }
    catch (e) { toast.error(detail(e, 'WABA lookup failed'), { duration: 30000 }); } finally { setDiscovering(false); }
  };
  const runTokenCheck = async () => {
    setTokenChecking(true); setTokenCheck(null);
    try { setTokenCheck((await axios.post(`${API}/settings/token-check`)).data); }
    catch (e) { toast.error(detail(e, 'Token check failed'), { duration: 30000 }); } finally { setTokenChecking(false); }
  };
  const applyWaba = async (id) => {
    try {
      await axios.put(`${API}/settings`, { waba_id: id });
      toast.success(`WABA ID set to ${id}`);
      setDiscovery(null);
      loadSettings();
    } catch (e) { toast.error(detail(e, 'Failed to save WABA ID')); }
  };

  const field = (label, key, props = {}) => (
    <div className="space-y-1">
      <Label className="text-sm">{label}</Label>
      <Input value={form[key] ?? ''} onChange={set(key)} data-testid={`wa-field-${key}`} {...props} />
    </div>
  );
  const verifyToken = form.verify_token;

  return (
    <div className="space-y-4" data-testid="whatsapp-setup-tab">
      {/* Setup guide */}
      <Card>
        <button type="button" onClick={() => setShowGuide(!showGuide)} className="w-full px-4 sm:px-6 py-4 flex items-center justify-between font-semibold text-left" data-testid="wa-guide-toggle">
          <span>Meta WhatsApp Cloud API — setup guide</span>
          {showGuide ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </button>
        {showGuide && (
          <ol className="px-8 sm:px-10 pb-5 space-y-3 text-sm list-decimal text-gray-600">
            <li><b className="text-gray-900">Get a dedicated number.</b> Use a number that is <i>not</i> active on the regular WhatsApp or WhatsApp Business app (or delete that account first) — a number can live on the Cloud API or the app, not both. It must be able to receive an SMS or voice call for verification.</li>
            <li><b className="text-gray-900">Meta Business portfolio.</b> At <a className="text-indigo-600 underline" href="https://business.facebook.com" target="_blank" rel="noopener noreferrer">business.facebook.com</a> create (or open) your business portfolio and complete <i>Business verification</i> under Security Center. Unverified businesses are limited to 250 business-initiated chats per 24 hours.</li>
            <li><b className="text-gray-900">Create the app.</b> At <a className="text-indigo-600 underline" href="https://developers.facebook.com/apps" target="_blank" rel="noopener noreferrer">developers.facebook.com/apps</a> → Create app → use case <i>Other</i> → type <i>Business</i> → link it to your portfolio. In the app dashboard, add the <i>WhatsApp</i> product.</li>
            <li><b className="text-gray-900">Add your number.</b> WhatsApp → API Setup → <i>Add phone number</i>. Enter the display name (must match your business name) and verify by SMS. Copy the <b>Phone number ID</b> and <b>WhatsApp Business Account ID</b> shown there into the fields below. Add a payment method in WhatsApp Manager → Payment settings (marketing templates are billed per message).</li>
            <li><b className="text-gray-900">Permanent access token.</b> The token on the API Setup page expires in 24 hours — don't use it. Instead: Business Settings → Users → <i>System users</i> → Add (role Admin) → <i>Assign assets</i>: your app (Full control) and your WhatsApp account (Full control) → <i>Generate new token</i> for your app with expiry <i>Never</i> and permissions <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>. Paste it into Access token below.</li>
            <li><b className="text-gray-900">App secret.</b> App settings → Basic → App secret → Show. Paste it below — the ERP uses it to verify that webhook calls really come from Meta.</li>
            <li><b className="text-gray-900">Save, then Test connection.</b> You should see your number, verified name and quality rating.</li>
            <li>
              <b className="text-gray-900">Webhook (for delivery ticks and replies).</b> In the app: WhatsApp → Configuration → Webhook → Edit. Callback URL:
              <span className="ml-1 inline-flex items-center gap-1 rounded bg-gray-100 px-2 py-0.5 font-mono text-xs text-gray-900">
                {webhookUrl}
                <button type="button" onClick={() => copyText(webhookUrl)} aria-label="Copy webhook URL"><Copy className="h-3 w-3" /></button>
              </span>
              <br />Verify token: the value in <i>Webhook verify token</i> below{verifyToken ? <> (<span className="font-mono">{verifyToken}</span>)</> : ' — set and save one first'}. Click <i>Verify and save</i>, then under Webhook fields <b>Subscribe</b> to <code>messages</code>. Finally publish the app (App Mode: <i>Live</i>) — in Development mode Meta only delivers webhooks for test numbers.
            </li>
            <li><b className="text-gray-900">Templates.</b> WhatsApp lets a business start a chat only with an approved template. Write one with <i>New Template</i> below (use {'{{name}}'}, {'{{city}}'}, {'{{sales_person}}'} to personalise for each lead), wait for approval (usually minutes, up to 24h), then <i>Sync templates</i>. Quick-reply buttons such as “Interested” / “Call me” help the Sales team see who wants a call.</li>
            <li><b className="text-gray-900">Send gently.</b> New numbers start at 250 business-initiated conversations / day; Meta raises the tier as quality stays high. Keep the daily cap at or below your tier, message only genuine leads, and honour “STOP” replies (the ERP marks those leads opted out automatically). Many blocks or reports will lower the number's quality rating and can restrict it.</li>
          </ol>
        )}
      </Card>

      {/* Connection */}
      <Card>
        <CardHeader className="p-4 sm:p-6 pb-2 sm:pb-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <CardTitle className="text-lg">Connection</CardTitle>
            <Badge variant="outline" className={settings.configured ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'} data-testid="wa-connection-status">
              {settings.configured ? 'Credentials saved' : 'Not connected'}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="p-4 sm:p-6 pt-2 sm:pt-2 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {field('Phone number ID *', 'phone_number_id', { placeholder: 'e.g. 123456789012345' })}
            {field('WhatsApp Business Account ID *', 'waba_id', { placeholder: 'e.g. 109876543210987' })}
            {field('Meta App ID (image uploads, auto-detected when available)', 'app_id', { placeholder: 'App dashboard → App ID' })}
            {field(`Access token *${settings.access_token_masked ? ` (saved: ${settings.access_token_masked})` : ''}`, 'access_token', { type: 'password', autoComplete: 'new-password', placeholder: settings.access_token_masked ? 'Leave blank to keep the saved token' : 'Permanent system-user token' })}
            {field(`App secret${settings.app_secret_set ? ' (saved)' : ''}`, 'app_secret', { type: 'password', autoComplete: 'new-password', placeholder: settings.app_secret_set ? 'Leave blank to keep the saved secret' : 'From App settings → Basic' })}
            {field('Webhook verify token', 'verify_token', { placeholder: 'Any random phrase — paste the same into Meta' })}
            {field('Graph API version', 'api_version')}
            {field('Country code for Local numbers', 'local_country_code', { placeholder: '91' })}
            {field('Country code for International numbers', 'international_country_code', { placeholder: '971' })}
            {field('Daily send cap', 'daily_send_cap', { type: 'number', min: 1 })}
            <div className="space-y-1">
              <Label className="text-sm">Default time zone</Label>
              <Select value={form.default_timezone} onValueChange={(v) => setForm({ ...form, default_timezone: v })}>
                <SelectTrigger data-testid="wa-field-default_timezone"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-72">{TIMEZONE_OPTIONS.map(([v, l]) => <SelectItem key={v} value={v}>{l} — {v}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-[11px] text-gray-500">Used for scheduled sends to numbers whose country isn't recognised.</p>
            </div>
          </div>
          <p className="text-xs text-gray-500">Country codes are added to numbers saved without one (e.g. “98765 43210” → 919876543210). Numbers that start with + or a country code are used as-is.</p>
          <div className="flex gap-2 flex-wrap">
            <Button onClick={save} disabled={saving} className="bg-indigo-600 hover:bg-indigo-700 text-white" data-testid="wa-settings-save">{saving ? 'Saving…' : 'Save'}</Button>
            <Button variant="outline" onClick={test} disabled={testing || !settings.configured} data-testid="wa-settings-test">{testing ? 'Testing…' : 'Test connection'}</Button>
          </div>
          {testResult && (
            <div className="text-sm rounded-lg p-3 bg-gray-50" data-testid="wa-test-result">
              {testResult.display_phone_number} · {testResult.verified_name} · Quality: <b>{testResult.quality_rating || '—'}</b>
              {testResult.messaging_limit_tier && <> · Tier: <b>{testResult.messaging_limit_tier}</b></>}
              {testResult.waba_ok && <> · WABA ID: <b className="text-emerald-600">OK</b></>}
            </div>
          )}

          {/* Saved token check */}
          <div className="border-t pt-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-sm font-medium">Saved token check</p>
              <Button variant="outline" size="sm" onClick={runTokenCheck} disabled={tokenChecking || !settings.configured} data-testid="wa-token-check">
                {tokenChecking ? 'Checking…' : 'Check saved token (v27.0)'}
              </Button>
            </div>
            {tokenCheck && (
              <div className="text-xs rounded-lg p-3 space-y-1 bg-gray-50" data-testid="wa-token-check-result">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className={tokenCheck.ok ? 'text-emerald-600' : 'text-red-600'}>
                    <b>{tokenCheck.call}</b> → {tokenCheck.ok
                      ? `OK (${tokenCheck.templates.map(t => `${t.name} ${t.status}`).join(', ') || 'no templates'})`
                      : `FAILED — ${errText(tokenCheck.error)}`}
                  </p>
                  <Button size="sm" variant="ghost" onClick={() => copyText(JSON.stringify(tokenCheck, null, 2))}><Copy className="h-3.5 w-3.5 mr-1" /> Copy</Button>
                </div>
                <p className="text-gray-500">
                  Header: <span className="font-mono">{tokenCheck.token.authorization_header}</span> · Bearer prefixes: {tokenCheck.token.bearer_prefix_count}
                  {' '}· Source: {tokenCheck.token.source} · Length saved/used: {tokenCheck.token.length_saved}/{tokenCheck.token.length_used}
                  {' '}· Whitespace: {tokenCheck.token.leading_or_trailing_whitespace || tokenCheck.token.inner_whitespace_or_newlines ? 'found (removed)' : 'none'}
                  {tokenCheck.token.had_bearer_prefix && ' · Saved token had a "Bearer" prefix (removed)'}
                </p>
                <p className="text-gray-500">
                  Token belongs to: {tokenCheck.token_owner.type || '—'} · app {tokenCheck.token_owner.app_name || '—'} ({tokenCheck.token_owner.app_id || '—'})
                  {tokenCheck.token_owner.user_id && <> · user/system user ID {tokenCheck.token_owner.user_id}</>}
                  {' '}· scopes: {tokenCheck.token_owner.scopes.join(', ') || '—'}
                </p>
              </div>
            )}
          </div>

          {/* Find the right WABA ID */}
          <div className="border-t pt-4 space-y-2">
            <p className="text-sm font-medium">Find the right WABA ID</p>
            <p className="text-xs text-gray-500">
              Lists the WhatsApp accounts of your Business portfolio with the saved token, finds the one that holds Phone Number ID {settings.phone_number_id || '—'}, and tests its templates. Portfolio ID: Business Settings → Business info (or the <code>business_id=</code> in the business.facebook.com URL).
            </p>
            <div className="flex gap-2 flex-wrap">
              <Input value={businessId} onChange={(e) => setBusinessId(e.target.value)} placeholder="Business portfolio ID" className="max-w-xs" data-testid="wa-business-id" />
              <Button variant="outline" onClick={discoverWaba} disabled={discovering || !businessId.trim() || !settings.configured} data-testid="wa-find-waba">
                {discovering ? 'Checking…' : 'Find WABA'}
              </Button>
            </div>
            {discovery && (
              <div className="text-sm rounded-lg p-3 space-y-3 bg-gray-50" data-testid="wa-discovery">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p>
                    {discovery.matching_waba_id
                      ? <>Phone Number ID is in WABA <b className="font-mono">{discovery.matching_waba_id}</b>{discovery.matching_waba_id === discovery.saved_waba_id ? ' (the saved one)' : <> — saved WABA ID is <span className="font-mono">{discovery.saved_waba_id || 'empty'}</span></>}</>
                      : <span className="text-red-600">No WABA in this portfolio holds Phone Number ID {discovery.phone_number_id}.</span>}
                  </p>
                  <Button size="sm" variant="ghost" onClick={() => copyText(JSON.stringify(discovery, null, 2))}><Copy className="h-3.5 w-3.5 mr-1" /> Copy report</Button>
                </div>
                {discovery.wabas.map(w => (
                  <div key={w.id} className="rounded border bg-white p-2 space-y-1">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <p><b className="font-mono">{w.id}</b> {w.name && <>· {w.name}</>} <span className="text-gray-500">· {w.source}</span></p>
                      {w.has_saved_phone && w.templates_ok && !w.is_saved_waba && (
                        <Button size="sm" onClick={() => applyWaba(w.id)} className="bg-indigo-600 hover:bg-indigo-700 text-white">Use this WABA ID</Button>
                      )}
                    </div>
                    <p className="text-xs text-gray-500">
                      Numbers: {(w.phone_numbers || []).map(n => `${n.display} (ID ${n.id})`).join(', ') || 'none / not readable'}
                      {w.has_saved_phone && <b className="text-emerald-600"> · has your Phone Number ID</b>}
                    </p>
                    {'templates_ok' in w && (
                      <p className={`text-xs ${w.templates_ok ? 'text-emerald-600' : 'text-red-600'}`}>
                        /message_templates: {w.templates_ok
                          ? `OK — ${w.templates.map(t => `${t.name} (${t.status})`).join(', ') || 'no templates'}`
                          : `FAILED — ${errText(w.templates_error)}`}
                      </p>
                    )}
                  </div>
                ))}
                <div className="text-xs space-y-0.5">
                  {discovery.steps.map((st, i) => (
                    <p key={i} className={st.ok ? 'text-gray-500' : 'text-red-600'}>
                      {st.ok ? '✓' : '✗'} {st.call}{st.ok ? ` — ${st.count} result(s)` : ` — ${errText(st.error)}`}
                    </p>
                  ))}
                </div>
                {discovery.token_check && <p className="text-xs text-gray-500">Token: {discovery.token_check}</p>}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Message templates */}
      <Card className="overflow-hidden">
        <div className="px-4 sm:px-6 py-3 border-b flex items-center justify-between gap-2 flex-wrap">
          <p className="font-semibold">Message templates</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={sync} disabled={syncing || !settings.configured} data-testid="wa-sync-templates">
              <RefreshCw className={`h-4 w-4 mr-1 ${syncing ? 'animate-spin' : ''}`} /> Sync templates
            </Button>
            <Button size="sm" onClick={() => setShowNewTemplate(true)} disabled={!settings.configured} className="bg-indigo-600 hover:bg-indigo-700 text-white" data-testid="wa-new-template">
              <Plus className="h-4 w-4 mr-1" /> New Template
            </Button>
          </div>
        </div>
        <div className="divide-y">
          {templates.length === 0 && <p className="px-4 py-8 text-center text-sm text-gray-500">No templates yet — write one or sync from Meta.</p>}
          {templates.map((t) => (
            <div key={`${t.name}-${t.language}`} className="px-4 sm:px-6 py-3 space-y-1" data-testid={`wa-template-${t.name}`}>
              <div className="flex items-center gap-2 flex-wrap">
                <p className="font-medium">{t.name}</p>
                <span className="text-xs text-gray-500">{t.language} · {t.category}</span>
                <Badge variant="outline" className={templateStatusColor(t.status)}>{t.status}</Badge>
                {t.supported === false && <Badge variant="outline" className="bg-gray-50 text-gray-500" title={t.unsupported_reason}>Can't use in Sales flow</Badge>}
                <Button size="sm" variant="outline" className="ml-auto" disabled={!settings.configured} onClick={() => setEditingTemplate(t)}><Pencil className="h-3.5 w-3.5 mr-1" /> Edit</Button>
              </div>
              <p className="text-sm whitespace-pre-wrap text-gray-600">{t.body}</p>
              {t.rejected_reason && t.rejected_reason !== 'NONE' && <p className="text-xs text-red-600">Rejected: {t.rejected_reason}</p>}
              {t.unsupported_reason && <p className="text-xs text-gray-500">{t.unsupported_reason}</p>}
            </div>
          ))}
        </div>
      </Card>

      {showNewTemplate && (
        <TemplateDialog onClose={() => setShowNewTemplate(false)} onSaved={() => { setShowNewTemplate(false); loadTemplates(); }} />
      )}
      {editingTemplate && (
        <TemplateDialog template={editingTemplate} onClose={() => setEditingTemplate(null)} onSaved={() => { setEditingTemplate(null); loadTemplates(); }} />
      )}
    </div>
  );
}

const templateToForm = (t) => {
  const urlBtn = (t.buttons || []).find((b) => b.type === 'URL');
  return {
    name: t.name, language: t.language, category: t.category === 'UTILITY' ? 'UTILITY' : 'MARKETING',
    body: String(t.body || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => {
      const tok = SOURCE_TOKEN[(t.variable_map || [])[Number(n) - 1]];
      return tok ? `{{${tok}}}` : m;
    }),
    footer: t.footer || '',
    quick_replies: (t.buttons || []).filter((b) => b.type === 'QUICK_REPLY').map((b) => b.text).join(', '),
    booking_url: urlBtn?.url || '', booking_button_text: urlBtn?.text || 'Book a site visit',
  };
};

function TemplateDialog({ template = null, onClose, onSaved }) {
  const isEdit = !!template;
  const [form, setForm] = useState(() => (isEdit ? templateToForm(template) : {
    name: 'usb_sales_intro',
    language: 'en',
    category: 'MARKETING',
    body: 'Hi {{name}}, this is {{sales_person}} from {{company}}. Thank you for your interest in building your home with us in {{city}}.\n\nWould you like us to share package details and book a free site visit?',
    footer: 'Reply STOP to opt out',
    quick_replies: 'Interested, Call me later',
    booking_url: '', booking_button_text: 'Book a site visit',
  }));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [headerImage, setHeaderImage] = useState(isEdit && template.image_id ? { image_id: template.image_id, url: template.image_url } : null);
  const lostImage = isEdit && template.header?.format === 'IMAGE' && !headerImage;
  const bodyRef = useRef(null);

  const uploadImage = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 5 * 1024 * 1024) { toast.error('Choose a JPEG or PNG image under 5 MB'); return; }
    setUploading(true);
    try { setHeaderImage((await axios.post(`${API}/template-images`, file, { headers: { 'Content-Type': file.type } })).data); }
    catch (err) { toast.error(detail(err, 'Image upload failed')); }
    finally { setUploading(false); }
  };
  const insertToken = (tok) => {
    const el = bodyRef.current;
    const ins = `{{${tok}}}`;
    if (!el) { setForm({ ...form, body: form.body + ins }); return; }
    const { selectionStart: a, selectionEnd: b } = el;
    setForm({ ...form, body: form.body.slice(0, a) + ins + form.body.slice(b) });
  };
  const preview = form.body.replace(/\{\{\s*([a-z_ ]+)\s*\}\}/gi, (m, t) => SAMPLE[t.trim().toLowerCase()] ?? m);

  const submit = async () => {
    setSaving(true);
    try {
      const body = {
        ...form, image_id: headerImage?.image_id || '',
        quick_replies: form.quick_replies.split(',').map((s) => s.trim()).filter(Boolean),
      };
      if (isEdit) await axios.put(`${API}/templates/${template.template_id}`, body);
      else await axios.post(`${API}/templates`, body);
      toast.success(isEdit ? 'Changes sent to Meta for review — sync approval status in a few minutes' : 'Submitted to Meta for approval — sync templates in a few minutes');
      onSaved();
    } catch (e) {
      toast.error(detail(e, isEdit ? 'Meta rejected the edit' : 'Meta rejected the template'), { duration: 10000 });
    } finally { setSaving(false); }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" data-testid="wa-template-dialog">
        <DialogHeader><DialogTitle>{isEdit ? `Edit ${template.name}` : 'New WhatsApp Template'}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {isEdit && <p className="text-xs rounded-lg border p-2 text-gray-500">
            Meta reviews every edit again. Name and language can't change{template.status === 'APPROVED' ? ', nor the category of an approved template. An approved template can be edited once a day, up to 10 times a month' : ''}.
          </p>}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <Label>Template name</Label>
              <Input value={form.name} disabled={isEdit} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} />
            </div>
            <div className="space-y-1">
              <Label>Language</Label>
              <Select value={form.language} disabled={isEdit} onValueChange={(v) => setForm({ ...form, language: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {[['en', 'English'], ['en_US', 'English (US)'], ['en_GB', 'English (UK)'], ['ta', 'Tamil'], ['hi', 'Hindi'], ['te', 'Telugu'], ['kn', 'Kannada'], ['ml', 'Malayalam']].map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Category</Label>
              <Select value={form.category} disabled={isEdit && template.status === 'APPROVED'} onValueChange={(v) => setForm({ ...form, category: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="MARKETING">Marketing</SelectItem><SelectItem value="UTILITY">Utility</SelectItem></SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <Label>Message</Label>
              <div className="flex gap-1 flex-wrap">
                {TEMPLATE_TOKENS.map((t) => (
                  <button key={t} type="button" onClick={() => insertToken(t)} className="text-[11px] rounded border border-indigo-300 text-indigo-600 px-1.5 py-0.5">{`{{${t}}}`}</button>
                ))}
              </div>
            </div>
            <Textarea ref={bodyRef} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} rows={6} />
            <p className="text-[11px] text-gray-500">Don't start or end the message with a token. Each token is filled from the lead when the Sales team sends it. Intro messages to leads are normally approved as Marketing.</p>
          </div>
          <div className="space-y-2 rounded-lg border p-3">
            <Label>Header image (optional, JPEG or PNG, up to 5 MB)</Label>
            <Input type="file" accept="image/jpeg,image/png" disabled={uploading || saving} onChange={uploadImage} />
            {uploading && <p className="text-sm text-gray-500">Uploading image…</p>}
            {lostImage && <p className="text-xs text-amber-600">This template has an image header. Upload the image again to keep it — saving without one removes the header.</p>}
            {headerImage && <div className="flex items-center gap-3"><img src={headerImage.url} alt="Uploaded header" className="h-24 rounded object-contain" /><Button variant="outline" onClick={() => setHeaderImage(null)}>Remove</Button></div>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Button link (optional)</Label><Input type="url" placeholder="https://myhomeusb.com/…" value={form.booking_url} onChange={(e) => setForm({ ...form, booking_url: e.target.value })} /></div>
            <div className="space-y-1"><Label>Button text</Label><Input maxLength={25} value={form.booking_button_text} onChange={(e) => setForm({ ...form, booking_button_text: e.target.value })} /></div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Footer (optional)</Label>
              <Input value={form.footer} onChange={(e) => setForm({ ...form, footer: e.target.value })} maxLength={60} />
            </div>
            <div className="space-y-1">
              <Label>Quick-reply buttons (comma separated, max 3)</Label>
              <Input value={form.quick_replies} onChange={(e) => setForm({ ...form, quick_replies: e.target.value })} />
            </div>
          </div>
          <div className="rounded-lg p-3 text-sm whitespace-pre-wrap bg-gray-50">
            <p className="text-[11px] uppercase tracking-wide mb-1 text-gray-500">Preview</p>
            {headerImage && <img src={headerImage.url} alt="Message header preview" className="w-full max-h-56 object-contain rounded mb-3" />}
            {preview}
            {form.footer && <p className="text-xs mt-2 text-gray-500">{form.footer}</p>}
            {form.booking_url && <div className="mt-3 border rounded p-2 text-center text-indigo-600 bg-white">{form.booking_button_text}</div>}
            {form.quick_replies.split(',').filter((r) => r.trim()).map((r, i) => <div key={i} className="mt-2 border rounded p-2 text-center text-indigo-600 bg-white">{r.trim()}</div>)}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={saving || uploading} className="bg-indigo-600 hover:bg-indigo-700 text-white" data-testid="wa-template-submit">{saving ? 'Submitting…' : isEdit ? 'Save & resubmit' : 'Submit for approval'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
