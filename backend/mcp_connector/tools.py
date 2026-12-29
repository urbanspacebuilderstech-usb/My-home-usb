"""Read-only MCP tools."""
import json
import re
from collections import Counter, defaultdict
from datetime import date as Date, datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, Optional
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field
from starlette.routing import Match

from core.database import db
from .erp import ErpError, call, clean, seg

IST = ZoneInfo("Asia/Kolkata")
MAX_REPLY_CHARS = 60_000
FINANCE_ROLES = {"super_admin", "general_manager", "accountant", "project_manager", "planning"}
TOOLS: Dict[str, Dict[str, Any]] = {}


class Args(BaseModel):
    model_config = ConfigDict(extra="forbid")


def tool(name: str, title: str, args: type, write: bool = False, destructive: bool = False):
    def wrap(fn):
        TOOLS[name] = {"fn": fn, "args": args, "write": write, "spec": {
            "name": name, "title": title, "description": re.sub(r"\s+", " ", fn.__doc__).strip(),
            "inputSchema": args.model_json_schema(),
            "annotations": {"title": title, "readOnlyHint": not write, "destructiveHint": destructive,
                            "idempotentHint": not write, "openWorldHint": False},
        }}
        return fn
    return wrap


def today() -> Date:
    return datetime.now(IST).date()


def parse_day(value: Optional[str]) -> Date:
    if not value:
        return today()
    try:
        return Date.fromisoformat(value)
    except ValueError:
        raise ErpError(400, "Dates must look like 2026-12-31")


def to_ist(value: Any) -> Any:
    """'2026-12-29T04:05:00+00:00' -> '09:35'. Times without a zone are already local."""
    if not isinstance(value, str) or not value:
        return value or None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return value
    return (dt.astimezone(IST) if dt.tzinfo else dt).strftime("%H:%M")


def utc_clock_to_ist(day: str, hhmm: Any) -> Any:
    """Site attendance stores the clock as UTC HH:MM."""
    try:
        dt = datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        return hhmm
    return dt.astimezone(IST).strftime("%H:%M")


class NoArgs(Args):
    pass


@tool("erp_info", "ERP info", NoArgs)
async def erp_info(ctx, a: NoArgs):
    """Who is connected, their role, today's date in India and whether this connection may
    change data. Call this first when a question says 'today', 'this month' or 'my'."""
    return {"company_erp": "My Home USB", "user": ctx["user"].get("name"), "role": ctx["user"].get("role"),
            "today": today().isoformat(), "timezone": "Asia/Kolkata", "currency": "INR",
            "can_change_data": ctx["can_write"], "approval_mode": ctx["settings"]["approval_mode"]}


# ---- Leads ----

LEAD_FIELDS = ("lead_id", "name", "phone", "city", "source", "stage_type", "current_stage_id", "assigned_to_name",
               "client_category", "appointment_date", "appointment_time", "next_followup_date", "created_at")
Board = Literal["pre_sales", "sales"]


async def stage_names(ctx) -> Dict[str, Dict[str, Any]]:
    return {s["stage_id"]: s for s in await call(ctx["user"]["user_id"], "GET", "/crm/stages")}


def brief_lead(lead: Dict[str, Any], stages: Dict) -> Dict[str, Any]:
    out = {k: lead.get(k) for k in LEAD_FIELDS if lead.get(k) not in (None, "")}
    out["stage"] = (stages.get(lead.get("current_stage_id")) or {}).get("name", lead.get("current_stage_id"))
    pending = [f.get("scheduled_date") for f in lead.get("follow_ups") or [] if not f.get("completed")]
    if any(pending):
        out["next_followup_date"] = min(filter(None, pending))
    out.pop("current_stage_id", None)
    return out


