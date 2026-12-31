"""
ConstructionOS - Main Application Entry Point
All routes are in modular files under /routes/
Shared infrastructure is in /core/
"""
from fastapi import FastAPI, APIRouter, Request, Response, Depends
from fastapi.responses import FileResponse
from core.deps import get_current_user
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware
import os
import secrets
import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path

from security import SECURITY_HEADERS
from core.database import client

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# App setup
app = FastAPI(title="ConstructionOS API")

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(name)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)


# Security middleware
class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        for header, value in SECURITY_HEADERS.items():
            response.headers[header] = value
        # File downloads are previewed in an in-app <iframe>; DENY blocks that
        # even for same-origin, so relax to SAMEORIGIN for this route only.
        if request.url.path.startswith("/api/files/") and request.url.path.endswith("/download"):
            response.headers["X-Frame-Options"] = "SAMEORIGIN"
        return response


# CSRF Protection middleware
class CSRFMiddleware(BaseHTTPMiddleware):
    """CSRF protection for state-changing requests.
    Validates Origin/Referer header matches allowed origins for POST/PATCH/PUT/DELETE."""
    
    SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
    # Called by AI apps from their own servers. These never read the session
    # cookie (they need a bearer token, a code or a client secret), so there
    # is no signed-in browser to protect here.
    COOKIELESS_PATHS = {"/api/mcp", "/api/mcp-auth/token", "/api/mcp-auth/register", "/api/mcp-auth/revoke",
                        "/api/whatsapp/webhook"}  # Meta calls it server-to-server (HMAC-signed)
    
    async def dispatch(self, request: Request, call_next):
        if request.method in self.SAFE_METHODS or request.url.path in self.COOKIELESS_PATHS:
            return await call_next(request)
        
        origin = request.headers.get("origin", "")
        
        # Allow if no origin (same-origin / server-to-server)
        if not origin:
            return await call_next(request)
        
        allowed_origins = os.environ.get('CORS_ORIGINS', '').split(',')
        
        # Also allow the production domain
        production_origins = [
            "https://myhomeusb.com",
            "https://www.myhomeusb.com",
            "http://myhomeusb.com",
            "http://www.myhomeusb.com",
        ]
        allowed_origins = allowed_origins + production_origins
        # Check explicit origins
        is_allowed = any(origin.startswith(ao.strip()) for ao in allowed_origins if ao.strip())
        
        # Also allow Cloudflare preview cluster origins (cluster-N pattern)
        if not is_allowed and '.preview.emergentcf.cloud' in origin:
            app_name = allowed_origins[0].split('//')[1].split('.')[0] if allowed_origins else ''
            if app_name and app_name in origin:
                is_allowed = True
        
        if not is_allowed:
            logger.warning(f"CSRF: Blocked request from origin {origin}")
            return Response(content='{"detail":"CSRF validation failed"}', status_code=403,
                          media_type="application/json")
        
        return await call_next(request)


# Include modular routers
from routes.auth import router as auth_router
from routes.projects import router as projects_router
from routes.site_ops import router as site_ops_router
from routes.financial import router as financial_router
from routes.procurement import router as procurement_router
from routes.operations import router as operations_router
from routes.crm import router as crm_router
from routes.files import router as files_router
from routes.branding import router as branding_router
from routes.project_cost_control import router as project_cost_control_router
from routes.material_cc import router as material_cc_router
from routes.architect import router as architect_router
from routes.contractors import router as contractors_router
from routes.hr import router as hr_router
from routes.packages import router as packages_router
from routes.prospect import router as prospect_router
from routes.quote_links import router as quote_links_router
from routes.home_packages import router as home_packages_router
from routes.uploads import router as uploads_router
from routes.slots import router as slots_router
from routes.final_estimates import router as final_estimates_router
from routes.pre_construction import router as pre_construction_router
from routes.cashflow import router as cashflow_router
from routes.expense_split import router as expense_split_router
from routes.project_balance import router as project_balance_router
from routes.whatsapp import router as whatsapp_router
from mcp_connector.oauth import router as mcp_oauth_router
from mcp_connector.protocol import router as mcp_router
from mcp_connector.admin import router as mcp_admin_router

app.include_router(auth_router, prefix="/api")
app.include_router(projects_router, prefix="/api")
app.include_router(site_ops_router, prefix="/api")
app.include_router(financial_router, prefix="/api")
app.include_router(procurement_router, prefix="/api")
app.include_router(operations_router, prefix="/api")
app.include_router(crm_router, prefix="/api")
app.include_router(files_router, prefix="/api")
app.include_router(branding_router, prefix="/api")
app.include_router(project_cost_control_router, prefix="/api")
app.include_router(material_cc_router, prefix="/api")
app.include_router(architect_router, prefix="/api")
app.include_router(contractors_router, prefix="/api")
app.include_router(hr_router, prefix="/api")
app.include_router(packages_router, prefix="/api")
app.include_router(prospect_router, prefix="/api")
app.include_router(quote_links_router, prefix="/api")
app.include_router(home_packages_router, prefix="/api")
app.include_router(uploads_router, prefix="/api")
app.include_router(slots_router, prefix="/api")
app.include_router(final_estimates_router, prefix="/api")
app.include_router(pre_construction_router, prefix="/api")
app.include_router(cashflow_router, prefix="/api")
app.include_router(expense_split_router, prefix="/api")
app.include_router(project_balance_router, prefix="/api")
app.include_router(whatsapp_router, prefix="/api")
app.include_router(mcp_oauth_router, prefix="/api")
app.include_router(mcp_router, prefix="/api")
app.include_router(mcp_admin_router, prefix="/api")

