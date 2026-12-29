"""MCP connector, end to end: OAuth sign-in, reports, approvals, limits.

Needs a throwaway MongoDB, never the real one. It creates and drops its own
database there; without the variable the tests are skipped.

    MCP_TEST_MONGO=mongodb://127.0.0.1:27099 python -m pytest tests/test_mcp_connector.py -q
"""
import asyncio
import base64
import hashlib
import json
import os
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

TEST_MONGO = os.environ.get("MCP_TEST_MONGO")
if not TEST_MONGO:
    pytest.skip("MCP_TEST_MONGO is not set", allow_module_level=True)

os.environ["MONGO_URL"] = TEST_MONGO
os.environ["DB_NAME"] = f"mcp_test_{uuid.uuid4().hex[:8]}"
os.environ["MCP_PUBLIC_URL"] = "https://myhomeusb.com"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402

LOOP = asyncio.new_event_loop()
asyncio.set_event_loop(LOOP)

from core.database import client as mongo, db  # noqa: E402
from mcp_connector import store  # noqa: E402
from mcp_connector.erp import clean  # noqa: E402
from mcp_connector.oauth import redirect_matches, valid_redirect  # noqa: E402
from server import app  # noqa: E402

ORIGIN = {"origin": "https://myhomeusb.com"}
CALLBACK = "https://claude.ai/api/mcp/auth_callback"
VERIFIER = "v" * 60
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()
TODAY = datetime.now(timezone(timedelta(hours=5, minutes=30))).date().isoformat()


def run(coro):
    return LOOP.run_until_complete(coro)


def http(method, path, **kw):
    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://myhomeusb.com") as c:
            return await c.request(method, path, **kw)
    return run(go())


def as_user(uid):
    return {"cookie": f"session_token=session-{uid}"}


def rpc(token, method, params=None, headers=None):
    return http("POST", "/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
                headers={"authorization": f"Bearer {token}", **(headers or {})})


def use(token, name, **args):
    """-> (is_error, data or message)"""
    r = rpc(token, "tools/call", {"name": name, "arguments": args}).json()["result"]
    text = r["content"][0]["text"]
    try:
        return r["isError"], json.loads(text)
    except ValueError:
        return r["isError"], text


async def seed():
    now = datetime.now(timezone.utc)
    users = [("admin", "Admin", "super_admin"), ("sales1", "Priya", "sales"), ("pre1", "Kumar", "pre_sales"),
             ("se1", "Ravi", "site_engineer"), ("se2", "Mani", "site_engineer"), ("sse1", "Selvam", "sr_site_engineer")]
    for uid, name, role in users:
        await db.users.insert_one({"user_id": uid, "name": name, "role": role, "email": f"{uid}@example.com",
                                   "is_active": True, "created_at": now.isoformat(), "password_hash": "x"})
        await db.user_sessions.insert_one({"user_id": uid, "session_token": f"session-{uid}",
                                           "expires_at": (now + timedelta(hours=5)).isoformat()})
    base = {"source": "meta", "created_at": now, "stage_history": [], "follow_ups": [], "phone": "9000000001"}
    await db.leads.insert_many([
        {**base, "lead_id": "L1", "name": "Suresh", "stage_type": "pre_sales", "current_stage_id": "stg_new_lead",
         "assigned_to": "pre1", "assigned_to_name": "Kumar"},
        {**base, "lead_id": "L2", "name": "Suresh (Plot)", "stage_type": "sales", "current_stage_id": "stg_new_appt",
         "assigned_to": "sales1", "assigned_to_name": "Priya"},
        {**base, "lead_id": "L3", "name": "Geetha", "stage_type": "pre_sales", "current_stage_id": "stg_new_lead",
         "assigned_to": "pre1", "assigned_to_name": "Kumar"}])
    await db.projects.insert_many([
        {"project_id": "P1", "name": "Green Villa", "client_name": "Arun", "planning_status": "active",
         "total_value": 5000000, "status": "active", "created_at": now.isoformat()},
        {"project_id": "P2", "name": "Lake House", "planning_status": "delivered", "created_at": now.isoformat()},
        {"project_id": "P3", "name": "Gone", "planning_status": "active", "is_deleted": True}])
    await db.recorded_expenses.insert_one({"expense_id": "E1", "project_id": "P1", "amount": 1500,
                                           "status": "approved", "category": "other", "created_at": now.isoformat()})
    await db.income.insert_one({"income_id": "I1", "project_id": "P1", "amount": 9000, "status": "approved",
                                "created_at": now.isoformat()})
    await db.se_attendance.insert_one({"user_id": "se1", "user_name": "Ravi", "date": TODAY, "total_hours": 0,
                                       "entries": [{"project_id": "P1", "project_name": "Green Villa",
                                                    "login_time": "04:00", "logout_time": None}]})
    await db.staff.insert_one({"staff_id": "S1", "name": "Office One", "status": "active", "department": "HR"})
    await db.audit_logs.insert_many([
        {"resource_type": "auth", "action": "login", "success": True, "user_id": u, "timestamp": now.isoformat()}
        for u in ("se1", "se1", "admin")])