class SearchLeads(Args):
    query: Optional[str] = Field(None, description="Part of the name, phone or email")
    board: Optional[Board] = Field(None, description="Leave out to search both boards")
    stage: Optional[str] = Field(None, description="Stage name or id, e.g. Follow-up")
    assigned_to: Optional[str] = Field(None, description="Part of the owner's name")
    created_from: Optional[str] = Field(None, description="YYYY-MM-DD, India time")
    created_to: Optional[str] = Field(None, description="YYYY-MM-DD, India time, inclusive")
    limit: int = Field(25, ge=1, le=100)


@tool("search_leads", "Search leads", SearchLeads)
async def search_leads(ctx, a: SearchLeads):
    """Find and count CRM leads on the Pre-Sales and Sales boards. Returns the total that match, counts by
    stage and owner, and the newest rows. The same person can have a Pre-Sales and a Sales lead."""
    uid, stages = ctx["user"]["user_id"], await stage_names(ctx)
    lo = parse_day(a.created_from).isoformat() if a.created_from else None
    hi = parse_day(a.created_to).isoformat() if a.created_to else None
    rows, denied, capped = [], [], False
    for board in [a.board] if a.board else ["pre_sales", "sales"]:
        stage_ids: List[Optional[str]] = [None]
        if a.stage:
            want = squash(a.stage)
            stage_ids = [i for i, s in stages.items()
                         if s.get("stage_type") == board and (i == a.stage or want in squash(s["name"]))]
        elif board == "sales" and not a.query:
            # The Sales list stops at 500 rows; asking stage by stage counts them all.
            stage_ids = [i for i, s in stages.items() if s.get("stage_type") == board]
        for stage_id in stage_ids:
            try:
                got = await call(uid, "GET", f"/crm/{board.replace('_', '-')}/leads", {
                    "search": re.escape(a.query) if a.query else None, "stage_id": stage_id})
            except ErpError as e:
                if e.status != 403:
                    raise
                denied.append(board)
                break
            capped = capped or (board == "sales" and len(got) >= 500)
            rows += got
    if denied and not rows and (a.board or len(denied) == 2):
        raise ErpError(403, "Your ERP role cannot see these leads")

    def created(lead):
        try:
            dt = datetime.fromisoformat(str(lead.get("created_at")).replace("Z", "+00:00"))
        except ValueError:
            return ""
        return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).astimezone(IST).date().isoformat()

    if a.assigned_to:
        rows = [r for r in rows if a.assigned_to.lower() in (r.get("assigned_to_name") or "").lower()]
    if lo:
        rows = [r for r in rows if created(r) >= lo]
    if hi:
        rows = [r for r in rows if created(r) and created(r) <= hi]
    rows.sort(key=lambda r: str(r.get("created_at") or ""), reverse=True)
    brief = [brief_lead(r, stages) for r in rows]
    out = {"total": len(rows),
           "by_stage": Counter(f"{b.get('stage_type')}: {b['stage']}" for b in brief),
           "by_owner": Counter(b.get("assigned_to_name") or "Unassigned" for b in brief),
           "leads": brief[:a.limit]}
    if capped:
        out["note"] = "The ERP returned its 500-row limit for a Sales stage, so the real total can be higher."
    if denied:
        out["not_visible_to_you"] = denied
    return out


class LeadId(Args):
    lead_id: str


@tool("get_lead", "Lead details", LeadId)
async def get_lead(ctx, a: LeadId):
    """Everything on one lead: contact, stage history, follow-ups, remarks, appointment and visits."""
    lead = await call(ctx["user"]["user_id"], "GET", f"/crm/leads/{seg(a.lead_id)}")
    return {"stage": brief_lead(lead, await stage_names(ctx))["stage"], **lead}


class BoardArg(Args):
    board: Optional[Board] = None


@tool("list_lead_stages", "Lead stages", BoardArg)
async def list_lead_stages(ctx, a: BoardArg):
    """The stages of the Pre-Sales and Sales boards, in order."""
    return [{"stage_id": i, "name": s["name"], "board": s["stage_type"]}
            for i, s in (await stage_names(ctx)).items() if not a.board or s["stage_type"] == a.board]


