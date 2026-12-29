// Settings > MCP Connector (Super Admin): connect AI apps to the ERP.
import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { Check, Copy, KeyRound, Plug, RefreshCw, Unplug, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

const API = `${process.env.REACT_APP_BACKEND_URL}/api/mcp-admin`;
const SELECT = 'h-9 rounded-md border border-input bg-background px-2 text-sm';

const when = (s) => (s
  ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  : 'never');
const roleName = (r) => r.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

function CopyRow({ label, value, testId }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error('Could not copy. Select the text and copy it.');
    }
  };
  return (
    <div className="space-y-1">
      <Label className="text-xs text-gray-500">{label}</Label>
      <div className="flex gap-2">
        <Input readOnly value={value} onFocus={e => e.target.select()} className="font-mono text-xs" aria-label={label} data-testid={testId} />
        <Button type="button" variant="outline" size="icon" onClick={copy} aria-label={`Copy ${label}`}><Copy className="h-4 w-4" /></Button>
      </div>
    </div>
  );
}

function Section({ title, about, children }) {
  return (
    <Card>
      <CardHeader className="p-4 sm:p-6">
        <CardTitle className="text-base sm:text-lg">{title}</CardTitle>
        {about && <CardDescription className="text-xs sm:text-sm">{about}</CardDescription>}
      </CardHeader>
      <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0 space-y-4">{children}</CardContent>
    </Card>
  );
}