@pytest.fixture(scope="module", autouse=True)
def database():
    run(seed())
    run(store.ensure_indexes())
    run(store.save_settings({"enabled": True}, "admin"))
    yield
    run(mongo.drop_database(os.environ["DB_NAME"]))


@pytest.fixture(autouse=True)
def fresh_state():
    run(db.mcp_rate.delete_many({}))
    run(store.save_settings(dict(store.DEFAULT_SETTINGS, enabled=True), "admin"))


def register(**extra):
    return http("POST", "/api/mcp-auth/register", json={
        "client_name": "Claude", "redirect_uris": [CALLBACK], "token_endpoint_auth_method": "none", **extra})


def start(client_id, **extra):
    r = http("GET", "/api/mcp-auth/authorize", params={
        "client_id": client_id, "redirect_uri": CALLBACK, "response_type": "code", "state": "xyz",
        "code_challenge": CHALLENGE, "code_challenge_method": "S256",
        "resource": "https://myhomeusb.com/api/mcp", **extra})
    return r


def sign_in(uid="admin", allow_actions=True):
    cid = register().json()["client_id"]
    rid = parse_qs(urlsplit(start(cid).headers["location"]).query)["request_id"][0]
    r = http("POST", f"/api/mcp-auth/requests/{rid}/decision", headers={**as_user(uid), **ORIGIN},
             json={"approve": True, "allow_actions": allow_actions})
    assert r.status_code == 200, r.text
    back = parse_qs(urlsplit(r.json()["redirect_url"]).query)
    assert back["state"] == ["xyz"]
    return cid, back["code"][0]


def swap(cid, code, verifier=VERIFIER, **extra):
    return http("POST", "/api/mcp-auth/token", data={
        "grant_type": "authorization_code", "client_id": cid, "code": code, "redirect_uri": CALLBACK,
        "code_verifier": verifier, **extra})


def connect(uid="admin", allow_actions=True):
    return swap(*sign_in(uid, allow_actions)).json()["access_token"]


# ---- OAuth ----

def test_unauthenticated_call_points_to_sign_in():
    r = http("POST", "/api/mcp", json={})
    assert r.status_code == 401
    assert "/.well-known/oauth-protected-resource/api/mcp" in r.headers["www-authenticate"]
    assert http("GET", "/api/mcp").status_code == 401
    # An ERP login session is not a connector token.
    assert rpc("session-admin", "ping").status_code == 401


def test_discovery():
    a = http("GET", "/api/mcp-auth/wk/authorization-server").json()
    assert a["issuer"] == "https://myhomeusb.com" and a["code_challenge_methods_supported"] == ["S256"]
    p = http("GET", "/api/mcp-auth/wk/protected-resource/api/mcp").json()
    assert p["resource"] == "https://myhomeusb.com/api/mcp"


def test_code_works_once_and_needs_pkce():
    cid, code = sign_in()
    assert swap(cid, code, verifier="wrong").status_code == 400
    assert swap(cid, code).status_code == 400  # burnt by the failed try
    cid, code = sign_in()
    r = swap(cid, code)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert swap(cid, code).status_code == 400
    assert "error=invalid_request" in start(cid, code_challenge="").headers["location"]


def test_unknown_sites_cannot_register_or_receive_a_code():
    assert register(redirect_uris=["https://evil.example/cb"]).status_code == 400
    cid = register().json()["client_id"]
    r = start(cid, redirect_uri="https://evil.example/cb")
    assert r.status_code == 400 and "location" not in r.headers


