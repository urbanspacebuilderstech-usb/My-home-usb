import { useState, useEffect } from 'react';
import axios from 'axios';
import { Wallet, Users, Package, Banknote, Plus, CheckCircle, ArrowRight, ArrowLeft, AlertTriangle, Trash2, Eye, ArrowDownCircle, ArrowUpCircle, FileText, Landmark, PiggyBank, TrendingUp, HelpCircle, Clock, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { toast } from 'sonner';
import { AppHeader } from '../components/AppHeader';
import MobileBottomNav from '../components/MobileBottomNav';
import { NumericInput } from '../components/NumericInput';
import { useAutoRefresh } from '../hooks/useAutoRefresh';

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;
// Jul 03 2026 — Full Indian-format amounts (₹3,600 / ₹1,04,000 / ₹4,17,000)
// per user request. No more K/L/Cr compaction — accountants need to see
// the exact rupee amount on every row.
const fmt = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const fmtDateTime = (s) => { try { return new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return s || '—'; } };

// Oct 3 2026 — Materials > Vendor ledger dialog icon/color per entry type,
// same mapping as MaterialVendorPaymentSummary's own timeline dialog so the
// two views read identically.
const MV_TYPE_ICON = { payment: ArrowUpCircle, request: ArrowDownCircle, credit: Clock, suspense: Clock };
const MV_TYPE_BG = {
  payment: 'bg-green-50 text-green-700 border-green-200',
  request: 'bg-blue-50 text-blue-700 border-blue-200',
  credit: 'bg-amber-50 text-amber-700 border-amber-200',
  suspense: 'bg-purple-50 text-purple-700 border-purple-200',
};
// Nov 10 2026 — Labour > Contractor ledger dialog, same mapping as
// LabourContractorPaymentSummary's timeline (Labour Payments page).
const LC_TYPE_ICON = { wo: FileText, payment: ArrowUpCircle, request: ArrowDownCircle, suspense: Clock };
const LC_TYPE_BG = {
  wo: 'bg-violet-50 text-violet-700 border-violet-200',
  payment: 'bg-green-50 text-green-700 border-green-200',
  request: 'bg-blue-50 text-blue-700 border-blue-200',
  suspense: 'bg-amber-50 text-amber-700 border-amber-200',
};
const LC_TYPE_LABEL = { wo: 'Work Order', payment: 'Payment', request: 'Pending', suspense: 'Suspense' };

// ============ Payment-mode breakdown (Aug 27 2026) ============
// Mirrors the Cashbook's "Payment Modes" tile row (Accounts > Cashbook —
// Cash / HDFC Current / HDFC Savings / Cheque / Cash DT) so Petty Cash /
// Material Suspense / Labour Suspense show the same mode-wise breakdown
// instead of only a raw per-row "Mode" column.
const SUSPENSE_MODE_BUCKETS = [
  { key: 'cash', label: 'Cash', Icon: Banknote, accent: 'border-l-amber-500' },
  { key: 'current_account', label: 'HDFC Current', Icon: Landmark, accent: 'border-l-blue-500' },
  { key: 'savings_account', label: 'HDFC Savings', Icon: PiggyBank, accent: 'border-l-emerald-500' },
  { key: 'cheque', label: 'Cheque', Icon: FileText, accent: 'border-l-violet-500' },
  { key: 'direct_transfer', label: 'Cash DT', Icon: TrendingUp, accent: 'border-l-rose-500' },
  // Sep 2 2026 — Explicit home for entries with no recorded mode. Previously
  // these fell through to Cash, which put 1,97,886 of cheque-funded
  // restorations in the Cash tile and made it read as real cash suspense.
  { key: 'unattributed', label: 'Unattributed', Icon: HelpCircle, accent: 'border-l-gray-400' },
];
// Mirrors backend `_PAYMENT_MODE_MAP` (financial.py). The old classifier here
// guessed by keyword and disagreed with the canonical map on real values —
// `cash_dt` is direct_transfer but contains no "transfer", so it landed in
// Cash and the Cash DT tile could never populate; `upi` is current_account but
// matched nothing and also landed in Cash.
const SUSPENSE_MODE_MAP = {
  cash: 'cash',
  bank_transfer: 'current_account', neft: 'current_account', rtgs: 'current_account',
  imps: 'current_account', escrow: 'current_account', upi: 'current_account',
  current_account: 'current_account', hdfc_current: 'current_account',
  savings: 'savings_account', savings_account: 'savings_account', hdfc_savings: 'savings_account',
  cheque: 'cheque',
  direct_transfer: 'direct_transfer', dt: 'direct_transfer', cash_dt: 'direct_transfer',
};
const TILE_KEYS = new Set(['cash', 'current_account', 'savings_account', 'cheque', 'direct_transfer']);

// Unknown must never silently become Cash — that is what hid the problem.
// A blank mode is "unattributed"; so is a real mode this page has no tile for
// (petty_cash / miscellaneous / suspense_account / multi).
const classifySuspenseMode = (raw) => {
  if (raw === null || raw === undefined || String(raw).trim() === '') return 'unattributed';
  const m = String(raw).toLowerCase().trim().replace(/\s+/g, '_');
  if (SUSPENSE_MODE_MAP[m]) return SUSPENSE_MODE_MAP[m];
  // Same fuzzy fallback order as the backend, so an alias variant
  // ("sbi_current", "hdfc savings a/c") still lands correctly.
  if (m.includes('savings')) return 'savings_account';
  if (m.includes('current') || m.includes('bank') || m.includes('neft') || m.includes('rtgs') || m.includes('imps')) return 'current_account';
  if (m.includes('cheque') || m.includes('check')) return 'cheque';
  // petty/suspense MUST be tested before the bare 'cash' check — "petty_cash"
  // contains "cash", so testing cash first classified it as Cash while the
  // backend calls it petty_cash. Same order as classify_payment_mode.
  if (m.includes('petty')) return 'unattributed';
  if (m.includes('suspense')) return 'unattributed';
  if (m.includes('transfer')) return 'direct_transfer';
  if (m.includes('cash')) return 'cash';
  return 'unattributed';
};

// The API now classifies server-side with the canonical map; trust that when
// present so the two can never drift, and fall back to the local mirror for
// responses predating it.
const suspenseBucketOf = (entry) => (
  TILE_KEYS.has(entry?.mode_bucket) || entry?.mode_bucket === 'unattributed'
    ? entry.mode_bucket
    : classifySuspenseMode(entry?.mode)
);

// Petty Cash table's Mode / Project labels. Shared with the tab's search box
// so a search for "HDFC Savings" or "General" matches exactly what the row
// shows.
const PETTY_MODE_LABELS = {
  cash: 'Cash', hdfc_current: 'HDFC Current', hdfc_savings: 'HDFC Savings',
  cheque: 'Cheque', direct_transfer: 'CASH D/T', suspense: 'Suspense', escrow: 'Escrow',
  current_account: 'HDFC Current', savings_account: 'HDFC Savings',
};
const pettyModeLabel = (pc) => {
  const raw = (pc.payment_mode || pc.mode || '').toString();
  return PETTY_MODE_LABELS[raw] || (raw ? raw.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : '-');
};
const pettyProjectLabel = (pc) => pc.project_name || 'General';
// Oct 13 2026 — requests are mostly raised with no project ("General") and
// charged to projects through the SE expenses booked against them, so the
// Project filter matches either: the request's own project, or any project
// it was spent on (`spent_by_project`, sent by /suspense/overview).
const PETTY_GENERAL = '__general__';
const pettyMatchesProject = (pc, projectId) => (
  projectId === PETTY_GENERAL
    ? !pc.project_id
    : pc.project_id === projectId || (pc.spent_by_project || []).some(s => s.project_id === projectId)
);

// Petty Cash tab — each tile shows Issued / Spent / Balance for that mode,
// matching the 3 columns already on the Petty Cash table. Aug 27 2026 —
// clickable, same as the Materials/Labour mode tiles: clicking narrows the
// table below down to just that mode's rows (see pettyModeDrill state).
function PettyModeTiles({ rows, onSelect }) {
  const breakdown = {};
  SUSPENSE_MODE_BUCKETS.forEach(b => { breakdown[b.key] = { issued: 0, spent: 0 }; });
  rows.forEach(pc => {
    const key = classifySuspenseMode(pc.payment_mode || pc.mode);
    breakdown[key].issued += Number(pc.amount_issued || 0);
    breakdown[key].spent += Number(pc.amount_spent || 0);
  });
  // Oct 5 2026 — Petty Cash drops the Unattributed tile per request;
  // Materials/Labour (SuspenseBalanceModeTiles, same shared
  // SUSPENSE_MODE_BUCKETS list) keep it as-is. Entries still classify into
  // "unattributed" above so the lookup above never breaks — they just
  // don't get their own tile here, same as before this change.
  const tiles = SUSPENSE_MODE_BUCKETS.filter(b => b.key !== 'unattributed');
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 mb-4" data-testid="petty-mode-tiles">
      {tiles.map(b => {
        const d = breakdown[b.key];
        const bal = d.issued - d.spent;
        const Icon = b.Icon;
        return (
          <div
            key={b.key}
            className={`rounded-lg border-l-4 ${b.accent} bg-white p-3 shadow-sm cursor-pointer hover:shadow-md hover:scale-[1.02] transition-all`}
            data-testid={`petty-mode-${b.key}`}
            role="button"
            tabIndex={0}
            onClick={() => onSelect(b.key, b.label)}
            onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') onSelect(b.key, b.label); }}
            title={`View all ${b.label} petty cash entries`}
          >
            <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-gray-600 font-semibold mb-2">
              <Icon className="h-3 w-3" /> {b.label}
            </div>
            <div className="flex items-baseline justify-between text-[11px]">
              <span className="text-amber-700">Issued</span>
              <span className="font-semibold text-amber-700">{fmt(d.issued)}</span>
            </div>
            <div className="flex items-baseline justify-between text-[11px] mt-0.5">
              <span className="text-red-600">Spent</span>
              <span className="font-semibold text-red-600">{fmt(d.spent)}</span>
            </div>
            <div className="border-t mt-2 pt-1.5 flex items-baseline justify-between text-[11px]">
              <span className="text-gray-700">Balance</span>
              <span className={`font-bold ${bal >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{fmt(bal)}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Materials / Labour tabs — each vendor/contractor's outstanding balance is
// already split by mode on its own suspense entries (`entries[].mode`), so
// this sums that across every vendor/contractor per mode. Aug 27 2026 —
// clickable, same as the Cashbook's Payment Modes tiles: clicking a tile
// opens a flat drilldown of just that mode's entries (see
// SuspenseModeDrilldown below) instead of only showing the summed total.
function SuspenseBalanceModeTiles({ balances, colorClass, testPrefix, onSelect, hideUnattributed = false }) {
  const breakdown = {};
  SUSPENSE_MODE_BUCKETS.forEach(b => { breakdown[b.key] = 0; });
  (balances || []).forEach(b => {
    (b.entries || []).forEach(e => {
      breakdown[suspenseBucketOf(e)] += Number(e.balance || 0);
    });
  });
  // Oct 5 2026 — Labour drops the Unattributed tile per request (same as
  // Petty Cash); Materials keeps it. Entries still classify into
  // "unattributed" above, they just don't get their own tile.
  const tiles = hideUnattributed
    ? SUSPENSE_MODE_BUCKETS.filter(b => b.key !== 'unattributed')
    : SUSPENSE_MODE_BUCKETS;
  return (
    <div className={`grid grid-cols-2 sm:grid-cols-3 ${hideUnattributed ? 'lg:grid-cols-5' : 'lg:grid-cols-6'} gap-2.5 mb-4`} data-testid={`${testPrefix}-mode-tiles`}>
      {tiles.map(b => {
        const Icon = b.Icon;
        return (
          <div
            key={b.key}
            className={`rounded-lg border-l-4 ${b.accent} bg-white p-3 shadow-sm cursor-pointer hover:shadow-md hover:scale-[1.02] transition-all`}
            data-testid={`${testPrefix}-mode-${b.key}`}
            role="button"
            tabIndex={0}
            onClick={() => onSelect(b.key, b.label)}
            onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') onSelect(b.key, b.label); }}
            title={`View all ${b.label} suspense entries`}
          >
            <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-gray-600 font-semibold mb-2">
              <Icon className="h-3 w-3" /> {b.label}
            </div>
            <p className={`text-lg font-bold ${colorClass}`}>{fmt(breakdown[b.key])}</p>
            <p className="text-[10px] text-gray-400 mt-0.5">Suspense balance</p>
          </div>
        );
      })}
    </div>
  );
}

// Flattens every vendor's/contractor's suspense entries into one list,
// keeping only the ones classified into `modeKey`, and tags each row with
// which vendor/contractor it belongs to (entries don't carry that name on
// their own — only the parent balance bucket does).
const flattenSuspenseEntries = (balances, modeKey) => {
  const rows = [];
  (balances || []).forEach(b => {
    (b.entries || []).forEach(e => {
      if (suspenseBucketOf(e) === modeKey) {
        rows.push({ ...e, _partyName: b.name });
      }
    });
  });
  return rows;
};

// Flat, single-mode drilldown opened by clicking a SuspenseBalanceModeTiles
// tile. Deliberately not grouped by vendor/contractor (unlike the default
// tab view) — the point of clicking "Cash" is to see only the Cash entries.
function SuspenseModeDrilldown({ label, rows, onBack, colorClass, nameHeader, onDelete, canDelete, testId }) {
  const total = rows.reduce((s, r) => s + Number(r.balance || 0), 0);
  return (
    <Card data-testid={testId}>
      <CardContent className="p-0">
        <div className="flex items-center justify-between flex-wrap gap-2 px-4 py-3 border-b">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" className="h-8 gap-1" onClick={onBack} data-testid={`${testId}-back`}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
            <Badge variant="outline" className="text-xs">{label}</Badge>
            <span className="text-xs text-gray-400">({rows.length} {rows.length === 1 ? 'entry' : 'entries'})</span>
          </div>
          <div className="text-sm font-bold">Total: <span className={colorClass}>{fmt(total)}</span></div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase">{nameHeader}</th>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase">Description</th>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase">Project</th>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase">Date</th>
                <th className="px-4 py-2.5 text-right text-[11px] font-semibold text-gray-500 uppercase">Balance</th>
                <th className="px-4 py-2.5 w-14"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.length === 0 ? (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-400 text-sm">No entries for this mode</td></tr>
              ) : rows.map((e, i) => {
                const dateStr = e.date ? new Date(e.date).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';
                return (
                  <tr key={e.ledger_id || e.labour_expense_id || i} className="hover:bg-gray-50">
                    <td className="px-4 py-3 text-sm font-medium text-gray-800">{e._partyName}</td>
                    <td className="px-4 py-3 text-xs text-gray-600 max-w-[220px] truncate" title={e.label || e.description || ''}>{e.label || e.description || '-'}</td>
                    <td className="px-4 py-3 text-xs text-gray-600">{e.project_name || '-'}</td>
                    <td className="px-4 py-3 text-xs text-gray-500 whitespace-nowrap">{dateStr}</td>
                    <td className={`px-4 py-3 text-right text-sm font-bold ${colorClass}`}>{fmt(e.balance)}</td>
                    <td className="px-4 py-3 text-right">
                      {canDelete && (
                        <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-red-500 hover:bg-red-50" onClick={() => onDelete(e)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

export default function SuspenseAccountPage() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [activeTab, setActiveTab] = useState('petty_cash');
  const [unreadNotifs, setUnreadNotifs] = useState(0);

  useEffect(() => { fetchData(); }, []);

  const fetchData = async (showLoader = true) => {
    try {
      if (showLoader) setLoading(true);
      const [userRes, susRes, notifsRes] = await Promise.all([
        axios.get(`${API}/auth/me`),
        axios.get(`${API}/suspense/overview`).catch(() => ({ data: null })),
        axios.get(`${API}/notifications`).catch(() => ({ data: [] })),
      ]);
      setUser(userRes.data);
      setData(susRes.data);
      setUnreadNotifs((notifsRes.data || []).filter(n => !n.read).length);
    } catch (error) {
      if (error.response?.status === 401) window.location.href = '/login';
    } finally {
      setLoading(false);
    }
  };

  const handleSettlePettyCash = async (pcId) => {
    try {
      await axios.post(`${API}/suspense/petty-cash/${pcId}/settle`);
      toast.success('Petty cash settled');
      fetchData(false);
    } catch (error) {
      toast.error(typeof error.response?.data?.detail === 'string' ? error.response.data.detail : 'Failed to settle');
    }
  };

  // Super Admin only — fully removes a suspense entry from its source collection.
  // Used to clean up legacy/stale rows that "Process Payment" can't resolve
  // (e.g. duplicate ledger writes). Aggregated balances recompute on next load.
  const canDelete = user?.role === 'super_admin';
  // Aug 27 2026 — which mode tile (if any) is drilled into on the Materials /
  // Labour tabs. { key: 'cash'|'current_account'|..., label: 'Cash' } | null
  const [matModeDrill, setMatModeDrill] = useState(null);
  const [labModeDrill, setLabModeDrill] = useState(null);
  const [pettyModeDrill, setPettyModeDrill] = useState(null);
  // Oct 13 2026 — Petty Cash filters below the mode tiles. The tiles are built
  // from the filtered rows, so their Issued / Spent / Balance follow the
  // search, site engineer and project picked here.
  const [pettySearch, setPettySearch] = useState('');
  const [pettySe, setPettySe] = useState('all');
  const [pettyProject, setPettyProject] = useState('all');

  // Jul 03 2026 — Rich delete confirmation dialog that fetches the cascade
  // impact (linked recorded_expenses count + total) before letting the user
  // confirm. Handles all three suspense types.
  const [deleteDlg, setDeleteDlg] = useState({ open: false, kind: null, target: null, impact: null, loading: false });

  // Jul 03 2026 — Activity Timeline (eye icon) dialog for a Petty Cash bucket.
  const [ledgerDlg, setLedgerDlg] = useState({ open: false, bucket: null, data: null, loading: false });
  const openLedger = async (pc) => {
    setLedgerDlg({ open: true, bucket: pc, data: null, loading: true });
    try {
      const res = await axios.get(`${API}/suspense/petty-cash/${pc.petty_cash_id}/ledger`);
      setLedgerDlg((s) => ({ ...s, data: res.data, loading: false }));
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load timeline');
      setLedgerDlg({ open: false, bucket: null, data: null, loading: false });
    }
  };

  const openDeleteDialog = async (kind, target) => {
    setDeleteDlg({ open: true, kind, target, impact: null, loading: kind === 'petty' });
    if (kind === 'petty') {
      try {
        const res = await axios.get(`${API}/suspense/petty-cash/${target.petty_cash_id}/impact`);
        setDeleteDlg((d) => ({ ...d, impact: res.data, loading: false }));
      } catch (e) {
        toast.error(e.response?.data?.detail || 'Failed to load impact');
        setDeleteDlg({ open: false, kind: null, target: null, impact: null, loading: false });
      }
    }
  };

  const confirmDelete = async () => {
    const { kind, target } = deleteDlg;
    try {
      if (kind === 'petty') {
        const res = await axios.delete(`${API}/suspense/petty-cash/${target.petty_cash_id}`);
        const parts = [];
        if (res.data.cascaded_expenses) parts.push(`${res.data.cascaded_expenses} Cashbook expense${res.data.cascaded_expenses === 1 ? '' : 's'}`);
        if (res.data.direct_expense_removed) parts.push(`${res.data.direct_expense_removed} Record Expense${res.data.direct_expense_removed === 1 ? '' : 's'}`);
        if (res.data.direct_expense_updated) parts.push(`${res.data.direct_expense_updated} split-only`);
        toast.success(parts.length ? `Deleted bucket + ${parts.join(' + ')}` : 'Petty Cash bucket deleted');
      } else if (kind === 'material') {
        await axios.delete(`${API}/suspense/material-entry/${target.ledger_id}`);
        toast.success('Material suspense entry deleted');
      } else if (kind === 'labour') {
        await axios.delete(`${API}/suspense/labour-entry/${target.labour_expense_id}`);
        toast.success('Labour suspense entry deleted');
      }
      setDeleteDlg({ open: false, kind: null, target: null, impact: null, loading: false });
      fetchData(false);
    } catch (e) { toast.error(e.response?.data?.detail || 'Delete failed'); }
  };

  const deletePettyCash = (pc) => openDeleteDialog('petty', pc);
  const deleteMaterialEntry = (entry) => {
    if (!entry.ledger_id) { toast.error('Missing ledger id'); return; }
    openDeleteDialog('material', entry);
  };
  const deleteLabourEntry = (entry) => {
    if (!entry.labour_expense_id) { toast.error('Missing labour expense id'); return; }
    openDeleteDialog('labour', entry);
  };

  // Oct 3 2026 — Materials > Vendor table now matches the Material Vendor
  // Payment Summary's S.No/Vendor/Projects/Total/Paid/Pending/Suspense/Ledger
  // format (same cross-project endpoint), instead of the old flat
  // name+balance list. Re-fetched whenever the date range changes — the
  // backend recomputes every figure from only rows dated inside that
  // window, not just hides/shows vendors. Vendor-name search is client-side
  // only, so it doesn't need a refetch.
  const [vendorRows, setVendorRows] = useState([]);
  const [vendorRowsLoading, setVendorRowsLoading] = useState(true);
  const [vendorSearch, setVendorSearch] = useState('');
  const [vendorDateFrom, setVendorDateFrom] = useState('');
  const [vendorDateTo, setVendorDateTo] = useState('');
  const loadVendorRows = async (showLoader = true) => {
    if (showLoader) setVendorRowsLoading(true);
    try {
      const params = {};
      if (vendorDateFrom) params.date_from = vendorDateFrom;
      if (vendorDateTo) params.date_to = vendorDateTo;
      const res = await axios.get(`${API}/material-vendor-payments/summary`, { params });
      const rows = res.data?.rows || [];
      setVendorRows(rows);
      return rows;
    } catch {
      if (showLoader) setVendorRows([]);
      return null;
    } finally { setVendorRowsLoading(false); }
  };
  useEffect(() => { loadVendorRows(); }, [vendorDateFrom, vendorDateTo]);

  // Nov 10 2026 — Labour > Contractor table, same layout as the Materials
  // vendor table. It listed only contractors holding a suspense balance
  // (just Yuvaraj); it now lists every contractor from the Labour Payments
  // contractor summary, with the same search and date range.
  const [contractorRows, setContractorRows] = useState([]);
  const [contractorRowsLoading, setContractorRowsLoading] = useState(true);
  const [contractorSearch, setContractorSearch] = useState('');
  const [contractorDateFrom, setContractorDateFrom] = useState('');
  const [contractorDateTo, setContractorDateTo] = useState('');
  const loadContractorRows = async (showLoader = true) => {
    if (showLoader) setContractorRowsLoading(true);
    try {
      const params = {};
      if (contractorDateFrom) params.date_from = contractorDateFrom;
      if (contractorDateTo) params.date_to = contractorDateTo;
      const res = await axios.get(`${API}/labour-contractor-payments/summary`, { params });
      const rows = res.data?.rows || [];
      setContractorRows(rows);
      return rows;
    } catch {
      if (showLoader) setContractorRows([]);
      return null;
    } finally { setContractorRowsLoading(false); }
  };
  useEffect(() => { loadContractorRows(); }, [contractorDateFrom, contractorDateTo]);
  const contractorKey = (r) => r.contractor_id || r.contractor_name;
  const filteredContractorRows = contractorRows.filter(r => !contractorSearch.trim() || (r.contractor_name || '').toLowerCase().includes(contractorSearch.trim().toLowerCase()));

  // Oct 27 2026 — this page loaded once and never again. OM MURUGA EARTH's
  // row kept Suspense ₹1,94,010 after nine bills were paid from it
  // (₹1,42,975, 3:36-3:38 pm), while the timeline, fetched on click, showed
  // the #716355 chip at the live ₹51,035. Refresh like the other Accounts
  // pages, but at a minute: the vendor summary reads every material row.
  useAutoRefresh((showLoader) => Promise.all([fetchData(showLoader), loadVendorRows(showLoader), loadContractorRows(showLoader)]), 60000);
  const filteredVendorRows = vendorRows.filter(r => !vendorSearch.trim() || (r.vendor_name || '').toLowerCase().includes(vendorSearch.trim().toLowerCase()));

  const [contractorLedgerDlg, setContractorLedgerDlg] = useState({ open: false, contractor: null, data: [], suspenseByCheque: [], loading: false });
  const openContractorLedger = async (row) => {
    setContractorLedgerDlg({ open: true, contractor: row, data: [], suspenseByCheque: [], loading: true });
    try {
      const key = contractorKey(row);
      const [res, rows] = await Promise.all([
        axios.get(`${API}/labour-contractor-payments/${encodeURIComponent(key)}/ledger`),
        loadContractorRows(false),
      ]);
      const fresh = (rows || []).find(r => contractorKey(r) === key) || row;
      setContractorLedgerDlg((s) => ({ ...s, contractor: fresh, data: res.data?.ledger || [], suspenseByCheque: res.data?.suspense_by_cheque || [], loading: false }));
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load ledger');
      setContractorLedgerDlg({ open: false, contractor: null, data: [], suspenseByCheque: [], loading: false });
    }
  };

  const [vendorLedgerDlg, setVendorLedgerDlg] = useState({ open: false, vendor: null, data: [], suspenseByCheque: [], loading: false });
  const openVendorLedger = async (row) => {
    setVendorLedgerDlg({ open: true, vendor: row, data: [], suspenseByCheque: [], loading: true });
    try {
      const key = row._key || row.vendor_id || `name:${(row.vendor_name || '').toLowerCase()}`;
      // The header's Total / Paid / Pending / Suspense come from the vendor
      // row and the chips from the ledger, so read both now.
      const [res, rows] = await Promise.all([
        axios.get(`${API}/material-vendor-payments/${encodeURIComponent(key)}/ledger`),
        loadVendorRows(false),
      ]);
      const fresh = (rows || []).find(r => r._key === row._key) || row;
      setVendorLedgerDlg((s) => ({ ...s, vendor: fresh, data: res.data?.ledger || [], suspenseByCheque: res.data?.suspense_by_cheque || [], loading: false }));
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load ledger');
      setVendorLedgerDlg({ open: false, vendor: null, data: [], suspenseByCheque: [], loading: false });
    }
  };

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="w-10 h-10 border-3 border-amber-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );
  if (!user) return null;

  const petty = data?.petty_cash || {};
  const matSus = data?.material_suspense || {};
  const labSus = data?.labour_suspense || {};
  const projects = data?.projects || [];

  // Jul 03 2026 — Kept in sync with backend `PETTY_ACTIVE_STATUSES` in
  // `financial.py::get_suspense_overview` so the tab count, the visible
  // rows and the "Issued" card total all agree.
  const ACCOUNT_APPROVED_PETTY = new Set(['issued', 'partially_spent', 'settled', 'submitted', 'acknowledged', 'payment_done', 'accountant_processing']);
  const visiblePetty = (petty.all_requests || []).filter(pc => ACCOUNT_APPROVED_PETTY.has((pc.status || '').toLowerCase()));

  return (
    <div className="min-h-screen bg-gray-50" data-testid="suspense-page">
      <AppHeader user={user} unreadNotifs={unreadNotifs} />
      <div className="max-w-7xl mx-auto px-4 py-5 sm:px-6">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-xl sm:text-2xl font-bold text-gray-900" data-testid="suspense-title">Suspense Account</h2>
        </div>

        {/* Total Suspense (sum of all 3) */}
        <Card className="mb-4 bg-gradient-to-r from-orange-50 via-amber-50 to-yellow-50 border-orange-200 border-2" data-testid="total-suspense-card">
          <CardContent className="p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Wallet className="h-5 w-5 text-orange-700" />
                  <span className="text-sm font-semibold text-orange-800 uppercase tracking-wide">Total Suspense Balance</span>
                </div>
                <p className="text-4xl font-extrabold text-orange-700 mt-1" data-testid="total-suspense-amount">
                  {fmt((petty.balance || 0) + (matSus.total || 0) + (labSus.total || 0))}
                </p>
                <p className="text-xs text-orange-600 mt-1">Petty Cash + Material + Labour</p>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:gap-3 text-center">
                <div className="bg-white/60 rounded-md px-3 py-2 border border-amber-200">
                  <p className="text-[10px] uppercase font-semibold text-amber-700">Petty</p>
                  <p className="text-base font-bold text-amber-800">{fmt(petty.balance)}</p>
                </div>
                <div className="bg-white/60 rounded-md px-3 py-2 border border-blue-200">
                  <p className="text-[10px] uppercase font-semibold text-blue-700">Material</p>
                  <p className="text-base font-bold text-blue-800">{fmt(matSus.total)}</p>
                </div>
                <div className="bg-white/60 rounded-md px-3 py-2 border border-purple-200">
                  <p className="text-[10px] uppercase font-semibold text-purple-700">Labour</p>
                  <p className="text-base font-bold text-purple-800">{fmt(labSus.total)}</p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Summary */}
        {/* Phones: Petty Cash full width with its four figures in one row, Material and Labour side by side. */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-4 mb-5">
          <Card data-testid="petty-summary" className="col-span-2 md:col-span-1 border-l-4 border-l-amber-500 cursor-pointer" onClick={() => setActiveTab('petty_cash')}>
            <CardContent className="p-3 sm:p-4">
              <div className="flex items-center gap-2 mb-2"><Banknote className="h-4 w-4 text-amber-500" /><span className="text-sm font-bold text-gray-700">Petty Cash</span></div>
              <div className="grid grid-cols-4 gap-1 sm:gap-2 text-center">
                <div><p className="text-[10px] text-gray-400">Issued</p><p className="text-sm max-[359px]:text-xs font-bold text-amber-600">{fmt(petty.total_issued)}</p></div>
                <div><p className="text-[10px] text-gray-400">A/C Approved</p><p className="text-sm max-[359px]:text-xs font-bold text-blue-600">{fmt(petty.total_ac_approved || 0)}</p></div>
                <div><p className="text-[10px] text-gray-400">Spent</p><p className="text-sm max-[359px]:text-xs font-bold text-red-600">{fmt(petty.total_spent)}</p></div>
                <div><p className="text-[10px] text-gray-400">Balance</p><p className="text-sm max-[359px]:text-xs font-bold text-green-600">{fmt(petty.balance)}</p></div>
              </div>
            </CardContent>
          </Card>
          <Card data-testid="material-summary" className="min-w-0 border-l-4 border-l-blue-500 cursor-pointer" onClick={() => setActiveTab('materials')}>
            <CardContent className="p-3 sm:p-4">
              <div className="flex items-center gap-2 mb-2"><Package className="h-4 w-4 shrink-0 text-blue-500" /><span className="text-sm font-bold text-gray-700 leading-tight">Material Suspense</span></div>
              <p className="text-xl sm:text-2xl font-extrabold text-blue-700">{fmt(matSus.total)}</p>
              <p className="text-xs text-gray-400">{(matSus.balances || []).length} vendors with balance</p>
            </CardContent>
          </Card>
          <Card data-testid="labour-summary" className="min-w-0 border-l-4 border-l-purple-500 cursor-pointer" onClick={() => setActiveTab('labour')}>
            <CardContent className="p-3 sm:p-4">
              <div className="flex items-center gap-2 mb-2"><Users className="h-4 w-4 shrink-0 text-purple-500" /><span className="text-sm font-bold text-gray-700 leading-tight">Labour Suspense</span></div>
              <p className="text-xl sm:text-2xl font-extrabold text-purple-700">{fmt(labSus.total)}</p>
              <p className="text-xs text-gray-400">{(labSus.balances || []).length} contractors with balance</p>
            </CardContent>
          </Card>
        </div>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList data-testid="suspense-tabs">
            <TabsTrigger value="petty_cash">Petty Cash ({visiblePetty.length})</TabsTrigger>
            <TabsTrigger value="materials">Materials ({(matSus.balances || []).length})</TabsTrigger>
            <TabsTrigger value="labour">Labour ({(labSus.balances || []).length})</TabsTrigger>
          </TabsList>

          <TabsContent value="petty_cash" className="mt-4">
            {(() => {
              // Feb 28 2026 — Suspense A/c → Petty Cash should only show
              // entries that the Accountant has approved/issued. PM-only
              // approvals and pending requests still belong to the PM /
              // Approvals queue and shouldn't pollute the Suspense ledger.
              // Filter list is defined once above (`ACCOUNT_APPROVED_PETTY`)
              // and kept in sync with backend `PETTY_ACTIVE_STATUSES`.
              // Oct 13 2026 — search / site engineer / project filters. Applied
              // before the mode tiles are built, so the tiles' figures change
              // with them. Site Engineer lists every SE on the tab; Project
              // lists the projects on Planning > All Projects (see
              // pettyMatchesProject for how a request matches one).
              const q = pettySearch.trim().toLowerCase();
              const filteredPetty = visiblePetty.filter(pc => {
                if (pettySe !== 'all' && (pc.requested_by_name || '') !== pettySe) return false;
                if (pettyProject !== 'all' && !pettyMatchesProject(pc, pettyProject)) return false;
                return !q || [pc.purpose || 'Petty Cash', pettyProjectLabel(pc), pc.requested_by_name, pettyModeLabel(pc),
                  ...(pc.spent_by_project || []).map(s => s.project_name)]
                  .some(v => String(v || '').toLowerCase().includes(q));
              });
              const pettySeOptions = [...new Set(visiblePetty.map(pc => pc.requested_by_name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
              const pettyProjectOptions = (data?.planning_projects ?? projects)
                .filter(p => p.project_id && p.name).sort((a, b) => a.name.localeCompare(b.name));
              const pettyFiltersOn = !!q || pettySe !== 'all' || pettyProject !== 'all';
              // Aug 27 2026 — clicking a mode tile narrows the same table down
              // to just that mode's rows (rather than opening a separate
              // component), since the table already has everything a Petty
              // Cash drilldown needs (Settle / Timeline / Delete actions).
              const rows = pettyModeDrill
                ? filteredPetty.filter(pc => classifySuspenseMode(pc.payment_mode || pc.mode) === pettyModeDrill.key)
                : filteredPetty;
              return visiblePetty.length === 0 ? (
                <Card><CardContent className="py-8 text-center text-gray-400 text-sm">No accountant-approved petty cash entries</CardContent></Card>
              ) : (
                <>
                {pettyModeDrill ? (
                  <div className="flex items-center gap-2 mb-3" data-testid="petty-mode-drilldown-header">
                    <Button variant="ghost" size="sm" className="h-8 gap-1" onClick={() => setPettyModeDrill(null)} data-testid="petty-mode-drilldown-back">
                      <ArrowLeft className="h-4 w-4" /> Back
                    </Button>
                    <Badge variant="outline" className="text-xs">{pettyModeDrill.label}</Badge>
                    <span className="text-xs text-gray-400">({rows.length} {rows.length === 1 ? 'entry' : 'entries'})</span>
                  </div>
                ) : (
                  <PettyModeTiles rows={filteredPetty} onSelect={(key, label) => setPettyModeDrill({ key, label })} />
                )}
                <Card><CardContent className="p-0">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-3 border-b bg-gray-50/60" data-testid="petty-filters">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                    <Input
                      value={pettySearch}
                      onChange={(e) => setPettySearch(e.target.value)}
                      placeholder="Search purpose, project, SE, mode..."
                      className="h-8 pl-8 text-xs bg-white"
                      data-testid="petty-search"
                    />
                  </div>
                  <Select value={pettySe} onValueChange={setPettySe}>
                    <SelectTrigger className="h-8 text-xs bg-white sm:w-[200px]" data-testid="petty-se-filter">
                      <SelectValue placeholder="Site Engineer" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Site Engineers</SelectItem>
                      {pettySeOptions.map(n => <SelectItem key={n} value={n}>{n}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={pettyProject} onValueChange={setPettyProject}>
                    <SelectTrigger className="h-8 text-xs bg-white sm:w-[200px]" data-testid="petty-project-filter">
                      <SelectValue placeholder="Project" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Projects</SelectItem>
                      <SelectItem value={PETTY_GENERAL}>General (no project)</SelectItem>
                      {pettyProjectOptions.map(p => <SelectItem key={p.project_id} value={p.project_id}>{p.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {pettyFiltersOn && (
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-gray-500 whitespace-nowrap" data-testid="petty-filter-count">{filteredPetty.length} of {visiblePetty.length}</span>
                      <Button
                        size="sm" variant="ghost" className="h-8 gap-1 text-xs text-gray-500 hover:text-gray-800"
                        onClick={() => { setPettySearch(''); setPettySe('all'); setPettyProject('all'); }}
                        data-testid="petty-filters-clear"
                      >
                        <X className="h-3.5 w-3.5" /> Clear
                      </Button>
                    </div>
                  )}
                </div>
                <div className="overflow-x-auto">
                <table className="w-full text-xs" data-testid="suspense-petty-table">
                  <thead className="bg-gray-50 border-b">
                    <tr>
                      <th className="px-2 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">S.No</th>
                      <th className="px-2 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Date &amp; Time</th>
                      <th className="px-2 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Mode</th>
                      <th className="px-2 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Purpose</th>
                      <th className="px-2 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">Project</th>
                      <th className="px-2 py-2 text-left text-[10px] font-semibold text-gray-500 uppercase">SE</th>
                      <th className="px-2 py-2 text-right text-[10px] font-semibold text-gray-500 uppercase">Issued</th>
                      <th className="px-2 py-2 text-right text-[10px] font-semibold text-gray-500 uppercase">A/C Approved</th>
                      <th className="px-2 py-2 text-right text-[10px] font-semibold text-gray-500 uppercase">Spent</th>
                      <th className="px-2 py-2 text-right text-[10px] font-semibold text-gray-500 uppercase">Balance</th>
                      <th className="px-2 py-2 w-20"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {rows.length === 0 && (
                      <tr><td colSpan={11} className="px-2 py-8 text-center text-gray-400 text-sm">{pettyFiltersOn ? 'No petty cash entries match these filters' : 'No entries for this mode'}</td></tr>
                    )}
                    {rows.map((pc, idx) => {
                      const issued = Number(pc.amount_issued || 0);
                      const acApproved = Number(pc.amount_ac_approved || 0);
                      const spent = Number(pc.amount_spent || 0);
                      const balance = issued - spent;
                      const dt = pc.issued_at || pc.created_at;
                      const dtStr = dt ? new Date(dt).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-';
                      const modeLabel = pettyModeLabel(pc);
                      const spentOn = pc.spent_by_project || [];
                      return (
                        <tr key={pc.petty_cash_id} className="hover:bg-gray-50" data-testid={`petty-${pc.petty_cash_id}`}>
                          <td className="px-2 py-2 text-gray-600">{idx + 1}</td>
                          <td className="px-2 py-2 whitespace-nowrap text-gray-600">{dtStr}</td>
                          <td className="px-2 py-2 whitespace-nowrap"><Badge variant="outline" className="text-[10px] bg-blue-50 text-blue-700 border-blue-200">{modeLabel}</Badge></td>
                          <td className="px-2 py-2 font-medium text-gray-800 max-w-[180px] truncate" title={pc.purpose || 'Petty Cash'}>{pc.purpose || 'Petty Cash'}</td>
                          <td
                            className="px-2 py-2 text-gray-600 max-w-[160px]"
                            title={[pettyProjectLabel(pc), ...spentOn.map(s => `Spent on ${s.project_name || 'Unknown project'}: ${fmt(s.amount)}`)].join('\n')}
                          >
                            <div className="truncate">{pettyProjectLabel(pc)}</div>
                            {spentOn.length > 0 && (
                              <div className="truncate text-[10px] text-gray-400" data-testid={`petty-spent-on-${pc.petty_cash_id}`}>
                                Spent on: {spentOn.map(s => s.project_name || 'Unknown project').join(', ')}
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-2 text-gray-600 whitespace-nowrap">{pc.requested_by_name || '-'}</td>
                          <td className="px-2 py-2 text-right font-semibold text-amber-700">{fmt(issued)}</td>
                          <td className="px-2 py-2 text-right font-semibold text-blue-700" data-testid={`petty-ac-approved-${pc.petty_cash_id}`}>{fmt(acApproved)}</td>
                          <td className="px-2 py-2 text-right text-red-600">{fmt(spent)}</td>
                          <td className="px-2 py-2 text-right font-semibold text-emerald-700">{fmt(balance)}</td>
                          <td className="px-2 py-2">
                            <div className="flex items-center justify-end gap-1">
                              {(pc.status === 'submitted' || pc.status === 'partially_settled') && (
                                <Button size="sm" className="h-7 px-2 bg-green-600 hover:bg-green-700 text-[10px]" onClick={() => handleSettlePettyCash(pc.petty_cash_id)} data-testid={`settle-${pc.petty_cash_id}`}>
                                  <CheckCircle className="h-3 w-3 mr-0.5" />Settle
                                </Button>
                              )}
                              <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-violet-600 hover:bg-violet-50" onClick={() => openLedger(pc)} data-testid={`ledger-petty-${pc.petty_cash_id}`} title="View Activity Timeline">
                                <Eye className="h-3.5 w-3.5" />
                              </Button>
                              {canDelete && (
                                <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-red-600 hover:bg-red-50" onClick={() => deletePettyCash(pc)} data-testid={`delete-petty-${pc.petty_cash_id}`} title="Delete">
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              </CardContent></Card>
                </>
              );
            })()}
          </TabsContent>

          <TabsContent value="materials" className="mt-4">
            {matModeDrill ? (
              <SuspenseModeDrilldown
                testId="material-mode-drilldown"
                label={matModeDrill.label}
                rows={flattenSuspenseEntries(matSus.balances, matModeDrill.key)}
                onBack={() => setMatModeDrill(null)}
                colorClass="text-blue-700"
                nameHeader="Vendor"
                canDelete={canDelete}
                onDelete={deleteMaterialEntry}
              />
            ) : (matSus.balances || []).length === 0 ? (
              <Card><CardContent className="py-8 text-center text-gray-400 text-sm">No material suspense balances</CardContent></Card>
            ) : (
              <>
              <SuspenseBalanceModeTiles balances={matSus.balances} colorClass="text-blue-700" testPrefix="material" onSelect={(key, label) => setMatModeDrill({ key, label })} />
              {/* Oct 3 2026 — Vendor table now matches Material Vendor Payment
                  Summary's cross-project S.No/Vendor/Projects/Total/Paid/
                  Pending/Suspense/Ledger format instead of a flat balance
                  list, so this view carries the same Total/Paid/Pending
                  context as that page. "Type" is dropped — every row here is
                  already a material vendor, so it was a redundant column. */}
              <Card><CardContent className="p-0">
                {/* Oct 3 2026 — vendor-name search (client-side) + date range
                    (server-recomputed — see material_vendor_payments_summary's
                    date_from/date_to). */}
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-3 border-b bg-gray-50/60">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                    <Input
                      value={vendorSearch}
                      onChange={(e) => setVendorSearch(e.target.value)}
                      placeholder="Search vendor..."
                      className="h-8 pl-8 text-xs bg-white"
                      data-testid="mat-vendor-search"
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="date"
                      value={vendorDateFrom}
                      onChange={(e) => setVendorDateFrom(e.target.value)}
                      className="h-8 text-xs bg-white w-[140px]"
                      data-testid="mat-vendor-date-from"
                    />
                    <span className="text-xs text-gray-400">to</span>
                    <Input
                      type="date"
                      value={vendorDateTo}
                      onChange={(e) => setVendorDateTo(e.target.value)}
                      className="h-8 text-xs bg-white w-[140px]"
                      data-testid="mat-vendor-date-to"
                    />
                    {(vendorDateFrom || vendorDateTo) && (
                      <Button
                        size="sm" variant="ghost" className="h-8 w-8 p-0 text-gray-400 hover:text-gray-700"
                        onClick={() => { setVendorDateFrom(''); setVendorDateTo(''); }}
                        title="Clear date range"
                        data-testid="mat-vendor-date-clear"
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
                {vendorRowsLoading ? (
                  <p className="text-center text-xs text-gray-400 py-8">Loading...</p>
                ) : filteredVendorRows.length === 0 ? (
                  <p className="text-center text-xs text-gray-400 py-10">{vendorSearch ? `No vendor matches "${vendorSearch}"` : (vendorDateFrom || vendorDateTo) ? 'No material vendor activity in this date range' : 'No material vendors yet'}</p>
                ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs" data-testid="mat-vendor-summary-table">
                    <thead className="bg-gray-50 border-b">
                      <tr>
                        <th className="text-center px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px] w-12">S.No</th>
                        <th className="text-left px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px]">Vendor</th>
                        <th className="text-left px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px]">Projects</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px]">Total</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-green-700 uppercase text-[11px]">Paid</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-blue-700 uppercase text-[11px]">Pending</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-amber-700 uppercase text-[11px]">Suspense</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px] w-20">Ledger</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredVendorRows.map((r, i) => (
                        <tr key={r._key || i} className="hover:bg-blue-50/40" data-testid={`mat-vendor-row-${i}`}>
                          <td className="px-3 py-2.5 text-center text-gray-500">{i + 1}</td>
                          <td className="px-3 py-2.5 font-medium text-gray-900">{r.vendor_name}</td>
                          <td className="px-3 py-2.5 text-gray-700 max-w-[260px]" title={(r.projects || []).join(', ')}>
                            {(r.projects || []).slice(0, 3).join(', ')}{(r.projects || []).length > 3 ? ` +${r.projects.length - 3} more` : ''}{!r.projects?.length && '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right">{fmt(r.total_value)}</td>
                          <td className="px-3 py-2.5 text-right text-green-700 font-semibold">{fmt(r.paid_amount)}</td>
                          <td className="px-3 py-2.5 text-right text-blue-700">{fmt(r.pending_amount)}</td>
                          <td className="px-3 py-2.5 text-right font-bold" data-testid={`mat-vendor-suspense-${i}`}>
                            <span className={Number(r.suspense_balance || 0) < -0.5 ? 'text-rose-700' : Number(r.suspense_balance || 0) > 0.5 ? 'text-amber-700' : 'text-gray-400'}>
                              {fmt(r.suspense_balance)}
                            </span>
                            {Number(r.suspense_balance || 0) < -0.5 && (
                              <p
                                className="text-[9px] text-rose-700 font-semibold mt-0.5 underline decoration-dotted cursor-help"
                                title={`Data integrity issue — this vendor's suspense is overdrawn by ${fmt(r.suspense_overdrawn_by || Math.abs(Number(r.suspense_balance || 0)))}. Debits exceed credits, which normally means a duplicated payment or a deleted credit. This is NOT money the vendor owes. Open the ledger to investigate.`}
                              >
                                ⚠ overdrawn — check ledger
                              </p>
                            )}
                            {Number(r.suspense_balance || 0) > 0.5 && <p className="text-[9px] text-amber-600 font-normal mt-0.5">credit avl.</p>}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <Button size="sm" variant="outline" className="h-6 text-[10px] gap-1 border-blue-300 text-blue-700 hover:bg-blue-50" onClick={() => openVendorLedger(r)} data-testid={`mat-vendor-ledger-btn-${i}`}>
                              <Eye className="h-3 w-3" /> View
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                )}
              </CardContent></Card>
              </>
            )}
          </TabsContent>

          <TabsContent value="labour" className="mt-4">
            {labModeDrill ? (
              <SuspenseModeDrilldown
                testId="labour-mode-drilldown"
                label={labModeDrill.label}
                rows={flattenSuspenseEntries(labSus.balances, labModeDrill.key)}
                onBack={() => setLabModeDrill(null)}
                colorClass="text-purple-700"
                nameHeader="Contractor"
                canDelete={canDelete}
                onDelete={deleteLabourEntry}
              />
            ) : (
              <>
              <SuspenseBalanceModeTiles balances={labSus.balances} colorClass="text-purple-700" testPrefix="labour" hideUnattributed onSelect={(key, label) => setLabModeDrill({ key, label })} />
              {/* Nov 10 2026 — Contractor table in the same S.No/Contractor/
                  Projects/Total/Paid/Pending/Suspense/Ledger layout as the
                  Materials vendor table, listing every contractor, not only
                  those holding a suspense balance. Shown even when no
                  contractor has a balance, so the list never disappears. */}
              <Card><CardContent className="p-0">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-3 border-b bg-gray-50/60">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                    <Input
                      value={contractorSearch}
                      onChange={(e) => setContractorSearch(e.target.value)}
                      placeholder="Search contractor..."
                      className="h-8 pl-8 text-xs bg-white"
                      data-testid="lab-contractor-search"
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="date"
                      value={contractorDateFrom}
                      onChange={(e) => setContractorDateFrom(e.target.value)}
                      className="h-8 text-xs bg-white w-[140px]"
                      data-testid="lab-contractor-date-from"
                    />
                    <span className="text-xs text-gray-400">to</span>
                    <Input
                      type="date"
                      value={contractorDateTo}
                      onChange={(e) => setContractorDateTo(e.target.value)}
                      className="h-8 text-xs bg-white w-[140px]"
                      data-testid="lab-contractor-date-to"
                    />
                    {(contractorDateFrom || contractorDateTo) && (
                      <Button
                        size="sm" variant="ghost" className="h-8 w-8 p-0 text-gray-400 hover:text-gray-700"
                        onClick={() => { setContractorDateFrom(''); setContractorDateTo(''); }}
                        title="Clear date range"
                        data-testid="lab-contractor-date-clear"
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
                {contractorRowsLoading ? (
                  <p className="text-center text-xs text-gray-400 py-8">Loading...</p>
                ) : filteredContractorRows.length === 0 ? (
                  <p className="text-center text-xs text-gray-400 py-10">{contractorSearch ? `No contractor matches "${contractorSearch}"` : (contractorDateFrom || contractorDateTo) ? 'No contractor activity in this date range' : 'No labour contractors yet'}</p>
                ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs" data-testid="lab-contractor-summary-table">
                    <thead className="bg-gray-50 border-b">
                      <tr>
                        <th className="text-center px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px] w-12">S.No</th>
                        <th className="text-left px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px]">Contractor</th>
                        <th className="text-left px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px]">Projects</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px]">Total</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-green-700 uppercase text-[11px]">Paid</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-blue-700 uppercase text-[11px]">Pending</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-amber-700 uppercase text-[11px]">Suspense</th>
                        <th className="text-right px-3 py-2.5 font-semibold text-gray-500 uppercase text-[11px] w-20">Ledger</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredContractorRows.map((r, i) => (
                        <tr key={contractorKey(r) || i} className="hover:bg-purple-50/40" data-testid={`lab-contractor-row-${i}`}>
                          <td className="px-3 py-2.5 text-center text-gray-500">{i + 1}</td>
                          <td className="px-3 py-2.5 font-medium text-gray-900">{r.contractor_name}</td>
                          <td className="px-3 py-2.5 text-gray-700 max-w-[260px]" title={(r.projects || []).join(', ')}>
                            {(r.projects || []).slice(0, 3).join(', ')}{(r.projects || []).length > 3 ? ` +${r.projects.length - 3} more` : ''}{!r.projects?.length && '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right">{fmt(r.total_value)}</td>
                          <td className="px-3 py-2.5 text-right text-green-700 font-semibold">{fmt(r.paid_amount)}</td>
                          <td className="px-3 py-2.5 text-right text-blue-700">{fmt(r.pending_amount)}</td>
                          <td className="px-3 py-2.5 text-right font-bold" data-testid={`lab-contractor-suspense-${i}`}>
                            <span className={Number(r.suspense_balance || 0) < -0.5 ? 'text-rose-700' : Number(r.suspense_balance || 0) > 0.5 ? 'text-amber-700' : 'text-gray-400'}>
                              {fmt(r.suspense_balance)}
                            </span>
                            {Number(r.suspense_balance || 0) < -0.5 && (
                              <p
                                className="text-[9px] text-rose-700 font-semibold mt-0.5 underline decoration-dotted cursor-help"
                                title={`Data integrity issue — this contractor's suspense is overdrawn by ${fmt(r.suspense_overdrawn_by || Math.abs(Number(r.suspense_balance || 0)))}. Debits exceed credits, which normally means a duplicated payment or a deleted credit. This is NOT money the contractor owes. Open the ledger to investigate.`}
                              >
                                ⚠ overdrawn — check ledger
                              </p>
                            )}
                            {Number(r.suspense_balance || 0) > 0.5 && <p className="text-[9px] text-amber-600 font-normal mt-0.5">credit avl.</p>}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <Button size="sm" variant="outline" className="h-6 text-[10px] gap-1 border-purple-300 text-purple-700 hover:bg-purple-50" onClick={() => openContractorLedger(r)} data-testid={`lab-contractor-ledger-btn-${i}`}>
                              <Eye className="h-3 w-3" /> View
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                )}
              </CardContent></Card>
              </>
            )}
          </TabsContent>
        </Tabs>
      </div>
      <MobileBottomNav user={user} />

      {/* Petty Cash Activity Timeline dialog */}
      <Dialog open={ledgerDlg.open} onOpenChange={(v) => !v && setLedgerDlg({ open: false, bucket: null, data: null, loading: false })}>
        <DialogContent className="max-w-[95vw] sm:max-w-2xl max-h-[85vh] overflow-y-auto" data-testid="petty-ledger-dialog">
          <DialogHeader>
            <DialogTitle className="text-base flex items-center gap-2">
              <Wallet className="h-4 w-4 text-violet-600" />
              {ledgerDlg.bucket?.purpose || 'Petty Cash'} · Activity Timeline
            </DialogTitle>
            {ledgerDlg.data && (
              <div className="text-xs text-gray-600 mt-1">
                Issued <span className="font-semibold text-amber-700">{fmt(ledgerDlg.data.amount_issued)}</span>
                {' · '}Spent <span className="font-semibold text-red-600">{fmt(ledgerDlg.data.amount_spent)}</span>
                {' · '}Balance <span className="font-semibold text-green-700">{fmt(ledgerDlg.data.balance)}</span>
                {ledgerDlg.data.site_engineer_name && <> · SE: <span className="font-medium">{ledgerDlg.data.site_engineer_name}</span></>}
              </div>
            )}
          </DialogHeader>
          {ledgerDlg.loading ? (
            <p className="text-center text-xs text-gray-400 py-6">Loading timeline…</p>
          ) : !ledgerDlg.data?.ledger?.length ? (
            <p className="text-center text-xs text-gray-400 py-6">No activity yet</p>
          ) : (
            <ol className="relative border-l-2 border-violet-100 ml-3 space-y-3 py-2">
              {ledgerDlg.data.ledger.map((l, i) => {
                const meta = l.type === 'issued'
                  ? { Icon: ArrowDownCircle, bg: 'bg-amber-50 text-amber-700 border-amber-200', label: 'Issued', color: 'text-amber-800', prefix: '' }
                  : l.type === 'spent'
                    ? { Icon: ArrowUpCircle, bg: 'bg-red-50 text-red-700 border-red-200', label: 'Spent (Cashbook)', color: 'text-red-700', prefix: '−' }
                    : { Icon: FileText, bg: 'bg-blue-50 text-blue-700 border-blue-200', label: 'Record Expense', color: 'text-blue-700', prefix: '−' };
                const { Icon } = meta;
                return (
                  <li key={i} className="ml-4" data-testid={`petty-ledger-entry-${i}`}>
                    <span className={`absolute -left-3 flex items-center justify-center w-6 h-6 rounded-full border ${meta.bg}`}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <Badge variant="outline" className={`text-[9px] ${meta.bg}`}>{meta.label}</Badge>
                      <span className={`text-sm font-semibold ${meta.color}`}>{meta.prefix}{fmt(l.amount)}</span>
                      <span className="text-[10px] text-gray-400">{l.date ? new Date(l.date).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</span>
                      {l.status && <Badge variant="outline" className="text-[9px] bg-gray-50 text-gray-700 border-gray-200 capitalize">{(l.status || '').replace(/_/g, ' ')}</Badge>}
                    </div>
                    <p className="text-xs text-gray-700 mt-0.5">{l.notes}</p>
                    <div className="text-[10px] text-gray-500 mt-0.5 flex flex-wrap gap-2">
                      {l.actor && <span>By: <span className="text-gray-700">{l.actor}</span></span>}
                      {l.mode && <span>· Mode: <span className="text-gray-700 uppercase">{(l.mode || '').replace(/_/g, ' ')}</span></span>}
                      {l.reference && <span>· Ref: <span className="text-gray-700">{l.reference}</span></span>}
                    </div>
                    {l.items?.length > 0 && (
                      <ul className="mt-1 text-[11px] text-gray-600 space-y-0.5 pl-2 border-l border-gray-200">
                        {l.items.map((it, j) => (
                          <li key={j} className="flex justify-between">
                            <span className="truncate mr-2">{it.name} <span className="text-gray-400">· {it.category}</span></span>
                            <span className="font-medium text-gray-700">{fmt(it.amount)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </DialogContent>
      </Dialog>

      {/* Materials > Vendor "Ledger" view — cross-project activity timeline,
          same endpoint/shape as Material Vendor Payment Summary's dialog. */}
      <Dialog open={vendorLedgerDlg.open} onOpenChange={(v) => !v && setVendorLedgerDlg({ open: false, vendor: null, data: [], suspenseByCheque: [], loading: false })}>
        <DialogContent className="max-w-[95vw] sm:max-w-3xl max-h-[85vh] overflow-y-auto" data-testid="mat-vendor-ledger-dialog">
          <DialogHeader>
            <DialogTitle className="text-base flex items-center gap-2">
              <Package className="h-4 w-4 text-blue-600" /> {vendorLedgerDlg.vendor?.vendor_name} · Activity Timeline
            </DialogTitle>
            <DialogDescription className="text-xs">
              Total <span className="font-semibold">{fmt(vendorLedgerDlg.vendor?.total_value)}</span>
              {' · '}Paid <span className="font-semibold text-green-700">{fmt(vendorLedgerDlg.vendor?.paid_amount)}</span>
              {' · '}Pending <span className="font-semibold text-blue-700">{fmt(vendorLedgerDlg.vendor?.pending_amount)}</span>
              {' · '}Suspense <span className="font-semibold text-amber-700">{fmt(vendorLedgerDlg.vendor?.suspense_balance)}</span>
            </DialogDescription>
            {/* Oct 3 2026 — which cheque(s) the live Suspense figure above is
                actually sitting on, and how much of each is still unused —
                e.g. "#041296 ₹20,000 + #607981 ₹21,500". Entries with no
                cheque behind them (cash/bank excess) are labelled by mode
                instead. Omitted entirely when there's nothing left to show
                (zero/negative live balance). */}
            {vendorLedgerDlg.suspenseByCheque.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] pt-0.5" data-testid="mat-vendor-suspense-by-cheque">
                <span className="text-gray-400">Suspense by cheque:</span>
                {vendorLedgerDlg.suspenseByCheque.map((c, i) => (
                  <Badge key={i} variant="outline" className="text-[10px] bg-amber-50 text-amber-800 border-amber-200 font-normal">
                    {c.label} <span className="font-semibold ml-1">{fmt(c.balance)}</span>
                  </Badge>
                ))}
              </div>
            )}
          </DialogHeader>
          {vendorLedgerDlg.loading ? (
            <p className="text-center text-xs text-gray-400 py-6">Loading timeline…</p>
          ) : vendorLedgerDlg.data.length === 0 ? (
            <p className="text-center text-xs text-gray-400 py-6">No activity yet</p>
          ) : (
            <ol className="relative border-l-2 border-blue-100 ml-3 space-y-3 py-2">
              {vendorLedgerDlg.data.map((l, i) => {
                const Icon = MV_TYPE_ICON[l.type] || Clock;
                return (
                  <li key={i} className="ml-4" data-testid={`mat-vendor-ledger-entry-${i}`}>
                    <span className={`absolute -left-3 flex items-center justify-center w-6 h-6 rounded-full border ${MV_TYPE_BG[l.type] || 'bg-gray-50 text-gray-600 border-gray-200'}`}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <Badge variant="outline" className={`text-[9px] capitalize ${MV_TYPE_BG[l.type] || ''}`}>{l.type}</Badge>
                      <span className={`text-sm font-semibold ${l.type === 'payment' ? 'text-green-700' : l.type === 'credit' ? 'text-amber-700' : 'text-blue-700'}`}>
                        {l.type === 'payment' ? '+' : l.type === 'credit' ? '⏳' : ''}{fmt(l.amount)}
                      </span>
                      <span className="text-[10px] text-gray-400">{fmtDateTime(l.date)}</span>
                      {l.type === 'request' && l.pending_with ? (
                        <Badge variant="outline" className="text-[9px] bg-orange-50 text-orange-700 border-orange-300 font-semibold">
                          With {l.pending_with}
                        </Badge>
                      ) : l.status && (
                        <Badge variant="outline" className="text-[9px] bg-gray-50 text-gray-700 border-gray-200 capitalize">{(l.status || '').replace(/_/g, ' ')}</Badge>
                      )}
                    </div>
                    <p className="text-xs text-gray-700 mt-0.5">{l.notes}</p>
                    <div className="text-[10px] text-gray-500 mt-0.5 flex flex-wrap gap-2">
                      {l.project && <span>Project: <span className="text-gray-700">{l.project}</span></span>}
                      {l.material && <span>· Material: <span className="text-gray-700">{l.material}</span></span>}
                      {l.payment_mode && <span>· Mode: <span className="text-gray-700 uppercase">{(l.payment_mode || '').replace(/_/g, ' ')}</span></span>}
                      {l.reference && <span>· Ref: <span className="text-gray-700">{l.reference}</span></span>}
                      {l.due_date && <span>· Due: <span className="text-gray-700">{(l.due_date || '').slice(0, 10)}</span></span>}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </DialogContent>
      </Dialog>

      {/* Labour > Contractor "Ledger" view — same endpoint/shape as the
          Labour Payments contractor summary's timeline dialog. */}
      <Dialog open={contractorLedgerDlg.open} onOpenChange={(v) => !v && setContractorLedgerDlg({ open: false, contractor: null, data: [], suspenseByCheque: [], loading: false })}>
        <DialogContent className="max-w-[95vw] sm:max-w-3xl max-h-[85vh] overflow-y-auto" data-testid="lab-contractor-ledger-dialog">
          <DialogHeader>
            <DialogTitle className="text-base flex items-center gap-2">
              <Users className="h-4 w-4 text-purple-600" /> {contractorLedgerDlg.contractor?.contractor_name} · Activity Timeline
            </DialogTitle>
            <DialogDescription className="text-xs">
              Total <span className="font-semibold">{fmt(contractorLedgerDlg.contractor?.total_value)}</span>
              {' · '}Paid <span className="font-semibold text-green-700">{fmt(contractorLedgerDlg.contractor?.paid_amount)}</span>
              {' · '}Pending <span className="font-semibold text-blue-700">{fmt(contractorLedgerDlg.contractor?.pending_amount)}</span>
              {' · '}Suspense <span className="font-semibold text-amber-700">{fmt(contractorLedgerDlg.contractor?.suspense_balance)}</span>
            </DialogDescription>
            {/* Dec 15 2026 — same per-cheque chips as the Materials dialog. */}
            {contractorLedgerDlg.suspenseByCheque.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] pt-0.5" data-testid="lab-contractor-suspense-by-cheque">
                <span className="text-gray-400">Suspense by cheque:</span>
                {contractorLedgerDlg.suspenseByCheque.map((c, i) => (
                  <Badge key={i} variant="outline" className="text-[10px] bg-amber-50 text-amber-800 border-amber-200 font-normal">
                    {c.label} <span className="font-semibold ml-1">{fmt(c.balance)}</span>
                  </Badge>
                ))}
              </div>
            )}
          </DialogHeader>
          {contractorLedgerDlg.loading ? (
            <p className="text-center text-xs text-gray-400 py-6">Loading timeline…</p>
          ) : contractorLedgerDlg.data.length === 0 ? (
            <p className="text-center text-xs text-gray-400 py-6">No activity yet</p>
          ) : (
            <ol className="relative border-l-2 border-purple-100 ml-3 space-y-3 py-2">
              {contractorLedgerDlg.data.map((l, i) => {
                const Icon = LC_TYPE_ICON[l.type] || Clock;
                const amtPrefix = l.type === 'payment' ? '+' : l.type === 'suspense' ? (Number(l.amount) >= 0 ? '+' : '−') : '';
                const amtVal = l.type === 'suspense' ? Math.abs(Number(l.amount) || 0) : l.amount;
                return (
                  <li key={i} className="ml-4" data-testid={`lab-contractor-ledger-entry-${i}`}>
                    <span className={`absolute -left-3 flex items-center justify-center w-6 h-6 rounded-full border ${LC_TYPE_BG[l.type] || 'bg-gray-50 text-gray-600 border-gray-200'}`}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <Badge variant="outline" className={`text-[9px] ${LC_TYPE_BG[l.type] || ''}`}>{LC_TYPE_LABEL[l.type] || l.type}</Badge>
                      <span className={`text-sm font-semibold ${l.type === 'payment' ? 'text-green-700' : l.type === 'request' ? 'text-blue-700' : l.type === 'suspense' ? 'text-amber-700' : 'text-violet-800'}`}>
                        {amtPrefix}{fmt(amtVal)}
                      </span>
                      <span className="text-[10px] text-gray-400">{fmtDateTime(l.date)}</span>
                      {l.type === 'request' && l.pending_with ? (
                        <Badge variant="outline" className="text-[9px] bg-orange-50 text-orange-700 border-orange-300 font-semibold">
                          With {l.pending_with}
                        </Badge>
                      ) : l.status && (
                        <Badge variant="outline" className="text-[9px] bg-gray-50 text-gray-700 border-gray-200 capitalize">{(l.status || '').replace(/_/g, ' ')}</Badge>
                      )}
                    </div>
                    <p className="text-xs text-gray-700 mt-0.5">{l.notes}</p>
                    <div className="text-[10px] text-gray-500 mt-0.5 flex flex-wrap gap-2">
                      {l.project && <span>Project: <span className="text-gray-700">{l.project}</span></span>}
                      {l.payment_mode && <span>· Mode: <span className="text-gray-700 uppercase">{(l.payment_mode || '').replace(/_/g, ' ')}</span></span>}
                      {l.reference && <span>· Ref: <span className="text-gray-700">{l.reference}</span></span>}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </DialogContent>
      </Dialog>

      {/* Cascade-delete confirmation dialog */}
      <AlertDialog open={deleteDlg.open} onOpenChange={(v) => !v && setDeleteDlg({ open: false, kind: null, target: null, impact: null, loading: false })}>
        <AlertDialogContent data-testid="delete-suspense-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-red-600 flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" />
              {deleteDlg.kind === 'petty' ? 'Delete Petty Cash Bucket?' : deleteDlg.kind === 'material' ? 'Delete Material Suspense Entry?' : 'Delete Labour Suspense Entry?'}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="text-sm text-gray-700 space-y-2">
                {deleteDlg.kind === 'petty' && deleteDlg.loading && (
                  <p>Checking linked expenses…</p>
                )}
                {deleteDlg.kind === 'petty' && deleteDlg.impact && (
                  <>
                    <p><b>Purpose:</b> {deleteDlg.impact.purpose}</p>
                    <p><b>Issued:</b> {fmt(deleteDlg.impact.amount_issued)} · <b>Spent:</b> {fmt(deleteDlg.impact.amount_spent)}</p>
                    <p><b>Site Engineer:</b> {deleteDlg.impact.site_engineer_name || '—'}</p>
                    <div className="mt-2 p-2 bg-red-50 border border-red-200 rounded">
                      <p className="font-semibold text-red-700">This will also delete:</p>
                      <p className="text-red-700">
                        <b>{deleteDlg.impact.linked_expense_count}</b> Cashbook expense record{deleteDlg.impact.linked_expense_count === 1 ? '' : 's'}
                        {' '}totaling <b>{fmt(deleteDlg.impact.linked_expense_total)}</b>.
                      </p>
                      {deleteDlg.impact.direct_expense_affected > 0 && (
                        <p className="text-red-700 mt-1">
                          <b>{deleteDlg.impact.direct_expense_affected}</b> SE Record Expense entr{deleteDlg.impact.direct_expense_affected === 1 ? 'y' : 'ies'}
                          {' '}({deleteDlg.impact.direct_expense_removed} fully removed · {deleteDlg.impact.direct_expense_affected - deleteDlg.impact.direct_expense_removed} split-only)
                          {' '}totaling <b>{fmt(deleteDlg.impact.direct_expense_total)}</b>.
                        </p>
                      )}
                      {deleteDlg.impact.linked_expenses?.length > 0 && (
                        <ul className="mt-2 text-[11px] max-h-32 overflow-y-auto space-y-0.5">
                          {deleteDlg.impact.linked_expenses.map((e, idx) => (
                            <li key={idx} className="flex justify-between">
                              <span className="truncate mr-2">{e.description || e.vendor_name || e.expense_id}</span>
                              <span className="text-red-700 font-medium">{fmt(e.amount)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <p className="text-xs text-gray-500 italic">This action cannot be undone.</p>
                  </>
                )}
                {(deleteDlg.kind === 'material' || deleteDlg.kind === 'labour') && (
                  <>
                    <p>You are about to delete a {deleteDlg.kind} suspense entry of <b>{fmt(deleteDlg.target?.balance)}</b>.</p>
                    <p className="text-xs text-gray-500 italic">This action cannot be undone.</p>
                  </>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="delete-suspense-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              disabled={deleteDlg.loading}
              className="bg-red-600 hover:bg-red-700"
              data-testid="delete-suspense-confirm"
            >
              Delete permanently
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
