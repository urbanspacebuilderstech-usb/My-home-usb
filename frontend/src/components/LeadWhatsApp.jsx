// WhatsApp messaging for a lead (Sales + Pre-Sales), over the WhatsApp Cloud
// API connection set up in Settings → WhatsApp Setup.
//  - useWhatsAppUnread: unread client replies per lead (polls every minute)
//  - WhatsAppLeadButton: green button with the unread badge (list / cards)
//  - LeadWhatsAppPanel: the chat — history, delivery ticks, template sender,
//    and free-text replies inside Meta's 24-hour window
//  - LeadWhatsAppDialog: the panel in a popup, opened from the list
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { AlertCircle, Check, CheckCheck, Clock, ExternalLink, Loader2, RefreshCw, Send, FileText } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Label } from './ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { WhatsAppIcon } from './LeadContactActions';

const API = `${process.env.REACT_APP_BACKEND_URL}/api/whatsapp`;
const UNREAD_POLL_MS = 60000;
const CHAT_POLL_MS = 15000;

const SOURCE_LABELS = {
  name: 'Client name', phone: 'Phone', city: 'City / location', sales_person: 'Sales person',
  company_name: 'Company name', package_name: 'Package', custom: 'Custom text',
};

const newMsgId = () => (window.crypto?.randomUUID
  ? window.crypto.randomUUID()
  : `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`);

const errText = (e, fallback) => {
  const d = e?.response?.data?.detail;
  return typeof d === 'string' ? d : fallback;
};

// ---------------------------------------------------------------- unread hook

export function useWhatsAppUnread(enabled = true) {
  const [counts, setCounts] = useState({});
  const [total, setTotal] = useState(0);
  const lastTotal = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const { data } = await axios.get(`${API}/unread-counts`);
      setCounts(data.counts || {});
      setTotal(data.total || 0);
      if (lastTotal.current !== null && (data.total || 0) > lastTotal.current) {
        const n = data.total - lastTotal.current;
        toast.info(`${n} new WhatsApp ${n === 1 ? 'reply' : 'replies'} from clients`);
      }
      lastTotal.current = data.total || 0;
    } catch {
      /* not configured / no access — just show no badges */
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    refresh();
    const t = setInterval(() => { if (!document.hidden) refresh(); }, UNREAD_POLL_MS);
    return () => clearInterval(t);
  }, [enabled, refresh]);

  // Clear one lead's badge as soon as its chat is opened (the server marks
  // the messages read; this avoids waiting for the next poll).
  const countsRef = useRef({});
  countsRef.current = counts;
  const markRead = useCallback((leadId) => {
    const gone = countsRef.current[leadId];
    if (!gone) return;
    const { [leadId]: _drop, ...rest } = countsRef.current;
    countsRef.current = rest;
    setCounts(rest);
    setTotal((t) => Math.max(0, t - gone));
    if (lastTotal.current !== null) lastTotal.current = Math.max(0, lastTotal.current - gone);
  }, []);

  return { counts, total, refresh, markRead };
}

// ---------------------------------------------------------------- button