def test_registration_is_rate_limited():
    codes = [register().status_code for _ in range(45)]  # may straddle two one-minute windows
    assert codes[0] == 201 and 429 in codes


@pytest.mark.parametrize("uri", [
    "https://claude.ai.evil.com/cb", "https://claude.ai@evil.com/cb", "http://claude.ai/cb",
    "javascript:alert(1)", "https://claude.ai/cb#x", "https://evil.com\\@claude.ai/cb"])
def test_bad_redirects(uri):
    assert not valid_redirect(uri, True)


def test_loopback_port_may_differ():
    assert redirect_matches("http://127.0.0.1:5123/cb", ["http://127.0.0.1/cb"])
    assert not redirect_matches("http://127.0.0.1:5123/other", ["http://127.0.0.1/cb"])


def test_consent_needs_the_erp_page_and_an_allowed_role():
    cid = register().json()["client_id"]
    rid = parse_qs(urlsplit(start(cid).headers["location"]).query)["request_id"][0]
    url, body = f"/api/mcp-auth/requests/{rid}/decision", {"approve": True}
    assert http("POST", url, json=body, headers=ORIGIN).status_code == 401
    for origin in ({}, {"origin": "https://myhomeusb.com.evil.com"}):
        assert http("POST", url, json=body, headers={**as_user("admin"), **origin}).status_code == 403
    assert http("POST", url, json=body, headers={**as_user("sales1"), **ORIGIN}).status_code == 403
    denied = http("POST", url, json={"approve": False}, headers={**as_user("admin"), **ORIGIN}).json()
    assert "error=access_denied" in denied["redirect_url"]


def test_refresh_rotates_and_a_replay_disconnects():
    cid, code = sign_in()
    first = swap(cid, code).json()

    def refresh(token):
        return http("POST", "/api/mcp-auth/token", data={
            "grant_type": "refresh_token", "client_id": cid, "refresh_token": token})
    second = refresh(first["refresh_token"]).json()
    assert rpc(second["access_token"], "ping").status_code == 200
    run(db.mcp_tokens.update_one({"hash": store.sha(first["refresh_token"])},
                                 {"$set": {"used_at": store.now() - timedelta(minutes=10)}}))
    assert refresh(first["refresh_token"]).status_code == 400
    assert rpc(second["access_token"], "ping").status_code == 401


def test_manual_client_needs_its_secret():
    r = http("POST", "/api/mcp-admin/clients", headers={**as_user("admin"), **ORIGIN},
             json={"name": "Gemini", "redirect_uri": "https://example.com/cb"}).json()
    body = {"grant_type": "refresh_token", "client_id": r["client_id"], "refresh_token": "x"}
    assert http("POST", "/api/mcp-auth/token", data=body).status_code == 401
    assert http("POST", "/api/mcp-auth/token", data={**body, "client_secret": r["client_secret"]}).status_code == 400


def test_nothing_secret_is_stored_in_plain_text():
    cid, code = sign_in()
    raw = swap(cid, code).json()

    async def dump():
        return str([[d async for d in db[c].find()] for c in await db.list_collection_names() if c.startswith("mcp_")])
    text = run(dump())
    assert raw["access_token"] not in text and raw["refresh_token"] not in text and code not in text


# ---- Switches take effect at once ----

def test_switching_off_role_change_and_disconnect_stop_access():
    t = connect()
    run(store.save_settings({"enabled": False}, "admin"))
    assert rpc(t, "ping").status_code == 401
    run(store.save_settings({"enabled": True}, "admin"))
    assert rpc(t, "ping").status_code == 200
    run(db.users.update_one({"user_id": "admin"}, {"$set": {"is_active": False}}))
    assert rpc(t, "ping").status_code == 401
    run(db.users.update_one({"user_id": "admin"}, {"$set": {"is_active": True}}))
    conns = http("GET", "/api/mcp-admin/overview", headers=as_user("admin")).json()["connections"]
    http("DELETE", f"/api/mcp-admin/connections/{conns[0]['connection_id']}", headers={**as_user("admin"), **ORIGIN})
    assert rpc(t, "ping").status_code == 401


def test_admin_pages_are_super_admin_only():
    assert http("GET", "/api/mcp-admin/overview", headers=as_user("sales1")).status_code == 403
    assert http("GET", "/api/mcp-admin/overview").status_code == 401