from core.perf import RequestTimingMiddleware, start_monitoring, router as perf_router
from core.etag import ETagMiddleware
app.include_router(perf_router, prefix="/api")

@app.get("/api/reports/api-endpoints-pdf")
async def download_api_report_pdf(user=Depends(get_current_user)):
    pdf_path = Path(__file__).parent / "static" / "api_report.pdf"
    if not pdf_path.exists():
        return Response(content='{"detail":"PDF not found"}', status_code=404, media_type="application/json")
    return FileResponse(str(pdf_path), media_type="application/pdf", filename="API_Endpoints_Report.pdf")

from collections import defaultdict
import time as _time


# Global rate limiting middleware (100 requests/minute per IP)
class GlobalRateLimitMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, max_requests: int = 100, window_seconds: int = 60):
        super().__init__(app)
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self.requests = defaultdict(list)  # IP -> list of timestamps

    async def dispatch(self, request: Request, call_next):
        # Skip rate limiting for static files and health checks
        path = request.url.path
        if path.startswith("/static") or path == "/api/health":
            return await call_next(request)

        client_ip = request.client.host if request.client else "unknown"
        now = _time.time()

        # Clean old entries
        self.requests[client_ip] = [t for t in self.requests[client_ip] if now - t < self.window_seconds]

        if len(self.requests[client_ip]) >= self.max_requests:
            return Response(
                content='{"detail":"Rate limit exceeded. Please slow down."}',
                status_code=429,
                media_type="application/json"
            )

        self.requests[client_ip].append(now)
        return await call_next(request)


# Add security middleware
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(CSRFMiddleware)
# GlobalRateLimitMiddleware disabled per request — was causing false-positive
# 429s on legitimate dashboard usage (multiple parallel fetches on tab switch).
# The per-user RateLimiter in core/deps.py is also bypassed for the same reason.

# Aug 6 2026 — No response compression was enabled anywhere, so every API
# response (including the 2.56MB Cashbook payload) crossed the network at
# full size. JSON like this — many repeated field names/values — typically
# compresses 80-90%, so this is a broad, low-risk win across every endpoint
# in the app, not just the one page that surfaced it. minimum_size=1000
# skips compressing tiny responses where the overhead isn't worth it.
# Sep 16 2026 - compresslevel was defaulting to 9, the most expensive setting.
# Measured on an 8 MB cashbook payload: level 9 costs 0.46s of event-loop CPU
# for 3.95 MB, level 1 costs 0.19s for 4.10 MB - 2.4x cheaper for 3.8% more
# bytes. Because gzip runs synchronously on the single worker, that saved CPU
# is time the server can spend answering other requests (an unrelated login
# used to queue behind a finance screen compressing).
# Sep 30 2026 — ETagMiddleware is added first so it runs INSIDE gzip and hashes
# the plain JSON; an unchanged poll then skips gzip and the transfer entirely.
app.add_middleware(ETagMiddleware)
app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=1)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=os.environ.get('CORS_ORIGINS', 'https://crm-onboard-flow.preview.emergentagent.com').split(',') + [
        "https://myhomeusb.com",
        "https://www.myhomeusb.com",
        "http://myhomeusb.com",
        "http://www.myhomeusb.com",
    ] + [
        f"https://construction-crm-6.cluster-{i}.preview.emergentcf.cloud" for i in range(10)
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)
# Outermost, so a request's time includes every middleware (core/perf.py).
app.add_middleware(RequestTimingMiddleware)


SHEETS_DEFAULT_INTERVAL_HOURS = 1


def sheets_config_is_due(config: dict, now: datetime) -> bool:
    """Whether this auto-sync config is due to run at `now`.

    The scheduler ticks every 60s regardless (configs may have different
    intervals, so the loop itself must not sleep for any one of them). This
    decides, per config, whether that tick should do any Google work at all.

    Due when the config has never run, when its stored timestamp is missing or
    unparseable, or when interval_hours have elapsed since the last ATTEMPT.
    Stamping attempts rather than successes matters: a config whose sync keeps
    failing would otherwise stay permanently due and hammer the Google API
    every 60 seconds - the exact behaviour this is fixing. It still retries,
    just on its normal interval.

    A missing, non-numeric or non-positive interval_hours falls back to the
    same 1 hour the API model defaults to; 0 is not a meaningful schedule and
    must not be read as "every tick".
    """
    try:
        interval = float(config.get("interval_hours") or 0)
    except (TypeError, ValueError):
        interval = 0.0
    if interval <= 0:
        interval = SHEETS_DEFAULT_INTERVAL_HOURS

    raw = config.get("last_run_at")
    if not raw:
        return True  # never run under the scheduler - run now, then on interval
    try:
        last = datetime.fromisoformat(str(raw))
    except (TypeError, ValueError):
        return True  # unreadable timestamp must not wedge a config off forever
    if last.tzinfo is None:
        last = last.replace(tzinfo=timezone.utc)
    return (now - last).total_seconds() >= interval * 3600


@app.on_event("shutdown")
async def shutdown_db_client():
    client.close()