export function WhatsAppLeadButton({ unread = 0, onClick, className = '', small = false, testId }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className={`relative ${small ? 'h-6 w-6' : 'h-7 w-7'} p-0 text-[#1fa855] hover:text-[#178a45] hover:bg-green-50 ${className}`}
      onClick={(e) => { e.stopPropagation(); onClick?.(); }}
      title={unread ? `WhatsApp — ${unread} unread` : 'WhatsApp'}
      aria-label={unread ? `WhatsApp, ${unread} unread messages` : 'WhatsApp'}
      data-testid={testId}
    >
      <WhatsAppIcon className={small ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      {unread > 0 && (
        <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] leading-4 font-semibold text-center">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Button>
  );
}

// ---------------------------------------------------------------- chat bits

const dayKey = (iso) => new Date(iso).toDateString();
const dayLabel = (iso) => {
  const d = new Date(iso);
  const today = new Date();
  const yest = new Date(); yest.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};
const timeLabel = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

const STATUS = {
  accepted: { icon: Clock, cls: 'text-gray-400', label: 'Sending' },
  sent: { icon: Check, cls: 'text-gray-500', label: 'Sent' },
  delivered: { icon: CheckCheck, cls: 'text-gray-500', label: 'Delivered' },
  read: { icon: CheckCheck, cls: 'text-sky-500', label: 'Read' },
  failed: { icon: AlertCircle, cls: 'text-red-500', label: 'Failed' },
};

function StatusTick({ m }) {
  const s = STATUS[m.status] || STATUS.accepted;
  const Icon = s.icon;
  const when = m.status !== 'accepted' && m[`${m.status}_at`];
  const title = `${s.label}${when ? ` · ${new Date(when).toLocaleString('en-IN')}` : ''}${m.error ? ` — ${m.error}` : ''}`;
  return (
    <span className="inline-flex items-center gap-0.5" title={title}>
      <Icon className={`h-3.5 w-3.5 ${s.cls}`} aria-hidden="true" />
      <span className={`text-[10px] ${m.status === 'failed' ? 'text-red-500 font-medium' : 'text-gray-500'}`}>{s.label}</span>
    </span>
  );
}

function Bubble({ m, leadName }) {
  const out = m.direction === 'out';
  const sender = out ? (m.sent_by_name || 'Team') : (m.profile_name || leadName || 'Client');
  return (
    <div className={`flex ${out ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] sm:max-w-[75%] rounded-lg px-2.5 py-1.5 shadow-sm ${out ? 'bg-[#d9fdd3] rounded-tr-none' : 'bg-white rounded-tl-none'}`}
      >
        <div className={`text-[10px] font-semibold mb-0.5 ${out ? 'text-emerald-700' : 'text-sky-700'}`}>
          {sender}
          {m.template_name && <span className="ml-1 font-normal text-gray-500">· template {m.template_name}</span>}
        </div>
        <p className="text-[13px] text-gray-900 whitespace-pre-wrap break-words">{m.text || <i className="text-gray-500">[{m.type || 'message'}]</i>}</p>
        {out && m.status === 'failed' && m.error && (
          <p className="text-[11px] text-red-600 mt-0.5">{m.error}</p>
        )}
        <div className="flex items-center justify-end gap-1.5 mt-0.5">
          <span className="text-[10px] text-gray-500 tabular-nums">{timeLabel(m.timestamp)}</span>
          {out && <StatusTick m={m} />}
        </div>
      </div>
    </div>
  );
}

function renderBody(body, values) {
  return (body || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (all, n) => {
    const v = values[Number(n) - 1];
    return v ? v : all;
  });
}

// ---------------------------------------------------------------- panel

export function LeadWhatsAppPanel({ lead, onRead, heightClass = 'h-[340px] sm:h-[400px]' }) {
  const leadId = lead?.lead_id;
  const [conv, setConv] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [templates, setTemplates] = useState(null);
  const [mode, setMode] = useState('template');
  const [tplId, setTplId] = useState('');
  const [values, setValues] = useState([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const msgId = useRef(newMsgId());
  const scroller = useRef(null);
  const lastCount = useRef(0);

  const load = useCallback(async (quiet = false) => {
    if (!leadId) return;
    if (!quiet) setLoading(true);
    try {
      const { data } = await axios.get(`${API}/leads/${leadId}/messages`);
      setConv(data);
      setLoadError('');
      onRead?.(leadId);
    } catch (e) {
      if (!quiet) setLoadError(errText(e, 'Could not load WhatsApp messages'));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [leadId, onRead]);

  useEffect(() => {
    setConv(null); setTemplates(null); setTplId(''); setValues([]); setText('');
    lastCount.current = 0;
    msgId.current = newMsgId();
    load();
    const t = setInterval(() => { if (!document.hidden) load(true); }, CHAT_POLL_MS);
    return () => clearInterval(t);
  }, [leadId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!leadId) return;
    axios.get(`${API}/leads/${leadId}/templates`)
      .then(({ data }) => setTemplates(data))
      .catch(() => setTemplates([]));
  }, [leadId]);

  // Default to free text when the reply window is open.
  const windowOpen = !!conv?.window?.open;
  useEffect(() => { setMode(windowOpen ? 'text' : 'template'); }, [windowOpen, leadId]);

  const messages = useMemo(() => conv?.messages || [], [conv]);
  useEffect(() => {
    if (messages.length !== lastCount.current && scroller.current) {
      scroller.current.scrollTop = scroller.current.scrollHeight;
    }
    lastCount.current = messages.length;
  }, [messages]);

  const tpl = useMemo(() => (templates || []).find((t) => t.template_id === tplId), [templates, tplId]);
  const pickTemplate = (id) => {
    setTplId(id);
    const t = (templates || []).find((x) => x.template_id === id);
    setValues((t?.variables || []).map((v) => v.value || ''));
  };

  const afterSend = (m) => {
    msgId.current = newMsgId();
    setConv((c) => (c ? { ...c, messages: c.messages.some((x) => x.message_id === m.message_id) ? c.messages : [...c.messages, m] } : c));
  };

  const sendTemplate = async () => {
    if (!tpl) return;
    if (values.some((v) => !String(v || '').trim())) { toast.error('Fill every field in the template'); return; }
    setSending(true);
    try {
      const { data } = await axios.post(`${API}/leads/${leadId}/send-template`, {
        template_id: tpl.template_id, values, client_msg_id: msgId.current,
      });
      afterSend(data);
      setTplId(''); setValues([]);
      toast.success('WhatsApp template sent');
    } catch (e) {
      toast.error(errText(e, 'Could not send the template'));
    } finally {
      setSending(false);
    }
  };

  const sendText = async () => {
    const body = text.trim();
    if (!body) return;
    setSending(true);
    try {
      const { data } = await axios.post(`${API}/leads/${leadId}/send-text`, { text: body, client_msg_id: msgId.current });
      afterSend(data);
      setText('');
    } catch (e) {
      toast.error(errText(e, 'Could not send the message'));
      if (e?.response?.status === 400) load(true);
    } finally {
      setSending(false);
    }
  };

  if (loading && !conv) {
    return <div className="flex items-center justify-center py-12 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin mr-2" />Loading WhatsApp…</div>;
  }
  if (loadError) {
    return (
      <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 flex items-center justify-between gap-2">
        <span>{loadError}</span>
        <Button size="sm" variant="outline" onClick={() => load()}>Retry</Button>
      </div>
    );
  }

  const blocked = !conv?.configured || conv?.opted_out || !conv?.phone;
  const sendable = (templates || []).filter((t) => t.sendable);
  const notSendable = (templates || []).filter((t) => !t.sendable);
  let lastDay = '';

  return (
    <div className="flex flex-col gap-2" data-testid="lead-whatsapp-panel">
      {/* header strip */}
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0">
          <WhatsAppIcon className="h-4 w-4 text-[#1fa855] shrink-0" />
          <span className="font-medium text-gray-800 truncate">{lead?.name}</span>
          {conv?.phone && <span className="text-gray-500 tabular-nums">+{conv.phone}</span>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {windowOpen ? (
            <span className="text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5" title="Meta allows free-text replies for 24 hours after the client's last message">
              Reply window open till {new Date(conv.window.expires_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
            </span>
          ) : (
            <span className="text-gray-600 bg-gray-50 border rounded px-1.5 py-0.5" title="No client message in the last 24 hours, so only approved templates can be sent">
              Templates only
            </span>
          )}
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => load()} title="Refresh">
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* conversation */}
      <div
        ref={scroller}
        className={`${heightClass} overflow-y-auto rounded-md border bg-[#efeae2] p-2 sm:p-3 space-y-1.5`}
        data-testid="lead-whatsapp-messages"
      >
        {messages.length === 0 ? (
          <div className="h-full flex items-center justify-center text-center text-xs text-gray-600 px-6">
            No WhatsApp messages with this client yet. Start the conversation with an approved template below.
          </div>
        ) : messages.map((m, i) => {
          const dk = dayKey(m.timestamp);
          const showDay = dk !== lastDay;
          lastDay = dk;
          return (
            <React.Fragment key={m.message_id || m.client_msg_id || i}>
              {showDay && (
                <div className="flex justify-center py-1">
                  <span className="text-[10px] bg-white/90 text-gray-600 rounded-md px-2 py-0.5 shadow-sm">{dayLabel(m.timestamp)}</span>
                </div>
              )}
              <Bubble m={m} leadName={lead?.name} />
            </React.Fragment>
          );
        })}
      </div>

      {/* composer */}
      {blocked ? (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
          {!conv?.configured && 'WhatsApp is not connected yet. A Super Admin can connect it in Settings → WhatsApp Setup.'}
          {conv?.configured && !conv?.phone && 'This lead has no valid mobile number.'}
          {conv?.configured && conv?.phone && conv?.opted_out && 'This client replied STOP and has opted out of WhatsApp messages. You can still read the history.'}
        </div>
      ) : (
        <div className="rounded-md border bg-white p-2 space-y-2">
          <div className="flex gap-1 text-xs">
            <button
              type="button"
              className={`px-2.5 py-1 rounded-md border ${mode === 'text' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-700'} disabled:opacity-50`}
              onClick={() => setMode('text')}
              disabled={!windowOpen}
              title={windowOpen ? '' : 'Opens for 24 hours after the client messages you'}
            >
              Reply
            </button>
            <button
              type="button"
              className={`px-2.5 py-1 rounded-md border inline-flex items-center gap-1 ${mode === 'template' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-700'}`}
              onClick={() => setMode('template')}
            >
              <FileText className="h-3 w-3" /> Template
            </button>
          </div>

          {mode === 'text' && windowOpen ? (
            <div className="flex items-end gap-2">
              <Textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!sending) sendText(); } }}
                placeholder="Type a reply… (Enter to send, Shift+Enter for a new line)"
                className="min-h-[40px] max-h-32 text-sm"
                maxLength={4096}
                data-testid="lead-whatsapp-text"
              />
              <Button onClick={sendText} disabled={sending || !text.trim()} className="bg-emerald-600 hover:bg-emerald-700 h-10 px-3" aria-label="Send">
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              {templates === null ? (
                <p className="text-xs text-gray-500">Loading templates…</p>
              ) : sendable.length === 0 ? (
                <p className="text-xs text-gray-600">
                  No approved templates ready to send. A Super Admin can create or sync them in Settings → WhatsApp Setup.
                  {notSendable.length > 0 && ` (${notSendable.length} need attention there.)`}
                </p>
              ) : (
                <>
                  <Select value={tplId} onValueChange={pickTemplate}>
                    <SelectTrigger className="h-9 text-sm" data-testid="lead-whatsapp-template-select">
                      <SelectValue placeholder="Choose an approved template" />
                    </SelectTrigger>
                    <SelectContent>
                      {sendable.map((t) => (
                        <SelectItem key={t.template_id} value={t.template_id}>
                          {t.name} <span className="text-gray-400">· {t.language}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {tpl && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        {tpl.variables.length === 0 && <p className="text-xs text-gray-500">This template has no fields to fill.</p>}
                        {tpl.variables.map((v, i) => (
                          <div key={i}>
                            <Label className="text-[11px] text-gray-600">{`{{${i + 1}}}`} {SOURCE_LABELS[v.source] || v.source}</Label>
                            <Input
                              value={values[i] || ''}
                              onChange={(e) => setValues((vs) => vs.map((x, j) => (j === i ? e.target.value : x)))}
                              className="h-8 text-sm"
                              maxLength={1000}
                            />
                          </div>
                        ))}
                      </div>
                      <div className="rounded-md bg-[#efeae2] p-2">
                        <p className="text-[10px] uppercase tracking-wide text-gray-500 mb-1">Preview</p>
                        <div className="bg-[#d9fdd3] rounded-lg rounded-tr-none p-2 shadow-sm">
                          {tpl.image_url && <img src={tpl.image_url} alt="" className="rounded mb-1.5 max-h-32 w-full object-cover" />}
                          <p className="text-[13px] whitespace-pre-wrap break-words">{renderBody(tpl.body, values)}</p>
                          {tpl.footer && <p className="text-[11px] text-gray-500 mt-1">{tpl.footer}</p>}
                          {(tpl.buttons || []).length > 0 && (
                            <div className="mt-1.5 border-t border-emerald-200 pt-1 space-y-0.5">
                              {tpl.buttons.map((b, i) => (
                                <div key={i} className="text-center text-[12px] text-sky-700 inline-flex w-full justify-center items-center gap-1">
                                  {b.type === 'URL' && <ExternalLink className="h-3 w-3" />}{b.text}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="flex justify-end">
                    <Button
                      onClick={sendTemplate}
                      disabled={!tpl || sending}
                      size="sm"
                      className="bg-emerald-600 hover:bg-emerald-700"
                      data-testid="lead-whatsapp-send-template"
                    >
                      {sending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
                      Send template
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- dialog

export function LeadWhatsAppDialog({ lead, open, onOpenChange, onRead }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl w-[calc(100vw-1rem)] max-h-[95vh] overflow-y-auto p-3 sm:p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <WhatsAppIcon className="h-5 w-5 text-[#1fa855]" /> WhatsApp
          </DialogTitle>
          <DialogDescription className="text-xs">
            Messages go out from the company WhatsApp number. Clients' replies show up here automatically.
          </DialogDescription>
        </DialogHeader>
        {open && lead && <LeadWhatsAppPanel lead={lead} onRead={onRead} heightClass="h-[45vh] sm:h-[380px]" />}
      </DialogContent>
    </Dialog>
  );
}