def test_generated_token():
    r = http("POST", "/api/mcp-admin/tokens", headers={**as_user("admin"), **ORIGIN}, json={"name": "cli"}).json()
    names = {t["name"] for t in rpc(r["generated_value"], "tools/list").json()["result"]["tools"]}
    assert "search_leads" in names and "move_lead_stage" not in names
    assert use(r["generated_value"], "add_lead_remark", lead_id="L3", remark="x")[0]


# ---- Protocol ----

def test_protocol():
    t = connect()
    r = rpc(t, "initialize", {"protocolVersion": "2025-06-18"}, headers={"origin": "https://chatgpt.com"}).json()
    assert r["result"]["protocolVersion"] == "2025-06-18"
    n = http("POST", "/api/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
             headers={"authorization": f"Bearer {t}"})
    assert n.status_code == 202 and not n.content
    assert rpc(t, "nope").json()["error"]["code"] == -32601
    assert rpc(t, "tools/call", {"name": "nope"}).json()["error"]["code"] == -32602
    assert use(t, "get_lead")[0] and use(t, "get_lead", lead_id="L1", extra=1)[0]


# ---- Questions ----

def test_attendance_and_logins():
    t = connect()
    err, r = use(t, "attendance_report", date=TODAY)
    se = r["site_engineers"]
    assert not err and (se["total"], se["came"], se["not_logged_in_names"]) == (3, 1, ["Mani", "Selvam"])
    assert se["logins"][0]["sites"][0]["in"] == "09:30"
    assert r["office_staff"]["summary"]["total"] == 1
    r = use(t, "login_report", date=TODAY)[1]
    assert (r["people_logged_in"], r["total_logins"]) == (2, 3)


def test_projects_and_cost():
    t = connect()
    r = use(t, "list_projects", status="active")[1]
    assert r["matching"] == 1 and r["all_projects_by_status"] == {"active": 1, "completed": 1}
    r = use(t, "project_cost", project="green")[1]
    assert (r["spent"]["total"], r["received_from_client"]) == (1500, 9000)
    assert use(t, "project_cost", project="e")[0]  # two match: ask, do not guess


def test_lead_search():
    r = use(connect(), "search_leads", query="suresh")[1]
    assert r["total"] == 2 and {x["lead_id"] for x in r["leads"]} == {"L1", "L2"}


def test_role_limits_follow_the_user():
    run(store.save_settings({"allowed_roles": ["super_admin", "sales"]}, "admin"))
    t = connect("sales1")
    r = use(t, "search_leads")[1]
    assert {x["lead_id"] for x in r["leads"]} == {"L2"} and r["not_visible_to_you"] == ["pre_sales"]
    assert use(t, "get_lead", lead_id="L1")[0]
    assert use(t, "project_cost", project="green")[0]
    assert use(t, "login_report")[0]


def test_reports():
    t = connect()
    found = use(t, "find_report", topic="income")[1]["reports"]
    assert any(r["path"] == "/income" for r in found)
    r = use(t, "run_report", path="/users", group_by="role")[1]
    assert r["total_rows"] == 6 and r["groups"]["site_engineer"]["count"] == 2
    assert "password_hash" not in str(use(t, "run_report", path="/users"))


@pytest.mark.parametrize("path", [
    "/auth/me", "/mcp-admin/overview", "/sheets/credentials", "/users/../auth/me", "/users/%2e%2e/auth/me",
    "/users?x=1", "/security/audit-logs", "/admin/mr-inspect", "/files", "//evil.com/x", "/hr/settings"])
def test_blocked_reports(path):
    assert use(connect(), "run_report", path=path)[0]


def test_ids_cannot_reach_other_routes():
    assert use(connect(), "get_lead", lead_id="../../auth/me")[0]


def test_clean():
    got = clean({"name": "a", "totp_secret": 1, "bank": {"account_number": "1", "ifsc": "x", "bank_name": "b"},
                 "photo": "data:image/png;base64,AAA", "pincode": "600001", "aadhaar_no": 1, "company": "c"})
    assert got == {"name": "a", "bank": {"bank_name": "b"}, "photo": "[file omitted]", "pincode": "600001",
                   "company": "c"}


# ---- Changes need approval ----

def lead(lid):
    return run(db.leads.find_one({"lead_id": lid}))