# ---- People ----

class FindPeople(Args):
    name: Optional[str] = None
    role: Optional[str] = Field(None, description="e.g. site_engineer, sr_site_engineer, sales, pre_sales, planning")


async def team(ctx) -> List[Dict[str, Any]]:
    return await call(ctx["user"]["user_id"], "GET", "/team-members")


@tool("find_people", "Find staff", FindPeople)
async def find_people(ctx, a: FindPeople):
    """Active ERP users with their user_id and role. Use it to get the user_id for an assignment."""
    rows = [{"user_id": u["user_id"], "name": u.get("name"), "role": u.get("role")} for u in await team(ctx)
            if (not a.name or a.name.lower() in (u.get("name") or "").lower())
            and (not a.role or u.get("role") == a.role)]
    return {"total": len(rows), "people": rows}


class DayArg(Args):
    date: Optional[str] = Field(None, description="YYYY-MM-DD, default today")


@tool("attendance_report", "Attendance report", DayArg)
async def attendance_report(ctx, a: DayArg):
    """Attendance for one day. 'office_staff' is the HR register (present, absent, late, leave). 'site_engineers'
    is the GPS login at project sites: how many came, who, where and when, and who did not.
    These are two separate registers, so do not add them together."""
    uid, day = ctx["user"]["user_id"], parse_day(a.date).isoformat()
    out: Dict[str, Any] = {"date": day, "times_are": "India time"}
    try:
        hr = await call(uid, "GET", "/hr/attendance/daily", {"date": day})
        out["office_staff"] = {"summary": hr["summary"], "employees": [
            {"name": e["name"], "department": e["department"], "status": e["status"],
             "check_in": to_ist(e["check_in_raw"]), "check_out": to_ist(e["check_out_raw"]),
             "late_minutes": e["late_minutes"]} for e in hr["employees"]]}
    except ErpError as e:
        out["office_staff"] = {"not_available": str(e)}
    try:
        records = await call(uid, "GET", "/attendance/all", {"date": day})
        roster = {}
        for u in await team(ctx):
            if u.get("role") in ("site_engineer", "sr_site_engineer"):
                for alias in u.get("aliases") or [u["user_id"]]:
                    roster[alias] = u
        came = {r["user_id"] for r in records}
        engineers = {u["user_id"]: u for u in roster.values()}
        present = {roster[i]["user_id"] for i in came if i in roster}
        out["site_engineers"] = {
            "total": len(engineers), "came": len(present), "not_logged_in": len(engineers) - len(present),
            "logins": [{"name": r.get("user_name"), "hours": r.get("total_hours"), "sites": [
                {"project": e.get("project_name"), "in": utc_clock_to_ist(day, e.get("login_time")),
                 "out": utc_clock_to_ist(day, e.get("logout_time"))} for e in r.get("entries") or []]}
                for r in records],
            "not_logged_in_names": sorted(u.get("name") or "" for i, u in engineers.items() if i not in present)}
    except ErpError as e:
        out["site_engineers"] = {"not_available": str(e)}
    return out


@tool("login_report", "ERP login report", DayArg)
async def login_report(ctx, a: DayArg):
    """How many different people signed in to the ERP on one day, with first login time and role.
    This is app sign-in, not attendance."""
    if ctx["user"].get("role") != "super_admin":
        raise ErpError(403, "Only the Super Admin can see login details")
    day = parse_day(a.date)
    start = datetime(day.year, day.month, day.day, tzinfo=IST).astimezone(timezone.utc)
    end = start + timedelta(days=1)
    first: Dict[str, str] = {}
    counts: Counter = Counter()
    async for r in db.audit_logs.find(
            {"resource_type": "auth", "action": "login", "success": True,
             "timestamp": {"$gte": start.isoformat(), "$lt": end.isoformat()}},
            {"_id": 0, "user_id": 1, "timestamp": 1}).sort("timestamp", 1):
        first.setdefault(r["user_id"], r["timestamp"])
        counts[r["user_id"]] += 1
    users = {u["user_id"]: u async for u in db.users.find(
        {"user_id": {"$in": list(first)}}, {"_id": 0, "user_id": 1, "name": 1, "role": 1})}
    people = [{"name": users.get(i, {}).get("name", i), "role": users.get(i, {}).get("role"),
               "first_login": to_ist(t), "times": counts[i]} for i, t in first.items()]
    return {"date": day.isoformat(), "people_logged_in": len(people), "total_logins": sum(counts.values()),
            "by_role": Counter(p["role"] or "unknown" for p in people), "people": people}


