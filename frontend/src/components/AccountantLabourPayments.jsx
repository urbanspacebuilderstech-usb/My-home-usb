import { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ProjectFilterCombobox from '@/components/ProjectFilterCombobox';
import { Banknote, CheckCircle, Send, Wallet, ArrowDownToLine } from 'lucide-react';
import { toast } from 'sonner';
import LabourRABReleaseDialog from './LabourRABReleaseDialog';
import { formatAccountsReceived } from './AccountsReceivedDate';

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;
const fmt = (n) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n || 0);
const fmtDate = (s) => { try { return new Date(s).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return s || '—'; } };

const nameKey = (name) => (name || '').trim().toLowerCase();
const billsFirst = (a, b) => (b.badge > 0) - (a.badge > 0) || a.name.localeCompare(b.name);

// `pendingOnly` hides the Released / All tabs (Accounts > Approvals > Labour Work Order).
// Nov 30 2026 — Partial Payment (right after Pending Release): bills the
// Accountant has part-paid, waiting for the balance. Both tabs come from the
// same `status=pending` list (every bill awaiting the Accountant), split by
// `is_partially_paid`, so both counts show together.
const isOpenTab = (t) => t === 'pending' || t === 'partial';

export default function AccountantLabourPayments({ pendingOnly = false }) {
  const [tab, setTab] = useState('pending');
  const [vendorFilter, setVendorFilter] = useState('all');
  const [projectFilter, setProjectFilter] = useState('all');
  const [items, setItems] = useState([]);
  const [contractors, setContractors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(null);
  const apiStatus = isOpenTab(tab) ? 'pending' : tab;

  const fetchItems = async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${API}/accountant/labour-payments?status=${apiStatus}`);
      const raw = res.data?.requests || [];
      // Group multi-stage RAB siblings (same `rab_group_id`) into a single
      // row so the Accountant releases ONE bill (matches SE / PM / QC views).
      // The Release dialog uses the primary's request_id, and the linked
      // siblings show up below as a breakdown.
      const groups = new Map();
      const order = [];
      for (const r of raw) {
        const gid = r.rab_group_id || r.request_id;
        // Oct 26 2026 — the API now bundles a multi-stage bill into ONE row
        // with a per-stage breakdown (amount + Released/Pending status). The
        // rebuild below reset it to single-stage, so RAB-23 showed ₹1,13,280
        // with no breakdown and no "₹55,000 to release". Keep the server's.
        if (r.is_multi_stage && (r.stage_breakdown || []).length > 1 && !groups.has(gid)) {
          order.push(gid);
          groups.set(gid, { ...r, serverBundled: true });
          continue;
        }
        if (groups.get(gid)?.serverBundled) continue;  // already holds every stage
        if (!groups.has(gid)) {
          order.push(gid);
          groups.set(gid, {
            ...r,
            is_multi_stage: false,
            stage_breakdown: [{
              stage_id: r.stage_id,
              stage_name: r.stage_name,
              request_id: r.request_id,
              amount: r.amount,
              work_order_id: r.work_order_id,
            }],
          });
        } else {
          const g = groups.get(gid);
          g.amount = (g.amount || 0) + (r.amount || 0);
          g.stage_breakdown.push({
            stage_id: r.stage_id,
            stage_name: r.stage_name,
            request_id: r.request_id,
            amount: r.amount,
            work_order_id: r.work_order_id,
          });
          g.is_multi_stage = g.stage_breakdown.length > 1;
          g.stage_name = g.stage_breakdown.map(s => s.stage_name).join(' + ');
        }
      }
      setItems(order.map(k => groups.get(k)));
    } catch { setItems([]); }
    finally { setLoading(false); }
  };

  useEffect(() => { fetchItems(); /* eslint-disable-next-line */ }, [apiStatus]);

  // Nov 24 2026 — the vendor dropdown lists every labour contractor (Planning →
  // Labour Contractors), not just those with a bill in this queue.
  useEffect(() => {
    axios.get(`${API}/labour-contractors`)
      .then(r => setContractors(r.data || []))
      .catch(() => setContractors([]));
  }, []);

  // Which vendor a row belongs to. Work orders can hold an id from the older
  // db.contractors, so a row whose id isn't in the master goes by name; a
  // contractor not in the master at all (e.g. deleted) is keyed by name.
  const vendorOf = useMemo(() => {
    const ids = new Set(contractors.map(c => c.contractor_id));
    const byName = new Map();
    for (const c of contractors) {
      const key = nameKey(c.name);
      if (key && !byName.has(key)) byName.set(key, c.contractor_id);
    }
    return (it) => (ids.has(it.contractor_id)
      ? it.contractor_id
      : byName.get(nameKey(it.contractor_name)) || nameKey(it.contractor_name));
  }, [contractors]);

  // The rows of the open tab: Pending Release = nothing paid yet,
  // Partial Payment = part-paid. Released / All show the list as fetched.
  const tabItems = useMemo(() => {
    if (tab === 'pending') return items.filter(it => !it.is_partially_paid);
    if (tab === 'partial') return items.filter(it => it.is_partially_paid);
    return items;
  }, [items, tab]);
  // Counts on the two open tabs, under the same vendor / project filters.
  const openCounts = useMemo(() => {
    if (!isOpenTab(tab)) return null;
    const shown = items.filter(it => (vendorFilter === 'all' || vendorOf(it) === vendorFilter)
      && (projectFilter === 'all' || it.project_id === projectFilter));
    const partial = shown.filter(it => it.is_partially_paid).length;
    return { pending: shown.length - partial, partial };
  }, [items, tab, vendorFilter, projectFilter, vendorOf]);

  const vendorItems = useMemo(
    () => (vendorFilter === 'all' ? tabItems : tabItems.filter(it => vendorOf(it) === vendorFilter)),
    [tabItems, vendorFilter, vendorOf],
  );
  const projectItems = useMemo(
    () => (projectFilter === 'all' ? tabItems : tabItems.filter(it => it.project_id === projectFilter)),
    [tabItems, projectFilter],
  );
  const visibleItems = useMemo(
    () => (projectFilter === 'all' ? vendorItems : vendorItems.filter(it => it.project_id === projectFilter)),
    [vendorItems, projectFilter],
  );

  // Both lists stay complete whatever the other dropdown says. `badge` is the
  // number of bills an entry has under the other one; those entries come first.
  const vendorOptions = useMemo(() => {
    const sameName = new Map();
    for (const c of contractors) sameName.set(nameKey(c.name), (sameName.get(nameKey(c.name)) || 0) + 1);
    const opts = new Map();
    for (const c of contractors) {
      if (!c.contractor_id) continue;
      const name = (c.name || '').trim() || '—';
      // Two contractors with one name: tell them apart by phone / work type.
      const extra = sameName.get(nameKey(c.name)) > 1 && (c.phone || (c.work_types || [])[0]);
      const label = extra ? `${name} · ${extra}` : name;
      opts.set(c.contractor_id, { id: c.contractor_id, name: label, searchText: label, badge: 0 });
    }
    for (const it of tabItems) {
      const id = vendorOf(it);
      if (id && !opts.has(id)) {
        const name = it.contractor_name.trim();
        opts.set(id, { id, name, searchText: name, badge: 0 });
      }
    }
    for (const it of projectItems) {
      const o = opts.get(vendorOf(it));
      if (o) o.badge += 1;
    }
    return Array.from(opts.values()).sort(billsFirst);
  }, [contractors, tabItems, projectItems, vendorOf]);
  const projectOptions = useMemo(() => {
    const opts = new Map();
    for (const it of tabItems) {
      if (it.project_id && !opts.has(it.project_id)) {
        opts.set(it.project_id, { id: it.project_id, name: it.project_name || '—', badge: 0 });
      }
    }
    for (const it of vendorItems) {
      const o = opts.get(it.project_id);
      if (o) o.badge += 1;
    }
    return Array.from(opts.values()).sort(billsFirst);
  }, [tabItems, vendorItems]);

  // Reset a filter whose entry is gone from its list, after a release, a tab
  // change or the contractor list arriving.
  const vendorPick = vendorOptions.find(v => v.id === vendorFilter);
  const projectPick = projectOptions.find(p => p.id === projectFilter);
  useEffect(() => {
    if (vendorFilter !== 'all' && !vendorPick) setVendorFilter('all');
    if (projectFilter !== 'all' && !projectPick) setProjectFilter('all');
  }, [vendorFilter, vendorPick, projectFilter, projectPick]);

  // Shared by the desktop table and the phone cards.
  const statusBadge = (r) => (r.status === 'approved' ? (
    <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200">Released</Badge>
  ) : r.is_partially_paid ? (
    <Badge variant="outline" className="text-[10px] bg-yellow-50 text-yellow-800 border-yellow-300 whitespace-nowrap">Part-paid</Badge>
  ) : (
    <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-700 border-amber-200">Pending</Badge>
  ));
  // Part-paid bill: what has gone out (in how many parts) and the balance.
  const partPaidNote = (r) => r.is_partially_paid && (
    <div className="text-[10px] font-normal mt-0.5 leading-tight" data-testid={`alp-part-paid-${r.request_id}`}>
      <p className="text-emerald-700">Paid {fmt(r.partial_paid)}{(r.partial_payments || []).length > 1 ? ` · ${r.partial_payments.length} parts` : ''}</p>
      <p className="text-amber-700 font-semibold">Balance {fmt(r.outstanding)}</p>
    </div>
  );
  const rabBadges = (r) => (
    <>
      <Badge variant="outline" className="text-[10px] bg-violet-50 text-violet-700 border-violet-200 font-mono whitespace-nowrap">{r.rab_number}</Badge>
      {r.is_multi_stage && (
        <Badge variant="outline" className="text-[9px] bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200 font-semibold uppercase whitespace-nowrap">
          {r.stage_breakdown.length}-stage bill
        </Badge>
      )}
    </>
  );
  // Nov 11 2026 — one grid per bill (no. | stage | status | amount) so the
  // badges and amounts line up. Stage names wrap: a `truncate` (nowrap) name
  // set the table's minimum width, pushed the Release button off the right
  // edge and squeezed the Contractor / Project columns.
  const stageDetail = (r) => (r.is_multi_stage ? (
    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-start gap-x-2 gap-y-1 text-[11px]">
      {r.stage_breakdown.map((sb, i) => {
        const isReleased = sb.status === 'approved';
        return (
          <div key={sb.request_id} className="contents">
            <span className="text-[9px] leading-4 font-bold text-fuchsia-600 bg-fuchsia-50 rounded px-1 text-center">{i + 1}</span>
            <span className="min-w-0 break-words leading-4" title={sb.stage_name}>{sb.stage_name}</span>
            <Badge variant="outline" className={`text-[9px] leading-3 justify-self-start whitespace-nowrap ${isReleased ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
              {isReleased ? 'Released' : 'Pending'}
            </Badge>
            <span className={`text-right leading-4 font-semibold whitespace-nowrap ${isReleased ? 'text-gray-400 line-through' : 'text-emerald-700'}`}>{fmt(sb.amount)}</span>
          </div>
        );
      })}
    </div>
  ) : (
    <span className="break-words">{r.stage_name}</span>
  ));
  // Dec 9 2026 — a single-stage bill reopened after a cheque bounce owes only
  // the failed leg (`outstanding`), not the whole bill in `amount`: RAB-19
  // (Rafikul, Mr Manimaran) read ₹25,000 here while Release asked ₹2,000.
  const toReleaseNote = (r) => !r.is_partially_paid && (r.is_multi_stage
    ? r.bill_total !== r.pending_amount && r.pending_amount > 0
    : r.status === 'planning_approved' && r.outstanding > 0 && r.outstanding < (r.amount || 0) - 0.5) && (
    <p className="text-[9px] text-amber-600 font-normal italic mt-0.5" data-testid={`alp-to-release-${r.request_id}`}>
      ₹{((r.is_multi_stage ? r.pending_amount : r.outstanding) || 0).toLocaleString('en-IN')} to release
      {!r.is_multi_stage && <span className="not-italic"> · rest already paid</span>}
    </p>
  );
  const actionButton = (r, testId) => (
    <Button size="sm" className={`h-7 text-xs gap-1 ${r.is_partially_paid ? 'bg-yellow-600 hover:bg-yellow-700' : 'bg-green-600 hover:bg-green-700'}`} onClick={() => setOpen(r)} data-testid={testId}>
      {r.status === 'planning_approved'
        ? <><Send className="h-3 w-3" /> {r.is_partially_paid ? 'Pay Balance' : 'Release'}</>
        : <>View</>}
    </Button>
  );
  const singleReleaseNote = (r) => r.is_multi_stage && r.status === 'planning_approved' && (
    <p className="text-[9px] text-fuchsia-600 mt-0.5 italic">single release · {r.stage_breakdown.length} stages</p>
  );

  return (
    <div className="space-y-3" data-testid="accountant-labour-payments">
      <div className="flex items-end justify-between gap-2 flex-wrap border-b bg-white rounded-t-lg px-2 pt-1">
        <div className="flex gap-1">
          <button onClick={() => setTab('pending')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 transition-colors ${tab === 'pending' ? 'border-amber-600 text-amber-700 bg-amber-50/50' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
            data-testid="alp-tab-pending">
            Pending Release {openCounts?.pending > 0 && <Badge variant="outline" className="ml-1.5 bg-amber-100 text-amber-700 border-amber-300 text-[10px]">{openCounts.pending}</Badge>}
          </button>
          <button onClick={() => setTab('partial')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 transition-colors ${tab === 'partial' ? 'border-amber-600 text-amber-700 bg-amber-50/50' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
            data-testid="alp-tab-partial">
            Partial Payment {openCounts?.partial > 0 && <Badge variant="outline" className="ml-1.5 bg-yellow-100 text-yellow-800 border-yellow-300 text-[10px]">{openCounts.partial}</Badge>}
          </button>
          {!pendingOnly && <>
          <button onClick={() => setTab('released')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 transition-colors ${tab === 'released' ? 'border-amber-600 text-amber-700 bg-amber-50/50' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
            data-testid="alp-tab-released">
            Released {tab === 'released' && visibleItems.length > 0 && <Badge variant="outline" className="ml-1.5 bg-emerald-100 text-emerald-700 border-emerald-300 text-[10px]">{visibleItems.length}</Badge>}
          </button>
          <button onClick={() => setTab('all')}
            className={`px-3 py-2 text-xs sm:text-sm font-medium border-b-2 transition-colors ${tab === 'all' ? 'border-amber-600 text-amber-700 bg-amber-50/50' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
            data-testid="alp-tab-all">
            All {tab === 'all' && visibleItems.length > 0 && <Badge variant="outline" className="ml-1.5 bg-violet-100 text-violet-700 border-violet-300 text-[10px]">{visibleItems.length}</Badge>}
          </button>
          </>}
        </div>
        <div className="pb-1.5 min-w-[180px] flex flex-wrap items-center gap-2">
          <ProjectFilterCombobox
            value={vendorFilter}
            onChange={setVendorFilter}
            options={vendorOptions}
            allLabel={`All Vendors (${vendorOptions.length})`}
            placeholder="All Vendors"
            noun="vendor"
            testId="alp-vendor-filter"
          />
          <ProjectFilterCombobox
            value={projectFilter}
            onChange={setProjectFilter}
            options={projectOptions}
            allLabel={`All Projects (${projectOptions.length})`}
            testId="alp-project-filter"
          />
        </div>
      </div>

      <Card>
        <CardHeader className="p-3 pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Banknote className="h-4 w-4 text-green-600" /> {tab === 'partial' ? 'Partially Paid Labour Bills' : 'Labour Payment Releases'} · {visibleItems.length}
          </CardTitle>
          <CardDescription className="text-[11px]">
            {tab === 'partial'
              ? 'Part of the bill is paid. Pay the balance in one go or in more parts; it moves to Released once fully paid.'
              : 'Forwarded by Planning. Choose payment method, vendor & process release — pay less than the bill to release it in parts.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? <p className="text-center text-xs text-gray-400 py-8">Loading...</p>
          : visibleItems.length === 0 ? <p className="text-center text-xs text-gray-400 py-10">No {tab === 'pending' ? 'pending' : tab === 'partial' ? 'partially paid' : tab === 'released' ? 'released' : ''} payments{vendorPick ? ` for ${vendorPick.name}` : ''}{projectPick ? ` in ${projectPick.name}` : ''}</p>
          : (
            <>
            {/* Nov 3 2026 — phones and tablets get one card per bill; the
                8-column table only fits from lg up. */}
            <div className="lg:hidden divide-y border-t" data-testid="alp-cards">
              {visibleItems.map(r => (
                <div key={r.request_id} className="p-3 space-y-1.5 text-xs" data-testid={`alp-card-${r.request_id}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-gray-900 break-words">{r.contractor_name}</p>
                      <p className="text-[10px] text-gray-500">{r.contractor_type}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-bold text-sm text-amber-700">{fmt(r.amount)}</p>
                      {toReleaseNote(r)}
                      {partPaidNote(r)}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 flex-wrap">
                    <span className="text-gray-700 mr-0.5">{r.project_name}</span>
                    {r.rab_number && rabBadges(r)}
                    {statusBadge(r)}
                  </div>
                  <div className="text-gray-700 break-words">{stageDetail(r)}</div>
                  <div className="flex items-end justify-between gap-3 pt-0.5">
                    <div className="text-[11px] text-gray-500 space-y-0.5 min-w-0">
                      <p data-testid={`alp-card-received-${r.request_id}`}>
                        A/C Received: <span className={formatAccountsReceived(r.accounts_received_at) ? 'text-gray-700' : 'text-gray-400'}>{formatAccountsReceived(r.accounts_received_at) || '—'}</span>
                      </p>
                      <p>Suspense: <span className="font-semibold text-amber-600">{fmt(r.suspense_balance)}</span></p>
                    </div>
                    <div className="text-right shrink-0">
                      {actionButton(r, `alp-card-open-${r.request_id}`)}
                      {singleReleaseNote(r)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {/* Fixed layout: the narrow columns keep their width and Stage
                takes the rest, so long stage names wrap instead of widening
                the table past the card. */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full min-w-[960px] table-fixed text-xs">
                <colgroup>
                  <col className="w-[13%]" />
                  <col className="w-[13%]" />
                  <col />
                  <col className="w-[84px]" />
                  <col className="w-[108px]" />
                  <col className="w-[112px]" />
                  <col className="w-[92px]" />
                  <col className="w-[136px]" />
                </colgroup>
                <thead className="bg-gray-100 border-y">
                  <tr>
                    <th className="text-left px-3 py-2 font-semibold text-gray-600">Contractor</th>
                    <th className="text-left px-3 py-2 font-semibold text-gray-600">Project</th>
                    <th className="text-left px-3 py-2 font-semibold text-gray-600">Stage</th>
                    <th className="text-left px-3 py-2 font-semibold text-gray-600">Status</th>
                    <th className="text-left px-3 py-2 font-semibold text-gray-600 whitespace-nowrap">A/C Received</th>
                    <th className="text-right px-3 py-2 font-semibold text-gray-600">Amount</th>
                    <th className="text-right px-3 py-2 font-semibold text-amber-700">Suspense</th>
                    <th className="text-right px-3 py-2 font-semibold text-gray-600">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {visibleItems.map(r => (
                    <tr key={r.request_id} className="align-top hover:bg-green-50/40" data-testid={`alp-row-${r.request_id}`}>
                      <td className="px-3 py-2.5 break-words">
                        <p className="font-medium text-gray-900">{r.contractor_name}</p>
                        <p className="text-[10px] text-gray-500">{r.contractor_type}</p>
                      </td>
                      <td className="px-3 py-2.5 break-words">
                        <p>{r.project_name}</p>
                        {r.rab_number && (
                          <div className="flex items-center flex-wrap gap-1 mt-1">
                            {rabBadges(r)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-gray-700">
                        {stageDetail(r)}
                      </td>
                      <td className="px-3 py-2.5">
                        {statusBadge(r)}
                      </td>
                      <td
                        className={`px-3 py-2.5 whitespace-nowrap ${formatAccountsReceived(r.accounts_received_at) ? 'text-gray-700' : 'text-gray-400'}`}
                        title={r.accounts_received_at ? new Date(r.accounts_received_at).toLocaleString('en-IN') : 'Not recorded'}
                        data-testid={`alp-received-${r.request_id}`}
                      >
                        {formatAccountsReceived(r.accounts_received_at) || '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold text-amber-700 whitespace-nowrap">
                        {fmt(r.amount)}
                        {toReleaseNote(r)}
                        {partPaidNote(r)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold text-amber-600 whitespace-nowrap">{fmt(r.suspense_balance)}</td>
                      <td className="px-3 py-2.5 text-right">
                        {actionButton(r, `alp-open-${r.request_id}`)}
                        {singleReleaseNote(r)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
        </CardContent>
      </Card>

      <LabourRABReleaseDialog item={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); fetchItems(); }} />
    </div>
  );
}

// Legacy ReleaseDialog kept below for backward compat; no longer rendered.
function ReleaseDialog({ item, onClose, onDone }) {
  const [method, setMethod] = useState('savings_account');  // savings_account | current_account | cash | cheque
  const [chequeAmount, setChequeAmount] = useState('');
  const [chequeNo, setChequeNo] = useState('');
  const [bankRef, setBankRef] = useState('');
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().split('T')[0]);
  const [useSuspense, setUseSuspense] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (item) {
      setMethod('savings_account');
      setChequeAmount(String(item.amount || ''));
      setChequeNo(''); setBankRef('');
      setUseSuspense('');
      setNotes('');
      setPaymentDate(new Date().toISOString().split('T')[0]);
    }
  }, [item]);

  if (!item) return null;
  const isPending = item.status === 'planning_approved';
  const chequeExcess = method === 'cheque' && chequeAmount ? Math.max(0, parseFloat(chequeAmount || 0) - item.amount) : 0;

  const submit = async () => {
    if (method === 'cheque') {
      const ca = parseFloat(chequeAmount || 0);
      if (ca < item.amount) { toast.error('Cheque amount cannot be less than approved amount'); return; }
      if (!chequeNo.trim()) { toast.error('Cheque number is required'); return; }
    }
    if ((method === 'savings_account' || method === 'current_account') && !bankRef.trim()) { toast.error('Bank reference / UTR is required'); return; }
    const us = parseFloat(useSuspense || 0);
    if (us < 0) { toast.error('Suspense amount cannot be negative'); return; }
    if (us > item.suspense_balance + 0.01) { toast.error(`Cannot use more than available suspense (${fmt(item.suspense_balance)})`); return; }

    setSubmitting(true);
    try {
      await axios.post(`${API}/accountant/labour-payments/${item.request_id}/release`, {
        work_order_id: item.work_order_id,
        stage_id: item.stage_id,
        payment_method: method,
        cheque_amount: method === 'cheque' ? parseFloat(chequeAmount) : null,
        cheque_no: method === 'cheque' ? chequeNo : '',
        bank_ref: (method === 'savings_account' || method === 'current_account') ? bankRef : '',
        use_suspense_amount: us || 0,
        payment_date: paymentDate,
        notes,
      });
      toast.success('Payment released');
      onDone();
    } catch (err) {
      toast.error(err.response?.data?.detail || 'Failed to release payment');
    } finally { setSubmitting(false); }
  };

  return (
    <Dialog open={!!item} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-[95vw] sm:max-w-lg max-h-[90vh] overflow-y-auto" data-testid="alp-dialog">
        <DialogHeader>
          <DialogTitle className="text-base">Release Payment</DialogTitle>
          <DialogDescription className="text-xs">{item.contractor_name} · {item.stage_name} · {item.project_name}</DialogDescription>
        </DialogHeader>

        {/* Summary */}
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="bg-amber-50 border border-amber-200 rounded p-2">
            <p className="text-amber-700">Approved Amount</p>
            <p className="font-bold text-amber-900 text-base">{fmt(item.amount)}</p>
          </div>
          <div className="bg-violet-50 border border-violet-200 rounded p-2">
            <p className="text-violet-700">Contractor Suspense</p>
            <p className="font-bold text-violet-900 text-base">{fmt(item.suspense_balance)}</p>
          </div>
        </div>
        {item.planning_amount_changed && (
          <div className="bg-blue-50 border border-blue-200 rounded p-2 text-xs">
            <p className="text-blue-800">SE requested {fmt(item.original_amount)}; Planning adjusted to {fmt(item.amount)}.</p>
            {item.planning_change_reason && <p className="text-blue-700 italic mt-0.5">"{item.planning_change_reason}"</p>}
          </div>
        )}

        {isPending ? (
          <>
            {/* Method selector */}
            <div>
              <Label className="text-xs">Payment Method</Label>
              <div className="flex gap-1 mt-1">
                {[
                  { k: 'savings_account', l: 'HDFC SAVINGS' },
                  { k: 'current_account', l: 'HDFC CURRENT' },
                  { k: 'cash', l: 'Cash' },
                  { k: 'cheque', l: 'Cheque' },
                ].map(m => (
                  <button
                    key={m.k}
                    onClick={() => setMethod(m.k)}
                    className={`flex-1 px-3 py-1.5 text-xs rounded-md border transition-colors ${method === m.k ? 'bg-green-600 text-white border-green-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
                    data-testid={`alp-method-${m.k}`}
                  >
                    {m.l}
                  </button>
                ))}
              </div>
            </div>

            {method === 'cheque' && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">Cheque Amount</Label>
                    <Input type="number" value={chequeAmount} onChange={(e) => setChequeAmount(e.target.value)} className="mt-1 text-sm" data-testid="alp-cheque-amount" />
                  </div>
                  <div>
                    <Label className="text-xs">Cheque No.</Label>
                    <Input value={chequeNo} onChange={(e) => setChequeNo(e.target.value)} className="mt-1 text-sm" data-testid="alp-cheque-no" />
                  </div>
                </div>
                {chequeExcess > 0 && (
                  <div className="bg-amber-50 border border-amber-200 rounded p-2 text-[11px] flex items-center gap-2">
                    <Wallet className="h-3.5 w-3.5 text-amber-700" />
                    <span><span className="font-bold">{fmt(chequeExcess)}</span> excess will be credited to {item.contractor_name}'s Suspense Account</span>
                  </div>
                )}
              </>
            )}
            {(method === 'savings_account' || method === 'current_account') && (
              <div>
                <Label className="text-xs">Bank Reference / UTR</Label>
                <Input value={bankRef} onChange={(e) => setBankRef(e.target.value)} className="mt-1 text-sm" data-testid="alp-bank-ref" />
              </div>
            )}

            <div>
              <Label className="text-xs">Payment Date</Label>
              <Input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} className="mt-1 text-sm" data-testid="alp-date" />
            </div>

            {/* Use suspense */}
            {item.suspense_balance > 0 && (
              <div className="border-t pt-2">
                <Label className="text-xs flex items-center gap-1"><ArrowDownToLine className="h-3 w-3 text-violet-600" /> Apply from Suspense (max {fmt(item.suspense_balance)})</Label>
                <Input type="number" value={useSuspense} onChange={(e) => setUseSuspense(e.target.value)} placeholder="0 (optional)" className="mt-1 text-sm" data-testid="alp-use-suspense" />
              </div>
            )}

            <div>
              <Label className="text-xs">Notes (optional)</Label>
              <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="mt-1 text-sm" data-testid="alp-notes" />
            </div>
          </>
        ) : (
          <div className="space-y-2 text-xs">
            {item.payment_record ? (
              <>
                <div className="bg-green-50 border border-green-200 rounded p-3">
                  <p className="text-[10px] uppercase text-green-700 mb-1">Already Released</p>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <p>Method: <span className="font-medium capitalize">{item.payment_record?.method}</span></p>
                    <p>Date: <span className="font-medium">{fmtDate(item.payment_record?.payment_date)}</span></p>
                    {item.payment_record?.cheque_no && <p>Cheque #: <span className="font-medium">{item.payment_record.cheque_no}</span></p>}
                    {item.payment_record?.bank_ref && <p>Bank Ref: <span className="font-medium">{item.payment_record.bank_ref}</span></p>}
                  </div>
                </div>
              </>
            ) : (
              <p className="text-gray-500">No payment record</p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={submitting}>Close</Button>
          {isPending && (
            <Button size="sm" className="bg-green-600 hover:bg-green-700" onClick={submit} disabled={submitting} data-testid="alp-submit">
              <CheckCircle className="h-3 w-3 mr-1" /> {submitting ? 'Releasing...' : 'Process Release'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