def test_move_to_follow_up_changes_nothing_until_confirmed():
    t = connect()
    err, a = use(t, "move_lead_stage", lead_id="L1", stage="follow up", follow_up_date="2030-01-05",
                 follow_up_time="9:30", note="call")
    assert not err and a["status"] == "approval_needed" and "Suresh" in a["summary"]
    assert lead("L1")["current_stage_id"] == "stg_new_lead"
    assert use(connect(), "confirm_action", action_id=a["action_id"])[0]  # another connection's action
    assert use(t, "confirm_action", action_id=a["action_id"])[1]["status"] == "done"
    now = lead("L1")
    assert now["current_stage_id"] == "stg_follow_up" and now["follow_ups"][0]["scheduled_time"] == "09:30"
    use(t, "confirm_action", action_id=a["action_id"])
    assert len(lead("L1")["follow_ups"]) == 1  # a second yes does not run it again


def test_booking_hands_the_lead_to_sales():
    t = connect()
    a = use(t, "set_lead_appointment", lead_id="L3", date="2030-01-06", time="16:00", type="office_visit")[1]
    assert use(t, "confirm_action", action_id=a["action_id"])[1]["status"] == "done"
    assert lead("L3")["transferred_to_lead_id"]
    a = use(t, "set_lead_appointment", lead_id="L3", date="2030-01-07", time="17:00", type="online")[1]
    assert "was 2030-01-06" in a["summary"]
    use(t, "confirm_action", action_id=a["action_id"])
    assert lead(lead("L3")["transferred_to_lead_id"])["appointment_time"] == "17:00"


def test_stale_cancelled_and_expired_actions_do_not_run():
    t = connect()

    def ask():
        return use(t, "move_lead_stage", lead_id="L2", stage="RNR")[1]["action_id"]
    a = ask()
    run(db.leads.update_one({"lead_id": "L2"}, {"$set": {"assigned_to": "admin"}}))
    err, text = use(t, "confirm_action", action_id=a)
    assert err and "Someone changed" in text
    run(db.leads.update_one({"lead_id": "L2"}, {"$set": {"assigned_to": "sales1"}}))
    a = ask()
    use(t, "cancel_action", action_id=a)
    assert use(t, "confirm_action", action_id=a)[1]["status"] == "cancelled"
    a = ask()
    run(db.mcp_actions.update_one({"action_id": a}, {"$set": {"expires_at": store.now() - timedelta(seconds=1)}}))
    assert use(t, "confirm_action", action_id=a)[1]["status"] == "expired"
    assert lead("L2")["current_stage_id"] == "stg_new_appt"


def test_erp_mode_needs_the_button_in_settings():
    t = connect()
    a = use(t, "assign_project_engineer", project="Green Villa", user_id="se2")[1]["action_id"]
    # Switching to the strict mode also covers actions already prepared.
    run(store.save_settings({"approval_mode": "erp"}, "admin"))
    assert use(t, "confirm_action", action_id=a)[1]["status"] == "waiting_for_erp_approval"
    b = use(t, "assign_project_engineer", project="Green Villa", user_id="se2")[1]["action_id"]
    assert run(db.site_engineer_assignments.count_documents({})) == 0
    url = f"/api/mcp-admin/actions/{b}/approve"
    assert http("POST", url, headers={**as_user("se2"), **ORIGIN}).status_code == 403
    pending = http("GET", "/api/mcp-admin/overview", headers=as_user("admin")).json()["pending_actions"]
    assert [p["action_id"] for p in pending] == [b]
    assert http("POST", url, headers={**as_user("admin"), **ORIGIN}).status_code == 200
    assert run(db.site_engineer_assignments.count_documents({"user_id": "se2"})) == 1
    assert http("POST", url, headers={**as_user("admin"), **ORIGIN}).status_code == 404


def test_turning_changes_off_blocks_prepared_actions():
    t = connect()
    a = use(t, "add_lead_remark", lead_id="L2", remark="hello")[1]["action_id"]
    run(store.save_settings({"allow_actions": False}, "admin"))
    assert use(t, "confirm_action", action_id=a)[0]
    assert not lead("L2").get("remarks")


def test_payment_stages_are_refused():
    assert use(connect(), "move_lead_stage", lead_id="L2", stage="Deal Close")[0]
