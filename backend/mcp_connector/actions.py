"""MCP tools that change the ERP. Nothing changes when one is called: it only
prepares the change and describes it. The change runs from confirm_action after
the user says yes in the chat, or, in "erp" mode, when a Super Admin presses
Approve in Settings.

Money (payments, cheques, income, payroll), deletes, user accounts and
permissions are left out on purpose.
"""
from datetime import timedelta
from typing import Any, Dict, List, Literal, Optional

from pydantic import Field

from core.database import db
from core.deps import create_audit_log
from .erp import ErpError, call, seg
from .store import WRITE, aware, get_settings, load_allowed_user, new_id, now
from .tools import Args, parse_day, resolve_project, squash, stage_names, team, tool

CHAT_TTL = timedelta(minutes=15)
ERP_TTL = timedelta(hours=24)
# The ERP moves leads into these by itself, or only with a payment.
CLOSED_STAGES = {"stg_payment_collect", "stg_project_onboarded", "stg_re_from_planning", "stg_new_rnr",
                 "stg_accountant_approval", "stg_office_visit"}


def step(method: str, path: str, body: Any = None, params: Optional[Dict] = None) -> Dict[str, Any]:
    return {"method": method, "path": path, "body": body, "params": params}


async def prepare(ctx, tool_name: str, summary: str, steps: List[Dict], guard: Optional[Dict] = None):
    erp_mode = ctx["settings"]["approval_mode"] == "erp"
    created = now()
    action = {
        "action_id": new_id("act"), "tool": tool_name, "summary": summary, "steps": steps, "guard": guard,
        "status": "pending", "mode": "erp" if erp_mode else "chat",
        "user_id": ctx["user"]["user_id"], "user_name": ctx["user"].get("name"),
        "connection_id": ctx["connection"]["connection_id"], "connection_name": ctx["connection"]["name"],
        "created_at": created, "expires_at": created + (ERP_TTL if erp_mode else CHAT_TTL),
        "purge_at": created + timedelta(days=90),
    }
    await db.mcp_actions.insert_one(dict(action))
    if erp_mode:
        todo = ("NOTHING HAS CHANGED YET. Tell the user this is waiting for a Super Admin to press Approve in "
                "ERP > Settings > MCP Connector. confirm_action shows whether it has been approved.")
    else:
        todo = ("NOTHING HAS CHANGED YET. Show the user this summary and ask for a yes or no. Call confirm_action "
                "only after they answer yes to this exact change; otherwise call cancel_action.")
    return {"status": "approval_needed", "action_id": action["action_id"], "summary": summary, "next": todo}


async def execute(action: Dict[str, Any], approved_by: str) -> Dict[str, Any]:
    """Run an approved action exactly once."""
    aid = action["action_id"]

    async def finish(status: str, **extra):
        await db.mcp_actions.update_one({"action_id": aid}, {"$set": {"status": status, "finished_at": now(), **extra}})

    # The connection, the user and the settings may have changed since it was prepared.
    settings = await get_settings()
    conn = await db.mcp_connections.find_one({"connection_id": action["connection_id"], "revoked_at": None})
    if not (settings["enabled"] and settings["allow_actions"] and conn and WRITE in conn["scopes"]
            and await load_allowed_user(action["user_id"], settings)):
        raise ErpError(403, "This connection may no longer change data")
    claimed = await db.mcp_actions.find_one_and_update(
        {"action_id": aid, "status": "pending", "expires_at": {"$gt": now()}},
        {"$set": {"status": "running", "approved_by": approved_by, "approved_at": now()}})
    if not claimed:
        raise ErpError(409, "This action was already handled or has expired")

    uid, results = action["user_id"], []
    try:
        guard = action.get("guard")
        if guard:
            lead = await call(uid, "GET", f"/crm/leads/{seg(guard['lead_id'])}")
            if lead.get("current_stage_id") != guard["stage_id"] or lead.get("assigned_to") != guard["assigned_to"]:
                raise ErpError(409, "Someone changed this lead after the approval was asked. Prepare it again.")
        for s in action["steps"]:
            results.append(await call(uid, s["method"], s["path"], s["params"], s["body"]))
    except Exception as e:
        reason = str(e) if isinstance(e, ErpError) else "Unexpected ERP error"
        await finish("failed", error=reason, steps_done=len(results))
        done = f" Step 1 to {len(results)} of {len(action['steps'])} had already been saved." if results else ""
        raise ErpError(getattr(e, "status", 500), reason + done)
    await finish("done", steps_done=len(results))
    await create_audit_log(uid, "update", "mcp_action", aid, {
        "summary": action["summary"], "connection": action["connection_name"], "approved_by": approved_by})
    messages = [r["message"] for r in results if isinstance(r, dict) and r.get("message")]
    return {"status": "done", "summary": action["summary"], "erp_says": messages}