@app.on_event("startup")
async def startup_init():
    """Initialize services at startup"""
    try:
        await start_monitoring()
    except Exception as e:
        logger.warning(f"Performance monitor failed to start (non-fatal): {e}")

    try:
        from core.storage import init_storage
        init_storage()
    except Exception as e:
        logger.warning(f"Storage init failed (non-fatal): {e}")

    # ───── Critical performance indexes ─────
    # These are idempotent; MongoDB no-ops if the index already exists.
    # Each index is wrapped individually so a pre-existing conflict on one
    # doesn't abort creation of the rest.
    from core.database import db as startup_db

    async def _safe_index(coll, keys, **opts):
        try:
            await coll.create_index(keys, **opts)
        except Exception as ie:
            logger.debug(f"Index {keys} on {coll.name} skipped: {ie}")

    from mcp_connector.store import ensure_indexes as ensure_mcp_indexes
    await ensure_mcp_indexes()

    await _safe_index(startup_db.leads, [("stage_type", 1), ("current_stage_id", 1)])
    await _safe_index(startup_db.leads, [("stage_type", 1), ("assigned_to", 1)])
    await _safe_index(startup_db.leads, [("stage_type", 1), ("created_at", -1)])
    await _safe_index(startup_db.leads, [("lead_id", 1)], unique=True)
    await _safe_index(startup_db.leads, [("re_project_id", 1)])
    await _safe_index(startup_db.re_projects, [("status", 1)])
    await _safe_index(startup_db.re_projects, [("re_project_id", 1)], unique=True)
    await _safe_index(startup_db.re_projects, [("lead_id", 1)])
    await _safe_index(startup_db.material_expenses, [("status", 1), ("created_at", -1)])
    await _safe_index(startup_db.material_expenses, [("expense_id", 1)], unique=True)
    await _safe_index(startup_db.labour_expenses, [("status", 1), ("created_at", -1)])
    await _safe_index(startup_db.user_sessions, [("session_token", 1)])
    await _safe_index(startup_db.user_sessions, [("user_id", 1)])
    await _safe_index(startup_db.users, [("email", 1)])
    await _safe_index(startup_db.users, [("role", 1), ("is_active", 1)])
    # Per-minute login counters (core/login_limits.py) expire on their own.
    await _safe_index(startup_db.login_rate_limits, [("expires_at", 1)], expireAfterSeconds=0)
    # Sep 10 2026 — Settings > Admin Login History reads audit_logs filtered by
    # resource_type + action and sorted by timestamp. audit_logs only grows, and
    # the only index declarations for it live in seed_comprehensive.py, which
    # does not run against an existing database — so this query would collection
    # -scan and sort in memory. Additive and idempotent; changes no behaviour.
    await _safe_index(startup_db.audit_logs, [("resource_type", 1), ("action", 1), ("timestamp", -1)])
    await _safe_index(startup_db.audit_logs, [("user_id", 1), ("timestamp", -1)])
    await _safe_index(startup_db.cheques, [("cheque_type", 1), ("is_opened", 1), ("status", 1)])
    await _safe_index(startup_db.recorded_expenses, [("project_id", 1), ("created_at", -1)])
    await _safe_index(startup_db.income, [("status", 1), ("payment_mode", 1)])
    # Projects collection — heavy queries from Planning Board, CRE, Accountant.
    # These are the biggest perf wins for slow Planning Board loads.
    await _safe_index(startup_db.projects, [("project_id", 1)], unique=True)
    await _safe_index(startup_db.projects, [("planning_status", 1), ("is_archived", 1), ("is_deleted", 1)])
    await _safe_index(startup_db.projects, [("status", 1), ("sent_to_planning_at", 1)])
    await _safe_index(startup_db.projects, [("is_archived", 1), ("archived_at", -1)])
    await _safe_index(startup_db.projects, [("lead_id", 1)])
    await _safe_index(startup_db.projects, [("re_project_id", 1)])
    await _safe_index(startup_db.projects, [("created_at", -1)])
    await _safe_index(startup_db.projects, [("client_phone", 1)])
    # Notifications — user_id lookup on every page (header bell)
    await _safe_index(startup_db.notifications, [("user_id", 1), ("created_at", -1)])
    await _safe_index(startup_db.notifications, [("user_id", 1), ("read", 1)])
    # Material/Labour by project_id (used in delete-blocking + project detail)
    await _safe_index(startup_db.material_requests, [("project_id", 1), ("status", 1)])
    await _safe_index(startup_db.material_expenses, [("project_id", 1)])
    await _safe_index(startup_db.labour_expenses, [("project_id", 1)])
    # Income/Expenses by project_id (used in cashbook + safe-delete check)
    await _safe_index(startup_db.income, [("project_id", 1), ("created_at", -1)])
    await _safe_index(startup_db.expenses, [("project_id", 1), ("created_at", -1)])
    # Aug 6 2026 — /accountant/cashbook-filtered and /accountant/overview
    # query these collections by status + created_at with NO project_id
    # filter (the default "All Projects" view every page load starts on).
    # Every other status-filtered collection here already has a
    # {status, created_at} index except these four — recorded_expenses in
    # particular is the single busiest collection in the app, so an
    # unindexed query against it forces a full collection scan on every
    # Cashbook page load. Measured 25.7s (all-time) / 9.5s (6-day range)
    # before this fix; the 6-day case not scaling down with the date
    # range was the tell that this was a missing-index problem, not a
    # response-size problem.
    await _safe_index(startup_db.recorded_expenses, [("status", 1), ("created_at", -1)])
    await _safe_index(startup_db.income, [("status", 1), ("created_at", -1)])
    await _safe_index(startup_db.material_requests, [("status", 1), ("created_at", -1)])
    await _safe_index(startup_db.direct_expenses, [("status", 1), ("created_at", -1)])
    # Aug 6 2026 — The {status, created_at} indexes above barely moved the
    # needle (25.7s -> 23.3s). The actual query is a 3-branch $or on status
    # ($in [...], $exists:false, null) combined with .sort("created_at").
    # MongoDB generally can't use a compound {status, created_at} index to
    # avoid an in-memory sort across heterogeneous $or branches like that —
    # it needs an index on the sort field itself so it can scan in
    # already-sorted order and apply the (cheap, in-memory) status filter
    # per document as it goes, instead of collecting every match first and
    # sorting the whole result set. Plain single-field index, cheap to
    # maintain, directly targets what was actually slow.
    await _safe_index(startup_db.recorded_expenses, [("created_at", -1)])
    await _safe_index(startup_db.income, [("created_at", -1)])
    await _safe_index(startup_db.material_requests, [("created_at", -1)])
    await _safe_index(startup_db.direct_expenses, [("created_at", -1)])
    await _safe_index(startup_db.material_expenses, [("created_at", -1)])
    await _safe_index(startup_db.labour_expenses, [("created_at", -1)])

    # ── Sep 16 2026 — Primary-key indexes (the single biggest slowdown) ──────
    # Counted against the real query shapes in routes/: these exact lookups run
    # 105x (request_id), 56x (stage_id), 54x (work_order_id), 36x (cheque_id),
    # 31x (expense_id) in the code, and users.user_id runs on EVERY
    # authenticated request via get_current_user — yet none of them had an
    # index, so each one read the whole collection. Plain non-unique indexes:
    # create_index is a no-op when the index already exists, and non-unique
    # cannot fail on existing duplicate data.
    await _safe_index(startup_db.users, [("user_id", 1)])
    await _safe_index(startup_db.material_requests, [("request_id", 1)])
    await _safe_index(startup_db.recorded_expenses, [("expense_id", 1)])
    await _safe_index(startup_db.recorded_expenses, [("request_id", 1)])
    await _safe_index(startup_db.cheques, [("cheque_id", 1)])
    await _safe_index(startup_db.cheques, [("cheque_number", 1)])
    await _safe_index(startup_db.payment_stages, [("stage_id", 1)])
    # Sep 29 2026 — CRE Board > Payment Schedule self-heals stored
    # amount_received from income on every load:
    #   db.income.find({"payment_stage_id": {"$in": [...every stage...]}})
    # With no index on that field this scanned the whole income
    # collection each time, and in All Months the $in carries every
    # payment stage in the system.
    await _safe_index(startup_db.income, [("payment_stage_id", 1)])
    await _safe_index(startup_db.payment_stages, [("project_id", 1)])
    await _safe_index(startup_db.project_work_orders, [("work_order_id", 1)])
    await _safe_index(startup_db.project_work_orders, [("project_id", 1)])
    await _safe_index(startup_db.project_work_orders, [("stages.payment_requests.request_id", 1)])
    await _safe_index(startup_db.work_orders, [("work_order_id", 1)])
    await _safe_index(startup_db.labour_expenses, [("labour_expense_id", 1)])
    await _safe_index(startup_db.vendor_credit_ledger, [("ledger_id", 1)])
    await _safe_index(startup_db.google_sheets_tokens, [("user_id", 1)])
    await _safe_index(startup_db.sheets_auto_sync, [("user_id", 1)])
    await _safe_index(startup_db.connected_sheets, [("user_id", 1)])
    await _safe_index(startup_db.lead_stages, [("stage_type", 1), ("stage_id", 1)])
    # Every photo download and Procurement's receipt-proof lookup.
    await _safe_index(startup_db.files, [("file_id", 1)])
    await _safe_index(startup_db.material_receipts, [("request_id", 1), ("created_at", -1)])

    # Filters that scan today. material_inventory is the worst: the Planning
    # Inventory rollup runs one of these PER PROJECT, so an unindexed
    # collection is re-scanned ~59 times for a single page.
    await _safe_index(startup_db.material_inventory, [("project_id", 1), ("material_name", 1), ("date", 1)])
    await _safe_index(startup_db.material_inventory, [("project_id", 1), ("used", 1)])
    await _safe_index(startup_db.inventory_thresholds, [("project_id", 1)])
    await _safe_index(startup_db.suspense_entries, [("type", 1), ("vendor_name", 1)])
    await _safe_index(startup_db.suspense_entries, [("linked_expense_id", 1)])
    await _safe_index(startup_db.suspense_entries, [("linked_request_id", 1)])
    await _safe_index(startup_db.daily_labour_reports, [("project_id", 1), ("date", 1)])
    await _safe_index(startup_db.daily_labour_reports, [("work_order_id", 1), ("date", 1)])
    await _safe_index(startup_db.attendance, [("date", 1), ("staff_id", 1)])
    await _safe_index(startup_db.material_expenses, [("source_request_id", 1)])
    # Sep 16 2026 — Finance Board > Cashflow Engine. `cashflow_ledger` had no
    # index at all, so every read of it was a full collection scan: the two
    # summary aggregations, the Income/Expense ledger tabs (which also sorted
    # `created_at` in memory), and the idempotency check that runs on EVERY
    # income and expense approval.
    await _safe_index(startup_db.cashflow_ledger, [("source_id", 1), ("kind", 1)])
    await _safe_index(startup_db.cashflow_ledger, [("kind", 1), ("created_at", -1)])
    await _safe_index(startup_db.cashflow_ledger, [("project_id", 1), ("kind", 1)])
    await _safe_index(startup_db.project_carry_forwards, [("project_id", 1)])
    # Sep 16 2026 — expense_engine.fetch_expense_source_docs() reads these five
    # collections filtered by project_id and sorted by created_at. It is the
    # per-project unit behind Carry Forward, Project Wise and the cashbook, so
    # it runs once per project per page. recorded_expenses already had the
    # matching compound index; direct_expenses had NO project_id index at all
    # (a full collection scan on every call), and the other three could filter
    # on project_id but still had to sort created_at in memory.
    await _safe_index(startup_db.direct_expenses, [("project_id", 1), ("created_at", -1)])
    await _safe_index(startup_db.labour_expenses, [("project_id", 1), ("created_at", -1)])
    await _safe_index(startup_db.material_requests, [("project_id", 1), ("created_at", -1)])
    await _safe_index(startup_db.material_expenses, [("project_id", 1), ("created_at", -1)])
    # Aug 18 2026 — `_backfill_item_bills` (site_ops) resolves SE-uploaded
    # bills for legacy recorded_expenses rows via
    # `direct_expenses.find({"expense_id": {"$in": [...]}})`. It runs on the
    # Accountant approvals queue, /pm/recorded-expenses AND now on
    # /accountant/cashbook-filtered — the perf-critical endpoint tuned above.
    # Unindexed, that lookup is a full scan on every one of those page loads.
    await _safe_index(startup_db.direct_expenses, [("expense_id", 1)])
    # Aug 18 2026 — Partial cheque allocation. Every Pay & Settle dialog and
    # every cheque picker sums live allocations per cheque, and every delete
    # looks them up by expense, so both access paths are indexed.
    await _safe_index(startup_db.cheque_allocations, [("cheque_id", 1), ("status", 1)])
    await _safe_index(startup_db.cheque_allocations, [("expense_id", 1), ("status", 1)])
    logger.info("MongoDB indexes verified/created")

    # Sep 29 2026 — With `uvicorn --workers N` this startup hook runs in every
    # worker. The indexes above are idempotent, but the seeding/backfills below
    # check-then-insert and would race into duplicates, so only the background
    # leader (one worker, see core/leader.py) runs them.
    from core.leader import try_become_leader
    if try_become_leader():
        # Auto-seed demo users only in DEMO_MODE
        try:
            from core.database import db as startup_db
            from passlib.context import CryptContext
            from datetime import datetime, timezone

            demo_mode = os.environ.get("DEMO_MODE", "false").lower() == "true"
            pwd_ctx = CryptContext(schemes=["bcrypt"], deprecated="auto")
            existing = await startup_db.users.count_documents({})

            if existing == 0 and demo_mode:
                demo_password_hash = pwd_ctx.hash("Demo@1234")
                demo_users = [
                    {"user_id": "user_superadmin001", "email": "admin@constructionos.com", "name": "Rajesh Kumar", "role": "super_admin", "phone": "+91 9876543210"},
                    {"user_id": "user_gm001", "email": "gm@constructionos.com", "name": "Suresh Menon", "role": "general_manager", "phone": "+91 9876543220"},
                    {"user_id": "user_cre001", "email": "cre@constructionos.com", "name": "Anita Desai", "role": "cre", "phone": "+91 9876543221"},
                    {"user_id": "user_accountant001", "email": "accountant@constructionos.com", "name": "Priya Sharma", "role": "accountant", "phone": "+91 9876543211"},
                    {"user_id": "user_pm001", "email": "pm@constructionos.com", "name": "Rajesh PM", "role": "project_manager", "phone": "+91 9876543212"},
                    {"user_id": "user_planning001", "email": "planning@constructionos.com", "name": "Amit Patel", "role": "planning", "phone": "+91 9876543213"},
                    {"user_id": "user_procurement001", "email": "procurement@constructionos.com", "name": "Sneha Reddy", "role": "procurement", "phone": "+91 9876543214"},
                    {"user_id": "user_engineer001", "email": "engineer@constructionos.com", "name": "Vikram Singh", "role": "site_engineer", "phone": "+91 9876543215"},
                    {"user_id": "user_presales001", "email": "presales@constructionos.com", "name": "Kavitha Nair", "role": "pre_sales", "phone": "+91 9876543230"},
                    {"user_id": "user_sales001", "email": "sales@constructionos.com", "name": "Ravi Sales", "role": "sales", "phone": "+91 9876543231"},
                    {"user_id": "user_client001", "email": "raj@client.com", "name": "Mr. Raj", "role": "client", "phone": "+91 9876543216"},
                    {"user_id": "user_client002", "email": "mohan@client.com", "name": "Mr. Mohan", "role": "client", "phone": "+91 9876543217"},
                    {"user_id": "user_vendor001", "email": "vendor@balaji.com", "name": "Balaji Vendor", "role": "vendor", "phone": "+91 9876501234"},
                ]
                now = datetime.now(timezone.utc).isoformat()
                for u in demo_users:
                    u["password_hash"] = demo_password_hash
                    u["is_active"] = True
                    u["status"] = "active"
                    u["created_at"] = now
                await startup_db.users.insert_many(demo_users)
                logger.info(f"Auto-seeded {len(demo_users)} demo users (password: Demo@1234)")
            elif existing == 0 and not demo_mode:
                logger.info("No users found and DEMO_MODE is off. Awaiting first-time setup via /api/auth/initial-setup")
            else:
                logger.info(f"Database has {existing} users, skipping seed")

            # Production Super Admin is created via /setup page — no auto-seed needed

            # Ensure RNR stage exists in pre_sales
            rnr_exists = await startup_db.lead_stages.find_one({"$or": [{"stage_id": "stg_rnr"}, {"name": "RNR", "stage_type": "pre_sales"}]})
            if not rnr_exists:
                pre_sales_stages = await startup_db.lead_stages.count_documents({"stage_type": "pre_sales"})
                if pre_sales_stages > 0:
                    await startup_db.lead_stages.insert_one({
                        "stage_id": "stg_rnr", "name": "RNR", "stage_type": "pre_sales",
                        "order": 3, "color": "#ef4444", "is_final": False, "is_active": True,
                        "created_by": "system", "created_at": datetime.now(timezone.utc).isoformat()
                    })
                    logger.info("Added RNR stage to pre-sales pipeline")

            # Sales stage migration: rename/re-order/deactivate obsolete stages
            try:
                from routes.crm import get_default_sales_stages
                await get_default_sales_stages()
                logger.info("Sales stage migration completed")
            except Exception as e:
                logger.warning(f"Sales stage migration failed (non-fatal): {e}")

            # Oct 1 2026 — Pre-Sales follow-ups copied onto Sales leads before
            # transfers started closing them. Idempotent.
            try:
                from routes.crm import close_inherited_presales_followups
                closed = await close_inherited_presales_followups()
                if closed:
                    logger.info(f"Closed {closed} Pre-Sales follow-ups carried into Sales leads")
            except Exception as e:
                logger.warning(f"Closing carried-over Pre-Sales follow-ups failed (non-fatal): {e}")

            # Backfill `site_engineer_assignments` for projects that have legacy
            # `team.site_engineer / sr_site_engineer / associate_pm` set but no
            # corresponding active assignment doc. Required so SE dashboards (`my-projects`)
            # show projects assigned via /api/projects/{id}/team before this fix landed.
            try:
                backfill_count = 0
                SE_LIKE_ROLES = ("site_engineer", "sr_site_engineer", "associate_pm")
                cursor = startup_db.projects.find(
                    {"team": {"$type": "object"}, "is_deleted": {"$ne": True}},
                    {"_id": 0, "project_id": 1, "name": 1, "project_name": 1, "team": 1},
                )
                async for proj in cursor:
                    team = proj.get("team") or {}
                    project_id = proj.get("project_id")
                    project_name = proj.get("name") or proj.get("project_name") or project_id
                    if not project_id:
                        continue
                    for role in SE_LIKE_ROLES:
                        uid = team.get(role)
                        if not uid:
                            continue
                        has_assignment = await startup_db.site_engineer_assignments.find_one(
                            {"project_id": project_id, "user_id": uid, "is_active": True},
                            {"_id": 1},
                        )
                        if has_assignment:
                            continue
                        target_user = await startup_db.users.find_one(
                            {"user_id": uid}, {"_id": 0, "name": 1, "role": 1}
                        )
                        if not target_user:
                            continue
                        await startup_db.site_engineer_assignments.insert_one({
                            "assignment_id": f"sea_{uuid.uuid4().hex[:12]}",
                            "user_id": uid,
                            "user_name": target_user.get("name", ""),
                            "user_role": target_user.get("role", role),
                            "project_id": project_id,
                            "project_name": project_name,
                            "assigned_by": "system_backfill",
                            "assigned_by_name": "System Backfill",
                            "is_active": True,
                            "created_at": datetime.now(timezone.utc).isoformat(),
                        })
                        if role == "site_engineer":
                            await startup_db.projects.update_one(
                                {"project_id": project_id},
                                {"$set": {"assigned_se": uid, "assigned_se_name": target_user.get("name", "")}},
                            )
                        backfill_count += 1
                if backfill_count:
                    logger.info(f"Backfilled {backfill_count} site_engineer_assignments from project.team data")
            except Exception as e:
                logger.warning(f"SE assignment backfill failed (non-fatal): {e}")
        except Exception as e:
            logger.warning(f"Auto-seed failed (non-fatal): {e}")

    # Start background auto-sync for Google Sheets
    import asyncio
    import time

    # Aug 11 2026 — this loop used to call googleapiclient's SYNCHRONOUS
    # `.execute()` directly from inside an `async def`, which blocks the
    # entire single-worker event loop (confirmed via PM2 logs: a 401→
    # refresh cycle firing on almost every 60s tick, meaning every request
    # in flight at that moment stalled for the duration of that Google API
    # round-trip). Root cause of the 401-every-cycle: `Credentials` was
    # rebuilt from the DB-stored access_token on every single cycle with no
    # expiry check, and the token google-auth silently refreshed in-memory
    # was NEVER written back to `google_sheets_tokens` — so the next cycle
    # always reloaded the same already-stale token and had to refresh again.
    # `_sheets_client_cache` fixes that by reusing the same Credentials/
    # service objects across cycles (persisting the refresh the same way
    # `get_sheets_credentials` in routes/crm.py already does), only
    # rebuilding when the underlying refresh_token/client credentials on
    # file actually change.
    _sheets_sync_lock = asyncio.Lock()
    _sheets_client_cache = {}

    def _build_sheets_service(token_doc):
        """Sync (runs off the event loop via to_thread). Builds fresh
        Credentials + a Sheets service object — only called on a cache miss."""
        from google.oauth2.credentials import Credentials
        from googleapiclient.discovery import build
        creds = Credentials(
            token=token_doc.get("access_token"),
            refresh_token=token_doc.get("refresh_token"),
            token_uri="https://oauth2.googleapis.com/token",
            client_id=token_doc.get("client_id") or os.environ.get("GOOGLE_SHEETS_CLIENT_ID"),
            client_secret=token_doc.get("client_secret") or os.environ.get("GOOGLE_SHEETS_CLIENT_SECRET"),
        )
        service = build('sheets', 'v4', credentials=creds, cache_discovery=False)
        return creds, service

    def _sheets_meta(service, sid):
        return service.spreadsheets().get(spreadsheetId=sid).execute()

    def _sheets_values(service, sid, rng):
        return service.spreadsheets().values().get(spreadsheetId=sid, range=rng).execute()

    async def sheets_auto_sync_loop():
        """Background task: check connected sheets for new rows every 60 seconds"""
        from core.database import db as sync_db
        while True:
            try:
                await asyncio.sleep(60)  # Check every 1 minute for near-immediate sync
                # Every worker runs this loop, but only the background leader
                # syncs, or N workers would import each new row N times. Asking
                # each cycle lets a surviving worker take over if the leader dies.
                if not try_become_leader():
                    continue

                async with _sheets_sync_lock:
                    cycle_start = time.monotonic()
                    logger.info("Sheets auto-sync: cycle start")

                    # Get all auto-sync configs that are enabled
                    configs = await sync_db.sheets_auto_sync.find({"enabled": True}, {"_id": 0}).to_list(50)

                    now = datetime.now(timezone.utc)
                    due_count = 0
                    for config in configs:
                        user_id = config.get("user_id")
                        if not user_id:
                            continue

                        # Aug 29 2026 — Honour each config's interval_hours. This
                        # loop ignored it entirely and did the full Google round
                        # trip for every enabled config every 60 seconds, so an
                        # interval_hours=1 config was hitting the Sheets API ~60x
                        # more than configured (and forcing a token refresh each
                        # time). Checked BEFORE the connected_sheets lookup, the
                        # token load and any API call, so a config that is not due
                        # costs nothing beyond this comparison.
                        if not sheets_config_is_due(config, now):
                            continue
                        due_count += 1

                        # Stamp the attempt before doing the work. On success or
                        # failure this config is now not due for another interval,
                        # so a persistently failing sync retries on schedule
                        # instead of every 60 seconds.
                        await sync_db.sheets_auto_sync.update_one(
                            {"user_id": user_id},
                            {"$set": {"last_run_at": now.isoformat()}},
                        )

                        # Get connected sheets for this user
                        connected = await sync_db.connected_sheets.find({"user_id": user_id}, {"_id": 0}).to_list(50)
                        if not connected:
                            continue

                        # Get Google credentials
                        token_doc = await sync_db.google_sheets_tokens.find_one({"user_id": user_id}, {"_id": 0})
                        if not token_doc:
                            continue

                        try:
                            # Reuse the cached Credentials/service for this user unless
                            # the underlying refresh_token/client creds on file changed
                            # (e.g. a Super Admin reconnected/rotated credentials) —
                            # avoids rebuilding the service (and re-fetching the
                            # discovery doc) on every single cycle.
                            rt = token_doc.get("refresh_token")
                            cid = token_doc.get("client_id") or os.environ.get("GOOGLE_SHEETS_CLIENT_ID")
                            csecret = token_doc.get("client_secret") or os.environ.get("GOOGLE_SHEETS_CLIENT_SECRET")
                            cached = _sheets_client_cache.get(user_id)
                            if cached and cached["refresh_token"] == rt and cached["client_id"] == cid and cached["client_secret"] == csecret:
                                creds, service = cached["creds"], cached["service"]
                            else:
                                creds, service = await asyncio.to_thread(_build_sheets_service, token_doc)
                                cached = {"creds": creds, "service": service, "refresh_token": rt, "client_id": cid, "client_secret": csecret, "last_written_token": token_doc.get("access_token")}
                                _sheets_client_cache[user_id] = cached

                            for sheet_doc in connected:
                                sid = sheet_doc.get("spreadsheet_id")
                                tab_configs = list(sheet_doc.get("tab_configs", []))
                                old_row_counts = sheet_doc.get("tab_row_counts", {})
                                new_row_counts = {}
                                new_leads_total = 0
                                known_tab_names = {tc.get("tab_name") for tc in tab_configs}

                                # Discover new tabs
                                try:
                                    meta = await asyncio.to_thread(_sheets_meta, service, sid)
                                    all_sheet_tabs = [s["properties"]["title"] for s in meta.get("sheets", [])]
                                except:
                                    all_sheet_tabs = list(known_tab_names)

                                for tab_title in all_sheet_tabs:
                                    if tab_title not in known_tab_names:
                                        try:
                                            result = await asyncio.to_thread(_sheets_values, service, sid, f"'{tab_title}'!1:1")
                                            headers = result.get('values', [[]])[0]
                                            if not headers:
                                                continue
                                            auto_mapping = {}
                                            field_keywords = {
                                                "name": ["name", "client", "customer", "lead name", "full name", "client name"],
                                                "phone": ["phone", "mobile", "contact", "number", "cell", "tel"],
                                                "email": ["email", "mail", "e-mail"],
                                                "city": ["city", "location", "area", "place"],
                                                "budget": ["budget", "amount", "value", "price"],
                                                "notes": ["notes", "remarks", "comment", "description", "requirement"],
                                            }
                                            for col_idx, header in enumerate(headers):
                                                header_lower = header.strip().lower()
                                                col_letter = chr(65 + col_idx) if col_idx < 26 else chr(64 + col_idx // 26) + chr(65 + col_idx % 26)
                                                for field_name, keywords in field_keywords.items():
                                                    if any(kw in header_lower for kw in keywords):
                                                        if field_name not in auto_mapping.values():
                                                            auto_mapping[col_letter] = field_name
                                                        break
                                                else:
                                                    if header.strip():
                                                        auto_mapping[col_letter] = header.strip().lower().replace(" ", "_")
                                            if auto_mapping:
                                                tab_configs.append({"tab_name": tab_title, "column_mapping": auto_mapping, "auto_discovered": True})
                                                known_tab_names.add(tab_title)
                                                logger.info(f"Auto-sync: Discovered new tab '{tab_title}'")
                                        except:
                                            continue

                                for tc in tab_configs:
                                    tab_name = tc.get("tab_name")
                                    col_mapping = tc.get("column_mapping", {})
                                    old_count = old_row_counts.get(tab_name, 0)
                                    # Track phones already inserted in this auto-sync pass
                                    seen_phones_in_run: set[str] = set()

                                    try:
                                        result = await asyncio.to_thread(_sheets_values, service, sid, f"'{tab_name}'")
                                    except:
                                        new_row_counts[tab_name] = old_count
                                        continue

                                    values = result.get('values', [])
                                    if len(values) < 2:
                                        new_row_counts[tab_name] = 0
                                        continue

                                    all_data = values[1:]
                                    current_count = len(all_data)
                                    new_row_counts[tab_name] = current_count

                                    if current_count <= old_count:
                                        continue

                                    new_rows = all_data[old_count:]
                                    source_name = tab_name.lower().replace(" ", "_").replace("-", "_")

                                    for row in new_rows:
                                        lead_data = {
                                            "lead_id": f"lead_{uuid.uuid4().hex[:12]}",
                                            "source": source_name,
                                            "source_display": tab_name,
                                            "stage_type": "pre_sales",
                                            "current_stage_id": "stg_new_lead",
                                            "created_at": datetime.now(timezone.utc).isoformat(),
                                            "imported_from_sheet": sid,
                                            "auto_synced": True,
                                            "custom_fields": {}
                                        }

                                        for col_letter, field_name in col_mapping.items():
                                            if not field_name or field_name == '_skip':
                                                continue
                                            col_idx = ord(col_letter[0]) - 65
                                            if len(col_letter) > 1:
                                                col_idx = 26 + ord(col_letter[1]) - 65
                                            if col_idx < len(row):
                                                value = str(row[col_idx]).strip() if row[col_idx] else ""
                                                if field_name in ["name", "phone", "email", "city", "budget", "notes", "address", "state"]:
                                                    lead_data[field_name] = value
                                                else:
                                                    lead_data["custom_fields"][field_name] = value

                                        if not lead_data.get("name") and not lead_data.get("phone"):
                                            continue
                                        # Country-code-tolerant + in-batch dedup
                                        from routes.crm import normalize_phone, find_existing_lead_by_phone
                                        phone_raw = lead_data.get("phone") or ""
                                        phone_norm = normalize_phone(phone_raw)
                                        if phone_norm:
                                            if phone_norm in seen_phones_in_run:
                                                continue
                                            existing = await find_existing_lead_by_phone(sync_db, phone_raw)
                                            if existing:
                                                continue
                                            seen_phones_in_run.add(phone_norm)
                                            lead_data["phone_normalized"] = phone_norm

                                        # Auto-assign via round-robin
                                        from routes.crm import assign_lead_to_next_user
                                        rr_user_id = await assign_lead_to_next_user("pre_sales")
                                        if rr_user_id:
                                            rr_user = await sync_db.users.find_one({"user_id": rr_user_id}, {"_id": 0})
                                            lead_data["assigned_to"] = rr_user_id
                                            lead_data["assigned_to_name"] = rr_user.get("name") if rr_user else None

                                        await sync_db.leads.insert_one(lead_data)
                                        new_leads_total += 1

                                # Update row counts + tab_configs (with newly discovered tabs)
                                await sync_db.connected_sheets.update_one(
                                    {"spreadsheet_id": sid, "user_id": user_id},
                                    {"$set": {
                                        "tab_configs": tab_configs,
                                        "tab_row_counts": new_row_counts,
                                        "last_synced": datetime.now(timezone.utc).isoformat()
                                    }}
                                )

                                if new_leads_total > 0:
                                    logger.info(f"Auto-sync: {new_leads_total} new leads from sheet {sid}")

                            # Persist the token if google-auth silently refreshed it during
                            # any of the .execute() calls above — this is the fix for the
                            # every-cycle 401: without this, the next cycle reloads the same
                            # now-stale access_token from the DB and has to refresh again.
                            if creds.token and creds.token != cached.get("last_written_token"):
                                await sync_db.google_sheets_tokens.update_one(
                                    {"user_id": user_id},
                                    {"$set": {
                                        "access_token": creds.token,
                                        "expires_at": creds.expiry.isoformat() if creds.expiry else None,
                                        "updated_at": datetime.now(timezone.utc).isoformat(),
                                    }},
                                )
                                cached["last_written_token"] = creds.token
                                logger.info(f"Sheets auto-sync: refreshed & persisted token for user {user_id}")
                        except Exception as e:
                            logger.warning(f"Auto-sync error for user {user_id}: {e}")
                            # A bad cached client (e.g. revoked token) shouldn't keep
                            # failing every cycle — drop it so the next cycle rebuilds.
                            _sheets_client_cache.pop(user_id, None)

                    duration = time.monotonic() - cycle_start
                    logger.info(
                        f"Sheets auto-sync: cycle end, duration={duration:.2f}s, "
                        f"configs={len(configs)}, due={due_count}"
                    )
            except Exception as e:
                logger.warning(f"Auto-sync loop error: {e}")

    asyncio.create_task(sheets_auto_sync_loop())
    logger.info("Background Google Sheets auto-sync started (1-min interval)")

    # Sep 15 2026 — Client priority funnel: a P1/P2 nobody re-confirms drops one
    # level after PRIORITY_DECAY_DAYS. Every 6 hours is plenty for a day-granular
    # rule; the function is idempotent and guarded against concurrent edits.
    async def priority_decay_loop():
        from routes.crm import decay_client_priorities
        await asyncio.sleep(120)
        while True:
            if try_become_leader():  # background leader only, as for the Sheets sync
                try:
                    result = await decay_client_priorities()
                    if result.get("lowered") or result.get("clocks_started"):
                        logger.info(f"Priority decay: {result}")
                except Exception as e:
                    logger.warning(f"Priority decay loop error: {e}")
            await asyncio.sleep(6 * 3600)

    asyncio.create_task(priority_decay_loop())
