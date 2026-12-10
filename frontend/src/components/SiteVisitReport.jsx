import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { Camera, PencilRuler, X, Loader2, CheckCircle, Phone, HardHat, Calendar, Ruler, Compass, StickyNote, MapPin } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import PhotoLightbox from './PhotoLightbox';

// Dec 10 2026 — site photos, measurement sketches and plot measurements from
// a Sales lead's site visit. The engineer fills SiteVisitReportDialog when
// marking the visit done (Site Engineer Dashboard → Site Visits); Sales sees
// SiteVisitCard on the lead (Sales CRM). Stored on lead.site_visit_data.report
// by PUT /crm/leads/{id}/site-visit-report.

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL || '';
const API = `${BACKEND_URL}/api`;

export const fileSrc = (url) => (url && url.startsWith('/') ? `${BACKEND_URL}${url}` : url);

export const ROAD_FACINGS = [
  ['north', 'North'], ['east', 'East'], ['south', 'South'], ['west', 'West'],
  ['north_east', 'North-East'], ['north_west', 'North-West'], ['south_east', 'South-East'], ['south_west', 'South-West'],
];
const facingLabel = (v) => (ROAD_FACINGS.find(([k]) => k === v) || [null, v])[1];

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

function UploadStrip({ label, icon: Icon, files, onChange, testId }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);

  const handle = async (e) => {
    const picked = Array.from(e.target.files || []);
    if (ref.current) ref.current.value = '';
    if (!picked.length) return;
    setBusy(true);
    const added = [];
    for (const file of picked) {
      if (file.size > 5 * 1024 * 1024) { toast.error(`${file.name}: too large (max 5MB)`); continue; }
      try {
        const fd = new FormData();
        fd.append('file', file);
        const r = await axios.post(`${API}/uploads/image`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
        added.push({ url: r.data.url, name: file.name });
      } catch (err) {
        toast.error(`${file.name}: ${err?.response?.data?.detail || 'upload failed'}`);
      }
    }
    setBusy(false);
    if (added.length) onChange([...files, ...added]);
  };

  return (
    <div data-testid={testId}>
      <div className="flex items-center justify-between mb-1.5">
        <Label className="flex items-center gap-1.5"><Icon className="h-4 w-4" /> {label} {files.length > 0 && <span className="text-gray-400">({files.length})</span>}</Label>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => ref.current?.click()} data-testid={`${testId}-add`}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4 mr-1" />} {busy ? 'Uploading…' : 'Add'}
        </Button>
        <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple className="hidden" onChange={handle} />
      </div>
      {files.length > 0 ? (
        <div className="grid grid-cols-4 gap-2">
          {files.map((f, i) => (
            <div key={f.url} className="relative aspect-square rounded-md overflow-hidden border bg-gray-50">
              <img src={fileSrc(f.url)} alt={f.name || label} className="h-full w-full object-cover" />
              <button type="button" onClick={() => onChange(files.filter((_, j) => j !== i))}
                className="absolute top-0.5 right-0.5 h-5 w-5 rounded-full bg-black/60 text-white flex items-center justify-center" title="Remove">
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-gray-400">None yet — JPG / PNG / WEBP, max 5MB each.</p>
      )}
    </div>
  );
}

/**
 * Engineer form. `completeOnSave` also marks the visit done after saving
 * (the "Mark Done" path); without it, it only updates the report.
 */
export function SiteVisitReportDialog({ open, onOpenChange, visit, completeOnSave = false, onSaved }) {
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const r = visit?.report || {};
    setForm({
      plot_length_ft: r.plot_length_ft ?? '',
      plot_width_ft: r.plot_width_ft ?? '',
      road_facing: r.road_facing || '',
      road_width_ft: r.road_width_ft ?? '',
      notes: r.notes || '',
      photos: r.photos || [],
      sketches: r.sketches || [],
    });
  }, [open, visit]);

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const length = num(form.plot_length_ft);
  const width = num(form.plot_width_ft);
  const area = length && width ? Math.round(length * width * 100) / 100 : null;
  const isLand = visit?.visit_type === 'client_land';

  const save = async () => {
    if (completeOnSave && isLand && !form.photos?.length) {
      toast.error('Add at least one site photo');
      return;
    }
    setSaving(true);
    try {
      await axios.put(`${API}/crm/leads/${visit.lead_id}/site-visit-report`, {
        plot_length_ft: length,
        plot_width_ft: width,
        road_facing: form.road_facing || null,
        road_width_ft: num(form.road_width_ft),
        notes: form.notes,
        photos: form.photos,
        sketches: form.sketches,
      });
      if (completeOnSave) {
        await axios.post(`${API}/crm/leads/${visit.lead_id}/complete-site-visit`);
        toast.success('Visit marked as done — Sales can see the photos & measurements');
      } else {
        toast.success('Site visit report saved');
      }
      onOpenChange(false);
      onSaved?.();
    } catch (e) {
      toast.error(typeof e.response?.data?.detail === 'string' ? e.response.data.detail : 'Failed to save site visit report');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !saving && onOpenChange(o)}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="site-visit-report-dialog">
        <DialogHeader>
          <DialogTitle>{completeOnSave ? 'Complete Site Visit' : 'Site Visit Report'}</DialogTitle>
          <DialogDescription>
            {visit?.client_name}{visit?.location ? ` · ${visit.location}` : ''} — photos and measurements go to the Sales team.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <UploadStrip label="Site photos" icon={Camera} files={form.photos || []} onChange={set('photos')} testId="sv-photos" />
          <UploadStrip label="Measurement sketch" icon={PencilRuler} files={form.sketches || []} onChange={set('sketches')} testId="sv-sketches" />

          <div>
            <Label className="flex items-center gap-1.5 mb-1.5"><Ruler className="h-4 w-4" /> Plot size (ft)</Label>
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
              <Input type="number" inputMode="decimal" min="0" step="0.01" placeholder="Length" value={form.plot_length_ft ?? ''} onChange={(e) => set('plot_length_ft')(e.target.value)} data-testid="sv-length" />
              <span className="text-gray-400">×</span>
              <Input type="number" inputMode="decimal" min="0" step="0.01" placeholder="Width" value={form.plot_width_ft ?? ''} onChange={(e) => set('plot_width_ft')(e.target.value)} data-testid="sv-width" />
            </div>
            <p className="text-xs text-gray-500 mt-1">Area: <span className="font-semibold text-gray-800">{area ? `${area.toLocaleString('en-IN')} sq.ft` : '—'}</span></p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="flex items-center gap-1.5 mb-1.5"><Compass className="h-4 w-4" /> Road facing</Label>
              <Select value={form.road_facing || ''} onValueChange={set('road_facing')}>
                <SelectTrigger data-testid="sv-facing"><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  {ROAD_FACINGS.map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="mb-1.5 block">Road width (ft)</Label>
              <Input type="number" inputMode="decimal" min="0" step="0.1" placeholder="e.g. 30" value={form.road_width_ft ?? ''} onChange={(e) => set('road_width_ft')(e.target.value)} data-testid="sv-road-width" />
            </div>
          </div>

          <div>
            <Label className="flex items-center gap-1.5 mb-1.5"><StickyNote className="h-4 w-4" /> Notes</Label>
            <Textarea rows={3} placeholder="Soil, slope, existing structure, neighbours, EB / water…" value={form.notes || ''} onChange={(e) => set('notes')(e.target.value)} data-testid="sv-notes" />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button className="bg-green-600 hover:bg-green-700" disabled={saving} onClick={save} data-testid="sv-save">
            {saving ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckCircle className="h-4 w-4 mr-1" />}
            {completeOnSave ? 'Save & Mark Done' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Thumbs({ files, label, onOpen }) {
  if (!files?.length) return null;
  return (
    <div>
      <p className="text-xs font-medium text-gray-500 mb-1">{label} ({files.length})</p>
      <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
        {files.map((f, i) => (
          <button type="button" key={f.url} onClick={() => onOpen(i)} className="aspect-square rounded overflow-hidden border bg-gray-50 hover:opacity-90">
            <img src={fileSrc(f.url)} alt={f.name || label} className="h-full w-full object-cover" loading="lazy" />
          </button>
        ))}
      </div>
    </div>
  );
}

/** The report's measurements + photos, read-only. */
export function SiteVisitReportView({ report }) {
  const [box, setBox] = useState(null); // {set: 'photos'|'sketches', index}
  if (!report) return <p className="text-xs text-gray-400 italic">No photos or measurements added yet.</p>;
  const set = box ? (report[box.set] || []).map((f) => ({ src: fileSrc(f.url), label: f.name })) : [];
  const hasSize = report.plot_length_ft || report.plot_width_ft;
  return (
    <div className="space-y-3">
      {(hasSize || report.road_facing || report.road_width_ft) && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-sm">
          {hasSize && (
            <div><span className="text-xs text-gray-500">Plot (L × W)</span>
              <p className="font-medium">{report.plot_length_ft ?? '—'} × {report.plot_width_ft ?? '—'} ft</p></div>
          )}
          {report.plot_area_sqft && (
            <div><span className="text-xs text-gray-500">Area</span>
              <p className="font-medium">{Number(report.plot_area_sqft).toLocaleString('en-IN')} sq.ft</p></div>
          )}
          {(report.road_facing || report.road_width_ft) && (
            <div><span className="text-xs text-gray-500">Road</span>
              <p className="font-medium">{[report.road_facing && `${facingLabel(report.road_facing)} facing`, report.road_width_ft && `${report.road_width_ft} ft`].filter(Boolean).join(' · ')}</p></div>
          )}
        </div>
      )}
      {report.notes && <p className="text-sm text-gray-700 whitespace-pre-wrap [overflow-wrap:anywhere]">{report.notes}</p>}
      <Thumbs files={report.photos} label="Site photos" onOpen={(index) => setBox({ set: 'photos', index })} />
      <Thumbs files={report.sketches} label="Measurement sketch" onOpen={(index) => setBox({ set: 'sketches', index })} />
      {report.updated_by_name && (
        <p className="text-[11px] text-gray-400">Added by {report.updated_by_name}{report.updated_at ? ` · ${new Date(report.updated_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}</p>
      )}
      <PhotoLightbox open={!!box} photos={set} index={box?.index || 0} onClose={() => setBox(null)} onIndexChange={(index) => setBox((b) => ({ ...b, index }))} />
    </div>
  );
}

function Person({ role, name, phone }) {
  if (!name) return null;
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <span className="flex items-center gap-1.5 min-w-0"><HardHat className="h-3.5 w-3.5 text-sky-600 shrink-0" />
        <span className="text-xs text-gray-500 shrink-0">{role}</span>
        <span className="font-medium truncate">{name}</span></span>
      {phone && <a href={`tel:${phone}`} className="flex items-center gap-1 text-xs text-sky-700 hover:underline shrink-0"><Phone className="h-3 w-3" />{phone}</a>}
    </div>
  );
}

/** Sales lead card: who's in charge of the site visit, when, status, report. */
export function SiteVisitCard({ siteVisit }) {
  if (!siteVisit) return null;
  const sv = siteVisit;
  const done = sv.visit_status === 'completed';
  const isLand = sv.visit_type === 'client_land';
  return (
    <div className="p-3 bg-sky-50/60 rounded-lg border border-sky-200 space-y-3" data-testid="sales-site-visit-card">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-sky-800">Site Visit · {isLand ? 'Client Land' : `Our Project${sv.project_name ? ` — ${sv.project_name}` : ''}`}</p>
        <Badge className={done ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}>{done ? 'Done' : 'Scheduled'}</Badge>
      </div>
      <div className="space-y-1">
        {sv.visit_date && <p className="flex items-center gap-1.5 text-sm"><Calendar className="h-3.5 w-3.5 text-sky-600" /><span className="text-xs text-gray-500">Visit date</span><span className="font-medium">{new Date(`${sv.visit_date.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</span></p>}
        {(sv.visit_address || sv.project_location) && <p className="flex items-start gap-1.5 text-sm"><MapPin className="h-3.5 w-3.5 text-sky-600 mt-0.5 shrink-0" /><span className="[overflow-wrap:anywhere]">{sv.visit_address || sv.project_location}</span></p>}
        <Person role="Sr. Engineer" name={sv.sr_engineer_name} phone={sv.sr_engineer_phone} />
        <Person role="In-charge (Jr.)" name={sv.jr_engineer_name} phone={sv.jr_engineer_phone} />
        <Person role="Site Engineer" name={sv.site_engineer_name} phone={sv.site_engineer_phone} />
        {done && sv.completed_by_name && <p className="text-[11px] text-gray-500">Marked done by {sv.completed_by_name}{sv.completed_at ? ` · ${new Date(sv.completed_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}` : ''}</p>}
      </div>
      <SiteVisitReportView report={sv.report} />
    </div>
  );
}