export default function McpConnectorTab() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState({ name: '', allow_actions: false, expires_days: 90 });
  const [newToken, setNewToken] = useState(null);
  const [app, setApp] = useState({ name: '', redirect_uri: '' });
  const [newApp, setNewApp] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await axios.get(`${API}/overview`);
      setData(r.data);
      setError('');
    } catch (err) {
      setError(err.response?.data?.detail || 'Could not load the connector');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Runs one change, then reloads so the screen shows what the server saved.
  const run = async (request, done) => {
    setBusy(true);
    try {
      const r = await request();
      if (done) toast.success(done);
      return r.data;
    } catch (err) {
      const d = err.response?.data?.detail;
      toast.error(typeof d === 'string' ? d : 'Could not save. Check what you entered.');
      return null;
    } finally {
      await load();
      setBusy(false);
    }
  };

  if (!data) return <p className="text-sm text-gray-500 p-4">{error || 'Loading…'}</p>;
  const s = data.settings;
  const save = (change) => run(() => axios.patch(`${API}/settings`, change), 'Saved');

  const generate = async (e) => {
    e.preventDefault();
    const r = await run(() => axios.post(`${API}/tokens`, token));
    if (r) { setNewToken(r.generated_value); setToken({ ...token, name: '' }); }
  };
  const addApp = async (e) => {
    e.preventDefault();
    const r = await run(() => axios.post(`${API}/clients`, app));
    if (r) { setNewApp(r); setApp({ name: '', redirect_uri: '' }); }
  };
  const disconnect = (c) => {
    if (window.confirm(`Disconnect ${c.name}? It loses access at once.`)) {
      run(() => axios.delete(`${API}/connections/${c.connection_id}`), 'Disconnected');
    }
  };
  const removeApp = (c) => {
    if (window.confirm(`Remove ${c.name} and disconnect everyone using it?`)) {
      run(() => axios.delete(`${API}/clients/${c.client_id}`), 'Removed');
    }
  };
  const decide = (a, decision) => run(
    () => axios.post(`${API}/actions/${a.action_id}/${decision}`), decision === 'approve' ? 'Approved and done' : 'Rejected');

  return (
    <div className="space-y-4" data-testid="mcp-connector-tab">
      <Section
        title={<span className="flex items-center gap-2"><Plug className="h-5 w-5" /> MCP Connector</span>}
        about="Use the ERP from Claude, ChatGPT, Gemini and other AI apps. What an app reads is sent to that AI company, so connect only accounts you trust."
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">Connector {s.enabled ? 'on' : 'off'}</p>
            <p className="text-xs text-gray-500">Switching it off blocks every connected app at once.</p>
          </div>
          <Switch checked={s.enabled} disabled={busy} onCheckedChange={v => save({ enabled: v })} aria-label="Connector on" data-testid="mcp-enabled" />
        </div>
        <CopyRow label="Connector URL" value={data.url} testId="mcp-url" />
        <ol className="list-decimal pl-5 text-sm text-gray-700 space-y-1">
          <li>Copy the Connector URL.</li>
          <li>In the AI app, add a custom connector and paste the URL.<br />
            <span className="text-xs text-gray-500">Claude: Settings &gt; Connectors &gt; Add custom connector. ChatGPT: turn on Developer mode in the Apps / Connectors settings, then create one with OAuth.</span>
          </li>
          <li>Sign in to the ERP when it opens, and press Allow.</li>
        </ol>
      </Section>

      {data.pending_actions.length > 0 && (
        <Section title={`Waiting for your approval (${data.pending_actions.length})`}>
          {data.pending_actions.map(a => (
            <div key={a.action_id} className="rounded-md border border-amber-300 bg-amber-50 p-3 flex flex-col sm:flex-row sm:items-center gap-3" data-testid="mcp-pending-action">
              <div className="flex-1 min-w-0">
                <p className="text-sm break-words">{a.summary}</p>
                <p className="text-xs text-gray-600">{a.user_name} through {a.connection_name}, {when(a.created_at)}</p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => decide(a, 'approve')}><Check className="h-4 w-4 mr-1" /> Approve</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => decide(a, 'reject')}><X className="h-4 w-4 mr-1" /> Reject</Button>
              </div>
            </div>
          ))}
        </Section>
      )}

      <Section title="Rules">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">Allow changes</p>
            <p className="text-xs text-gray-500">Off: AI apps can only read. Payments, deletes and user accounts can never be changed from an AI app.</p>
          </div>
          <Switch checked={s.allow_actions} disabled={busy} onCheckedChange={v => save({ allow_actions: v })} aria-label="Allow changes" data-testid="mcp-allow-actions" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="mcp-approval">Approval before each change</Label>
          <select id="mcp-approval" className={`${SELECT} w-full`} value={s.approval_mode} disabled={busy || !s.allow_actions}
            onChange={e => save({ approval_mode: e.target.value })} data-testid="mcp-approval-mode">
            <option value="chat">Ask in the AI chat</option>
            <option value="erp">A Super Admin approves here</option>
          </select>
          <p className="text-xs text-gray-500">
            {s.approval_mode === 'erp'
              ? 'Strictest. The AI app cannot make a change until you press Approve on this page.'
              : 'Faster. The AI app shows the change and is told to wait for a yes, but it is the app that reports the yes.'}
          </p>
        </div>
        <fieldset disabled={busy}>
          <legend className="text-sm font-medium mb-2">Who can connect an AI app</legend>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {data.roles.map(r => (
              <label key={r} className="flex items-center gap-2 text-sm">
                <Checkbox checked={s.allowed_roles.includes(r)} disabled={r === 'super_admin' || busy}
                  onCheckedChange={v => save({ allowed_roles: v ? [...s.allowed_roles, r] : s.allowed_roles.filter(x => x !== r) })} />
                {roleName(r)}
              </label>
            ))}
          </div>
          <p className="text-xs text-gray-500 mt-2">Each person sees only what their own ERP role allows.</p>
        </fieldset>
      </Section>

      <Section title={`Connected (${data.connections.length})`}>
        {data.connections.length === 0 && <p className="text-sm text-gray-500">Nothing is connected yet.</p>}
        {data.connections.map(c => (
          <div key={c.connection_id} className="flex items-center justify-between gap-3 border-b last:border-0 pb-3 last:pb-0" data-testid="mcp-connection">
            <div className="min-w-0">
              <p className="text-sm font-medium break-words">{c.name}</p>
              <p className="text-xs text-gray-500">
                {c.user_name}, {c.scopes.includes('erp.write') ? 'read and change' : 'read only'}, {c.kind === 'token' ? `token until ${when(c.expires_at)}` : 'signed in'}. Last used {when(c.last_used_at)}
              </p>
            </div>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => disconnect(c)}><Unplug className="h-4 w-4 mr-1" /> Disconnect</Button>
          </div>
        ))}
      </Section>

      <Section title={<span className="flex items-center gap-2"><KeyRound className="h-5 w-5" /> Generate a token</span>}
        about="Only for apps that ask for a bearer token instead of signing in, such as command-line tools. The token works as you, so keep it private.">
        <form onSubmit={generate} className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="flex-1 space-y-1">
            <Label htmlFor="mcp-token-name">Name</Label>
            <Input id="mcp-token-name" required maxLength={80} placeholder="Office laptop" value={token.name}
              onChange={e => setToken({ ...token, name: e.target.value })} data-testid="mcp-token-name" />
          </div>
          <select className={SELECT} aria-label="Valid for" value={token.expires_days}
            onChange={e => setToken({ ...token, expires_days: Number(e.target.value) })}>
            {[7, 30, 90, 365].map(d => <option key={d} value={d}>{d} days</option>)}
          </select>
          <label className="flex items-center gap-2 text-sm h-9">
            <Checkbox checked={token.allow_actions} onCheckedChange={v => setToken({ ...token, allow_actions: v === true })} /> Allow changes
          </label>
          <Button type="submit" disabled={busy} data-testid="mcp-token-generate">Generate</Button>
        </form>
        {newToken && (
          <div className="rounded-md border border-green-300 bg-green-50 p-3 space-y-2">
            <CopyRow label="Token" value={newToken} testId="mcp-new-token" />
            <p className="text-xs">Copy it now. It is not shown again.</p>
          </div>
        )}
      </Section>

      <Section title="Other AI apps"
        about="Claude and ChatGPT set themselves up from the URL. For an app that asks for a client ID and secret, such as Gemini Enterprise, enter its callback URL here.">
        <form onSubmit={addApp} className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="mcp-app-name">App name</Label>
            <Input id="mcp-app-name" required maxLength={80} value={app.name} onChange={e => setApp({ ...app, name: e.target.value })} />
          </div>
          <div className="flex-1 space-y-1">
            <Label htmlFor="mcp-app-uri">Callback (redirect) URL from the app</Label>
            <Input id="mcp-app-uri" required placeholder="https://" value={app.redirect_uri} onChange={e => setApp({ ...app, redirect_uri: e.target.value })} />
          </div>
          <Button type="submit" disabled={busy}>Create</Button>
        </form>
        {newApp && (
          <div className="rounded-md border border-green-300 bg-green-50 p-3 space-y-2">
            <CopyRow label="Client ID" value={newApp.client_id} />
            <CopyRow label="Client secret" value={newApp.client_secret} />
            <CopyRow label="Authorization URL" value={data.authorize_url} />
            <CopyRow label="Token URL" value={data.token_url} />
            <p className="text-xs">Copy the secret now. It is not shown again.</p>
          </div>
        )}
        {data.clients.map(c => (
          <div key={c.client_id} className="flex items-center justify-between gap-3">
            <p className="text-sm min-w-0 break-all">{c.name} <span className="text-xs text-gray-500">{c.redirect_uris[0]}</span></p>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => removeApp(c)}>Remove</Button>
          </div>
        ))}
      </Section>

      <Section title={(
        <span className="flex items-center justify-between">Recent use
          <Button size="sm" variant="outline" onClick={load} disabled={busy}><RefreshCw className="h-4 w-4 mr-1" /> Refresh</Button>
        </span>
      )} about="Changes made through AI apps, then the last 50 requests.">
        {data.recent_actions.map(a => (
          <p key={a.action_id} className="text-sm break-words">
            <b className={a.status === 'done' ? 'text-green-700' : 'text-red-700'}>{roleName(a.status)}</b> {a.summary}
            <span className="text-xs text-gray-500"> {a.user_name}, {when(a.created_at)}{a.error ? `. ${a.error}` : ''}</span>
          </p>
        ))}
        {data.activity.length === 0 && <p className="text-sm text-gray-500">No requests yet.</p>}
        <div className="max-h-72 overflow-y-auto space-y-1">
          {data.activity.map((a, i) => (
            <p key={`${a.at}-${i}`} className="text-xs text-gray-600 break-words">
              {when(a.at)}, {a.user_name}, {a.connection_name}: <b>{a.tool}</b> {a.summary}{!a.ok && <span className="text-red-700"> (failed)</span>}
            </p>
          ))}
        </div>
      </Section>
    </div>
  );
}