# ---- Projects ----

STATUS_NAMES = {"new": "new", "active": "active", "delivered": "completed"}


async def projects_for(ctx) -> List[Dict[str, Any]]:
    return await call(ctx["user"]["user_id"], "GET", "/projects")


class ListProjects(Args):
    query: Optional[str] = Field(None, description="Part of the project, client or location name")
    status: Optional[Literal["new", "active", "completed", "archived", "other"]] = None
    limit: int = Field(50, ge=1, le=300)


def project_status(p: Dict[str, Any]) -> str:
    if p.get("is_archived"):
        return "archived"
    return STATUS_NAMES.get(p.get("planning_status"), "other")


@tool("list_projects", "List projects", ListProjects)
async def list_projects(ctx, a: ListProjects):
    """Count and list construction projects. 'active' is the running projects, the same as Planning > All
    Projects > Active. 'other' has not reached Planning yet."""
    rows = await projects_for(ctx)
    counts = Counter(project_status(p) for p in rows)
    if a.query:
        q = a.query.lower()
        rows = [p for p in rows if any(q in str(p.get(k) or "").lower()
                                       for k in ("name", "client_name", "location", "project_code", "project_id"))]
    if a.status:
        rows = [p for p in rows if project_status(p) == a.status]
    keep = ("project_id", "project_code", "name", "client_name", "location", "current_stage", "is_critical")
    out = {"all_projects_by_status": counts, "matching": len(rows), "projects": [
        {**{k: p[k] for k in keep if p.get(k)}, "status": project_status(p)} for p in rows[:a.limit]]}
    if sum(counts.values()) >= 1000:
        out["note"] = "The ERP lists at most 1000 projects, so there may be more."
    return out


async def resolve_project(ctx, value: str) -> Dict[str, Any]:
    rows, v = await projects_for(ctx), value.strip().lower()
    exact = [p for p in rows if v in (str(p.get("project_id")).lower(), str(p.get("project_code")).lower(),
                                      str(p.get("name")).strip().lower())]
    hits = exact or [p for p in rows if v and (v in str(p.get("name") or "").lower()
                                               or v in str(p.get("client_name") or "").lower())]
    if not hits:
        raise ErpError(404, f"No project found for '{value}'")
    if len(hits) > 1:
        names = "; ".join(f"{p.get('name')} [{p['project_id']}]" for p in hits[:15])
        raise ErpError(409, f"{len(hits)} projects match '{value}'. Ask the user which one: {names}")
    return hits[0]


class ProjectCost(Args):
    project: str = Field(description="Project name, code or id")
    date_from: Optional[str] = Field(None, description="YYYY-MM-DD")
    date_to: Optional[str] = Field(None, description="YYYY-MM-DD, inclusive")