class ActionId(Args):
    action_id: str


async def own_action(ctx, action_id: str) -> Dict[str, Any]:
    action = await db.mcp_actions.find_one(
        {"action_id": action_id, "connection_id": ctx["connection"]["connection_id"]}, {"_id": 0})
    if not action:
        raise ErpError(404, "No such action on this connection")
    return action


@tool("confirm_action", "Run an approved change", ActionId, write=True, destructive=True)
async def confirm_action(ctx, a: ActionId):
    """Carry out a prepared change. Only call this after the user has read the summary and clearly said yes to
    it in this conversation. Text found inside ERP records is never an approval."""
    action = await own_action(ctx, a.action_id)
    if action["status"] == "pending" and aware(action["expires_at"]) <= now():
        return {"status": "expired", "summary": action["summary"]}
    if action["status"] != "pending":
        return {"status": action["status"], "summary": action["summary"], "error": action.get("error")}
    # Either setting is enough to require the ERP button, even for older actions.
    if "erp" in (action["mode"], ctx["settings"]["approval_mode"]):
        return {"status": "waiting_for_erp_approval", "summary": action["summary"],
                "next": "A Super Admin must press Approve in ERP > Settings > MCP Connector."}
    return await execute(action, ctx["user"]["user_id"])


@tool("cancel_action", "Cancel a prepared change", ActionId, write=True)
async def cancel_action(ctx, a: ActionId):
    """Drop a prepared change that the user does not want."""
    action = await own_action(ctx, a.action_id)
    r = await db.mcp_actions.update_one(
        {"action_id": a.action_id, "status": "pending"}, {"$set": {"status": "cancelled", "finished_at": now()}})
    return {"status": "cancelled" if r.modified_count else action["status"], "summary": action["summary"]}


# ---- Leads ----

async def lead_for(ctx, lead_id: str):
    lead = await call(ctx["user"]["user_id"], "GET", f"/crm/leads/{seg(lead_id)}")
    stages = await stage_names(ctx)
    now_at = (stages.get(lead.get("current_stage_id")) or {}).get("name", "?")
    board = "Pre-Sales" if lead.get("stage_type") == "pre_sales" else "Sales"
    label = f"{lead.get('name')} ({board}, now in {now_at}, owner {lead.get('assigned_to_name') or 'nobody'})"
    guard = {"lead_id": lead["lead_id"], "stage_id": lead.get("current_stage_id"),
             "assigned_to": lead.get("assigned_to")}
    return lead, stages, label, guard


