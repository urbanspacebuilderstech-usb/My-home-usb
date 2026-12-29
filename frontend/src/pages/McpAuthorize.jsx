// The "Allow" page an AI app (Claude, ChatGPT, Gemini…) sends the user to
// while connecting to the ERP. Signing in happens on the normal login page.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { AlertTriangle, Plug } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

export default function McpAuthorize() {
  const [sp] = useSearchParams();
  const requestId = sp.get('request_id') || '';
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [allowActions, setAllowActions] = useState(false);
  const [busy, setBusy] = useState(false);
  // Inside another site's frame, a click on Allow could be a trick.
  const framed = window.top !== window.self;

  const goToLogin = () => {
    const next = `/mcp/authorize?request_id=${encodeURIComponent(requestId)}`;
    window.location.replace(`/login?next=${encodeURIComponent(next)}`);
  };

  useEffect(() => {
    if (framed) return;
    axios.get(`${API}/mcp-auth/requests/${encodeURIComponent(requestId)}`)
      .then(r => setInfo(r.data))
      .catch(err => {
        if (err.response?.status === 401) { goToLogin(); return; }
        setError(err.response?.data?.detail || 'Could not reach the ERP. Reload this page.');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId]);

  const decide = async (approve) => {
    setBusy(true);
    try {
      const r = await axios.post(`${API}/mcp-auth/requests/${encodeURIComponent(requestId)}/decision`,
        { approve, allow_actions: approve && allowActions });
      window.location.assign(r.data.redirect_url);
    } catch (err) {
      if (err.response?.status === 401) { goToLogin(); return; }
      setError(err.response?.data?.detail || 'Something went wrong. Start again from the AI app.');
      setBusy(false);
    }
  };

  const switchUser = async () => {
    try { await axios.post(`${API}/auth/logout`); } catch { /* the login page handles it */ }
    window.__clearAuthCache?.();
    goToLogin();
  };

  let body;
  if (framed) body = <p className="text-sm">Open this page in its own browser tab.</p>;
  else if (error) body = <p className="text-sm text-red-700" role="alert" data-testid="mcp-consent-error">{error}</p>;
  else if (!info) body = <p className="text-sm text-gray-500">Loading…</p>;
  else {
    body = (
      <div className="space-y-4 text-sm">
        <p>
          <b className="break-words">{info.client_name}</b> wants to use the ERP as <b>{info.user.name}</b> ({info.user.email}).
        </p>
        <p className="rounded-md border bg-gray-50 p-3 break-words">
          You will be sent back to <b>{info.redirect_host}</b>. Continue only if you just started this from that app.
        </p>
        {info.allowed ? (
          <>
            <ul className="list-disc pl-5 space-y-1 text-gray-700">
              <li>It can read whatever your ERP role can see.</li>
              <li>The answers it reads are sent to that AI company, under your account there.</li>
              <li>Password, bank account and ID number fields are left out. Anything typed into notes is not.</li>
            </ul>
            {info.can_write && (
              <label className="flex items-start gap-2 rounded-md border p-3 cursor-pointer">
                <Checkbox checked={allowActions} onCheckedChange={v => setAllowActions(v === true)}
                  className="mt-0.5" data-testid="mcp-consent-actions" />
                <span>
                  Also let it make changes, such as moving a lead or assigning an engineer.{' '}
                  {info.approval_mode === 'erp'
                    ? 'Each change waits for a Super Admin to approve it in Settings.'
                    : 'It has to ask you in the chat before each change.'}
                </span>
              </label>
            )}
            <div className="flex gap-2">
              <Button className="flex-1" onClick={() => decide(true)} disabled={busy} data-testid="mcp-consent-allow">Allow</Button>
              <Button className="flex-1" variant="outline" onClick={() => decide(false)} disabled={busy} data-testid="mcp-consent-deny">Deny</Button>
            </div>
          </>
        ) : (
          <>
            <p className="flex gap-2 text-amber-800"><AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" /> Your role is not allowed to connect AI apps. Ask the Super Admin.</p>
            <Button variant="outline" onClick={() => decide(false)} disabled={busy}>Go back</Button>
          </>
        )}
        <button type="button" onClick={switchUser} className="text-xs text-gray-500 underline">Not {info.user.name}? Sign in as someone else</button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg"><Plug className="h-5 w-5" /> Connect to My Home USB</CardTitle>
        </CardHeader>
        <CardContent>{body}</CardContent>
      </Card>
    </div>
  );
}