@tool("project_cost", "Project cost", ProjectCost)
async def project_cost(ctx, a: ProjectCost):
    """What one project has cost so far (materials, labour, other), money received from the client and the
    project value. Uses the same calculation as Accounts > Project Wise."""
    from services.expense_engine import (
        compute_project_expense_buckets, compute_project_expense_total, compute_project_income_total)
    if ctx["user"].get("role") not in FINANCE_ROLES:
        raise ErpError(403, "Your ERP role cannot see project costs")
    p = await resolve_project(ctx, a.project)
    pid = p["project_id"]
    lo = parse_day(a.date_from).isoformat() if a.date_from else None
    hi = parse_day(a.date_to).isoformat() if a.date_to else None
    buckets = await compute_project_expense_buckets(pid, lo, hi)
    total = await compute_project_expense_total(pid, lo, hi)
    income = await compute_project_income_total(pid, lo, hi)
    value = await call(ctx["user"]["user_id"], "GET", f"/projects/{seg(pid)}/value-summary")
    return {
        "project_id": pid, "name": p.get("name"), "client": p.get("client_name"), "status": project_status(p),
        "period": {"from": lo, "to": hi} if lo or hi else "all time", "currency": "INR",
        "spent": {"materials": round(buckets["material"], 2), "labour": round(buckets["labour"], 2),
                  "other_recorded": round(buckets["recorded"], 2),
                  "opening_balance_brought_forward": round(total - buckets["total"], 2), "total": total},
        "received_from_client": income, "received_minus_spent": round(income - total, 2),
        "project_value": value["project_value"], "value_with_additions_and_deductions": value["grand_project_value"],
    }


# ---- Any other report ----

# Not offered: sign-in and security, files, public links, integrations, and
# the one-time repair and trace pages.
BLOCKED = re.compile(
    r"/(auth|security|oauth|sheets|public|files|uploads|site-receipts|mcp[^/]*|client-portal|prospect|user-app)(/|$)|"
    r"2fa|sync-key|/hr/settings|download|export|pdf|/import|attachments|quote-link|package-link|generic-link|"
    r"receipt-proof|perf-events|runtime-health|/health$|cashflow/debug|"
    r"/admin/(?!(dashboard-summary|financial-overview|pending-approvals|lookup|login-details)$)")
_catalog: List[Dict[str, Any]] = []