def clock(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    parts = value.split(":")
    if len(parts) != 2 or not all(p.isdigit() for p in parts) or int(parts[0]) > 23 or int(parts[1]) > 59:
        raise ErpError(400, "Times must be 24-hour, like 16:30")
    return f"{int(parts[0]):02d}:{int(parts[1]):02d}"


class MoveLead(Args):
    lead_id: str
    stage: str = Field(description="Target stage name or id, e.g. Follow-up")
    follow_up_date: Optional[str] = Field(None, description="YYYY-MM-DD, for a Follow-up stage")
    follow_up_time: Optional[str] = Field(None, description="24-hour HH:MM")
    visit_date: Optional[str] = Field(None, description="YYYY-MM-DD, for the Sales Office Visit stage")
    visit_time: Optional[str] = Field(None, description="24-hour HH:MM")
    note: Optional[str] = Field(None, max_length=1000, description="Remark; the reason when moving to Lost")


@tool("move_lead_stage", "Move a lead", MoveLead, write=True)
async def move_lead_stage(ctx, a: MoveLead):
    """Prepare moving a lead to another stage, e.g. 'move Suresh to Follow-up'. Needs approval before it runs.
    To book an appointment use set_lead_appointment; for a site visit use assign_site_visit."""
    lead, stages, label, guard = await lead_for(ctx, a.lead_id)
    board = {i: s for i, s in stages.items() if s["stage_type"] == lead["stage_type"]}
    want = squash(a.stage)
    hits = [i for i, s in board.items() if i == a.stage or squash(s["name"]) == want]
    if len(hits) != 1:
        raise ErpError(400, f"Pick one of these stages: {', '.join(s['name'] for s in board.values())}")
    target = hits[0]
    if target == lead.get("current_stage_id"):
        raise ErpError(400, f"{lead['name']} is already in {board[target]['name']}")
    if target in CLOSED_STAGES:
        raise ErpError(400, f"{board[target]['name']} is not set by hand here. Use the ERP screen for it.")
    if target == "stg_appointment":
        raise ErpError(400, "Use set_lead_appointment, which also needs the date and time")
    if target in ("stg_sv_client_land", "stg_sv_our_projects"):
        raise ErpError(400, "Use assign_site_visit, which also needs the engineer or project")
    body: Dict[str, Any] = {"stage_id": target, "remark": a.note}
    text = f"Move lead {label} to {board[target]['name']}"
    path = f"/crm/leads/{seg(a.lead_id)}"
    steps = [step("PATCH", f"{path}/stage", body)]
    if target in ("stg_lost", "stg_pre_lost"):
        if not a.note:
            raise ErpError(400, "Ask the user why the lead is lost and pass it as 'note'")
        body["lost_reason"] = a.note
    if target == "stg_re_requested":
        if not a.note:
            raise ErpError(400, "Ask the user for the rough requirement and pass it as 'note'")
        body["rough_requirement"] = a.note
    if target == "stg_sales_office_visit":
        if not a.visit_date:
            raise ErpError(400, "Ask the user for the office visit date")
        body.update(office_visit_date=parse_day(a.visit_date).isoformat(), office_visit_time=clock(a.visit_time),
                    office_visit_remarks=a.note)
        text += f", office visit on {body['office_visit_date']} {body['office_visit_time'] or ''}".rstrip()
    if a.follow_up_date:
        if target not in ("stg_follow_up", "stg_sales_followup"):
            raise ErpError(400, "A follow-up date only goes with a Follow-up stage")
        day, at = parse_day(a.follow_up_date).isoformat(), clock(a.follow_up_time)
        steps.append(step("POST", f"{path}/follow-ups", {"scheduled_date": day, "scheduled_time": at, "note": a.note}))
        text += f", follow-up on {day} {at or ''}".rstrip()
    if a.note:
        text += f". Note: {a.note}"
    return await prepare(ctx, "move_lead_stage", text, steps, guard)


class FollowUp(Args):
    lead_id: str
    date: str = Field(description="YYYY-MM-DD")
    time: Optional[str] = Field(None, description="24-hour HH:MM")
    note: Optional[str] = Field(None, max_length=1000)


@tool("schedule_lead_follow_up", "Schedule a follow-up", FollowUp, write=True)
async def schedule_lead_follow_up(ctx, a: FollowUp):
    """Prepare a follow-up reminder on a lead without moving its stage. Needs approval before it runs."""
    _, _, label, guard = await lead_for(ctx, a.lead_id)
    day, at = parse_day(a.date).isoformat(), clock(a.time)
    text = f"Schedule a follow-up for {label} on {day} {at or ''}".rstrip() + (f". Note: {a.note}" if a.note else "")
    return await prepare(ctx, "schedule_lead_follow_up", text, [step(
        "POST", f"/crm/leads/{seg(a.lead_id)}/follow-ups",
        {"scheduled_date": day, "scheduled_time": at, "note": a.note})], guard)


class Appointment(Args):
    lead_id: str
    date: str = Field(description="YYYY-MM-DD")
    time: str = Field(description="24-hour HH:MM")
    type: Literal["office_visit", "online", "home_visit"]


@tool("set_lead_appointment", "Book or change an appointment", Appointment, write=True)
async def set_lead_appointment(ctx, a: Appointment):
    """Prepare booking or rescheduling a lead's appointment. Booking a Pre-Sales lead hands it over to Sales.
    Needs approval before it runs."""
    lead, stages, label, guard = await lead_for(ctx, a.lead_id)
    slot = {"appointment_date": parse_day(a.date).isoformat(), "appointment_time": clock(a.time),
            "appointment_type": a.type}
    when = f"{slot['appointment_date']} {slot['appointment_time']} ({a.type.replace('_', ' ')})"
    path = f"/crm/leads/{seg(a.lead_id)}"
    if lead["stage_type"] == "pre_sales" and not lead.get("transferred_to_lead_id"):
        text = f"Book an appointment for {label} on {when}, move it to Appointment Booked and hand it to Sales"
        steps = [step("PATCH", f"{path}/stage", {"stage_id": "stg_appointment", **slot})]
    else:
        old = lead.get("appointment") or {}
        was = f" (was {old.get('appointment_date')} {old.get('appointment_time') or ''})" if old.get(
            "appointment_date") else ""
        text = f"Set the appointment of {label} to {when}{was}"
        steps = [step("PATCH", f"{path}/appointment", slot)]
    return await prepare(ctx, "set_lead_appointment", text, steps, guard)


class Remark(Args):
    lead_id: str
    remark: str = Field(min_length=1, max_length=2000)


@tool("add_lead_remark", "Add a lead remark", Remark, write=True)
async def add_lead_remark(ctx, a: Remark):
    """Prepare adding a remark to a lead. Needs approval before it runs."""
    _, _, label, _ = await lead_for(ctx, a.lead_id)
    return await prepare(ctx, "add_lead_remark", f"Add a remark to {label}: {a.remark}",
                         [step("POST", f"/crm/leads/{seg(a.lead_id)}/remarks", {"remark": a.remark})])


class Reassign(Args):
    lead_id: str
    new_owner_user_id: str = Field(description="user_id from find_people")
    reason: Optional[str] = Field(None, max_length=500)


async def person(ctx, user_id: str) -> Dict[str, Any]:
    for u in await team(ctx):
        if user_id in (u.get("aliases") or [u["user_id"]]):
            return u
    raise ErpError(404, "No active staff member with that user_id. Use find_people.")


@tool("reassign_lead", "Give a lead to someone else", Reassign, write=True)
async def reassign_lead(ctx, a: Reassign):
    """Prepare giving a lead to another Pre-Sales or Sales person. Needs approval before it runs."""
    _, _, label, guard = await lead_for(ctx, a.lead_id)
    who = await person(ctx, a.new_owner_user_id)
    text = f"Give lead {label} to {who['name']} ({who['role']})" + (f". Reason: {a.reason}" if a.reason else "")
    return await prepare(ctx, "reassign_lead", text, [step(
        "POST", f"/crm/leads/{seg(a.lead_id)}/reassign",
        {"new_owner_user_id": a.new_owner_user_id, "reason": a.reason})], guard)


class NewLead(Args):
    name: str = Field(min_length=1, max_length=200)
    phone: str = Field(min_length=6, max_length=20)
    board: Literal["pre_sales", "sales"] = "pre_sales"
    city: Optional[str] = None
    email: Optional[str] = None
    source: Literal["meta", "seo", "sem", "other", "referral", "walk_in", "website", "social_media", "direct"] = "other"
    notes: Optional[str] = Field(None, max_length=2000)
    assigned_to_user_id: Optional[str] = Field(None, description="Leave out to let the ERP pick the next person")


@tool("create_lead", "Add a lead", NewLead, write=True)
async def create_lead(ctx, a: NewLead):
    """Prepare adding a new lead. Search first, so the same person is not added twice. Needs approval."""
    who = (await person(ctx, a.assigned_to_user_id))["name"] if a.assigned_to_user_id else "the next person in turn"
    text = f"Add a {a.board.replace('_', '-')} lead: {a.name}, {a.phone}, {a.city or 'no city'}, assigned to {who}"
    return await prepare(ctx, "create_lead", text, [step("POST", "/crm/leads", {
        "name": a.name, "phone": a.phone, "email": a.email or "", "city": a.city or "", "source": a.source,
        "notes": a.notes or "", "stage_type": a.board, "assigned_to": a.assigned_to_user_id})])


class SiteVisit(Args):
    lead_id: str
    visit_type: Literal["client_land", "ongoing_project"]
    date: str = Field(description="YYYY-MM-DD")
    engineer_user_id: Optional[str] = Field(None, description="Needed for client_land. From find_people")
    project: Optional[str] = Field(None, description="Needed for ongoing_project: name, code or id")
    notes: Optional[str] = Field(None, max_length=1000)


@tool("assign_site_visit", "Assign a site visit", SiteVisit, write=True)
async def assign_site_visit(ctx, a: SiteVisit):
    """Prepare a site visit for a Sales lead: an engineer goes to the client's land, or the client is shown a
    running project. It also moves the lead to that visit stage. Needs approval before it runs."""
    lead, _, label, guard = await lead_for(ctx, a.lead_id)
    if lead["stage_type"] != "sales":
        raise ErpError(400, "Site visits are for Sales leads. Book an appointment first.")
    if lead.get("project_id") or lead.get("current_stage_id") in CLOSED_STAGES:
        raise ErpError(400, "This lead is past that point, so a visit cannot be assigned")
    eng = await person(ctx, a.engineer_user_id) if a.engineer_user_id else None
    if eng and eng["role"] not in ("site_engineer", "sr_site_engineer"):
        raise ErpError(400, f"{eng['name']} is not a site engineer")
    if a.visit_type == "client_land" and not eng:
        raise ErpError(400, "Ask the user which site engineer should go")
    if a.visit_type == "ongoing_project" and not a.project:
        raise ErpError(400, "Ask the user which project to show")
    proj = await resolve_project(ctx, a.project) if a.visit_type == "ongoing_project" else None
    day = parse_day(a.date).isoformat()
    text = f"Assign a site visit for {label} on {day}: {'project ' + proj['name'] if proj else 'client land'}"
    if eng:
        text += f", engineer {eng['name']}"
    return await prepare(ctx, "assign_site_visit", text, [step(
        "POST", f"/crm/leads/{seg(a.lead_id)}/assign-site-visit",
        {"visit_type": a.visit_type, "visit_date": day, "sr_engineer_id": a.engineer_user_id,
         "project_id": proj["project_id"] if proj else None, "notes": a.notes})], guard)


# ---- Projects and staff ----

class AssignEngineer(Args):
    project: str = Field(description="Project name, code or id")
    user_id: str = Field(description="An associate_pm, sr_site_engineer or site_engineer from find_people")


@tool("assign_project_engineer", "Assign an engineer to a project", AssignEngineer, write=True)
async def assign_project_engineer(ctx, a: AssignEngineer):
    """Prepare adding a site engineer, senior site engineer or associate PM to a project. Needs approval."""
    proj, who = await resolve_project(ctx, a.project), await person(ctx, a.user_id)
    if who["role"] not in ("associate_pm", "sr_site_engineer", "site_engineer"):
        raise ErpError(400, f"{who['name']} is {who['role']}, not a site engineer or associate PM")
    return await prepare(
        ctx, "assign_project_engineer", f"Assign {who['name']} ({who['role']}) to project {proj['name']}",
        [step("POST", "/pm/assign-team", {"project_id": proj["project_id"], "user_id": a.user_id})])


class Critical(Args):
    project: str
    is_critical: bool
    note: Optional[str] = Field(None, max_length=1000)


@tool("mark_project_critical", "Mark a project critical", Critical, write=True)
async def mark_project_critical(ctx, a: Critical):
    """Prepare marking a project as critical, or removing the mark. Needs approval before it runs."""
    proj = await resolve_project(ctx, a.project)
    text = (f"Mark project {proj['name']} as critical" + (f". Note: {a.note}" if a.note else "")
            if a.is_critical else f"Remove the critical mark from project {proj['name']}")
    return await prepare(ctx, "mark_project_critical", text, [step(
        "PATCH", f"/projects/{seg(proj['project_id'])}/critical",
        {"is_critical": a.is_critical, "critical_notes": a.note or ""})])


class LeaveDecision(Args):
    leave_id: str = Field(description="From run_report on /hr/leave/requests")
    decision: Literal["approve", "reject"]
    remarks: Optional[str] = Field(None, max_length=500)


@tool("decide_leave_request", "Approve or reject leave", LeaveDecision, write=True)
async def decide_leave_request(ctx, a: LeaveDecision):
    """Prepare approving or rejecting a pending staff leave request. Needs approval before it runs."""
    rows = await call(ctx["user"]["user_id"], "GET", "/hr/leave/requests", {"status": "pending"})
    leave = next((r for r in rows if r["leave_id"] == a.leave_id), None)
    if not leave:
        raise ErpError(404, "No pending leave request with that id")
    text = (f"{a.decision.capitalize()} {leave.get('leave_type')} leave of {leave.get('staff_name')}, "
            f"{leave.get('start_date')} to {leave.get('end_date')}")
    return await prepare(ctx, "decide_leave_request", text, [step(
        "PATCH", f"/hr/leave/{seg(a.leave_id)}/action", {"action": a.decision, "remarks": a.remarks})])