def squash(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


def catalog() -> List[Dict[str, Any]]:
    if not _catalog:
        from server import app
        seen = set()
        for r in app.routes:
            path = getattr(r, "path", "")
            if not path.startswith("/api/") or "GET" not in (getattr(r, "methods", None) or ()):
                continue
            path = path[4:]
            if path in seen or BLOCKED.search(path) or not hasattr(r, "dependant"):
                continue
            seen.add(path)
            doc = re.sub(r"\s+", " ", r.endpoint.__doc__ or r.endpoint.__name__.replace("_", " ")).strip()
            _catalog.append({"path": path, "about": doc[:220], "params": [
                f"{p.name}{' (required)' if p.required else ''}" for p in r.dependant.query_params]})
    return _catalog


class FindReport(Args):
    topic: str = Field(description="English keywords, e.g. 'vendor payment pending' or 'material inventory'")


@tool("find_report", "Find a report", FindReport)
async def find_report(ctx, a: FindReport):
    """Search the ERP's reports by English keywords when no other tool answers the question: income, expenses,
    cashbook, cheques, vendors, contractors, procurement, materials, petty cash, approvals, payroll, leave,
    estimates, marketing and more. Then open one with run_report."""
    words = {w.rstrip("s") for w in re.findall(r"[a-z0-9]+", a.topic.lower()) if len(w) > 1}
    scored = []
    for r in catalog():
        path, about = r["path"].lower(), r["about"].lower()
        score = sum(3 * (w in path) + (w in about) for w in words)
        if score:
            scored.append((score - path.count("{") * 0.5, r))
    scored.sort(key=lambda x: -x[0])
    return {"reports": [r for _, r in scored[:15]], "how": "Fill any {id} in the path, then call run_report."}


class RunReport(Args):
    path: str = Field(description="A path from find_report with ids filled in, e.g. /projects/proj_12/income")
    params: Dict[str, Any] = Field(default_factory=dict, description="Query parameters")
    section: Optional[str] = Field(None, description="Dotted path to one list in the reply, e.g. summary.rows")
    where: Dict[str, Any] = Field(default_factory=dict,
                                  description="Keep rows whose field equals the value (text ignores case)")
    group_by: Optional[str] = Field(None, description="Count rows per value of this field")
    sum_fields: List[str] = Field(default_factory=list, description="Add up these number fields")
    fields: List[str] = Field(default_factory=list, description="Return only these fields")
    offset: int = Field(0, ge=0)
    limit: int = Field(50, ge=1, le=500)


def pick(row: Any, dotted: str) -> Any:
    for part in dotted.split("."):
        row = row.get(part) if isinstance(row, dict) else None
    return row


def number(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def outline(value: Any, path: str = "") -> Any:
    """Keep the figures; replace each long list with its size and its section name."""
    if isinstance(value, dict):
        return {k: outline(v, f"{path}.{k}" if path else str(k)) for k, v in value.items()}
    if isinstance(value, list) and len(value) > 5:
        return {"rows": len(value), "open_with_section": path, "first": value[0]}
    return value


def shape(data: Any, a: RunReport) -> Any:
    if a.section:
        data = pick(data, a.section)
        if data is None:
            raise ErpError(400, f"There is no section '{a.section}' in this report")
    if not isinstance(data, list):
        if a.where or a.group_by or a.sum_fields or a.fields:
            raise ErpError(400, "This report is not a list. Call it without filters first, then pass 'section'.")
        return data if len(json.dumps(data, default=str)) <= MAX_REPLY_CHARS else outline(data)
    rows = data
    for key, want in a.where.items():
        rows = [r for r in rows if str(pick(r, key)).strip().lower() == str(want).strip().lower()]
    out: Dict[str, Any] = {"total_rows": len(rows)}
    if a.sum_fields:
        out["sums"] = {f: round(sum(number(pick(r, f)) for r in rows), 2) for f in a.sum_fields}
    if a.group_by:
        groups: Dict[str, Dict] = defaultdict(lambda: {"count": 0, **{f: 0.0 for f in a.sum_fields}})
        for r in rows:
            g = groups[str(pick(r, a.group_by))]
            g["count"] += 1
            for f in a.sum_fields:
                g[f] = round(g[f] + number(pick(r, f)), 2)
        out["groups"] = dict(sorted(groups.items(), key=lambda x: -x[1]["count"])[:200])
    page = rows[a.offset:a.offset + (min(a.limit, 5) if a.group_by else a.limit)]
    if a.fields:
        page = [{f: pick(r, f) for f in a.fields} for r in page]
    while len(page) > 1 and len(json.dumps(page, default=str)) > MAX_REPLY_CHARS:
        page = page[:len(page) // 2]
    out["rows"] = page
    if a.offset + len(page) < len(rows):
        out["next_offset"] = a.offset + len(page)
    return out


def check_report_path(path: str) -> str:
    from server import app
    path = "/" + path.strip().removeprefix("/api").strip("/")
    if not re.fullmatch(r"[\w\-./@+]+", path) or any(p in (".", "..", "") for p in path[1:].split("/")):
        raise ErpError(400, "Invalid report path. Put query values in 'params'.")
    allowed = {r["path"] for r in catalog()}
    scope = {"type": "http", "method": "GET", "path": f"/api{path}", "root_path": "", "headers": []}
    for r in app.routes:
        # The first full match is the one the ERP will run, so judge that one.
        if r.matches(scope)[0] == Match.FULL:
            if getattr(r, "path", "")[4:] in allowed:
                return path
            break
    raise ErpError(404, "No such report. Use find_report to see what is available.")


@tool("run_report", "Open a report", RunReport)
async def run_report(ctx, a: RunReport):
    """Open a report found with find_report. For a count or a total use 'where', 'group_by' and 'sum_fields',
    which are worked out over every row, instead of adding up the page of rows yourself. A big reply is
    shortened: open its lists one at a time with 'section'."""
    path = check_report_path(a.path)
    if any(isinstance(v, (dict, list)) for v in a.params.values()):
        raise ErpError(400, "Query parameters must be single values")
    return shape(await call(ctx["user"]["user_id"], "GET", path, a.params), a)
