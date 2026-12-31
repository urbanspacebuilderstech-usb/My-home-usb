"""
WhatsApp (Meta WhatsApp Cloud API) — Settings > WhatsApp Setup

Ported from DrawleadOS (Campaigns > Setup) and adapted to this ERP: the
Super Admin saves the Cloud API credentials, tests the connection, checks the
saved token, finds the right WABA ID, and syncs / writes / edits message
templates. Meta's webhook (delivery ticks + incoming replies) lands on
/api/whatsapp/webhook and is matched to Sales / Pre-Sales leads by phone.

Meta only lets a business START a conversation with a pre-approved template,
so the Sales flow sends templates; {{name}}, {{city}}… in a template written
here are stored as Meta's {{1}}, {{2}}… plus a variable_map saying which lead
field fills each one.

Collections:
  wa_settings          one doc {"key": "default"} — Cloud API credentials
  wa_templates         synced copy of the WABA's message templates
  wa_template_images   header images uploaded for templates
  wa_messages          every inbound/outbound WhatsApp message

Credentials can also come from env vars (WHATSAPP_ACCESS_TOKEN,
WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WABA_ID, WHATSAPP_VERIFY_TOKEN,
WHATSAPP_APP_SECRET, WHATSAPP_APP_ID); a value saved from Setup wins.
"""
import hashlib
import hmac
import io
import json
import logging
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel
from pymongo.errors import DuplicateKeyError

from core.database import db
from core.deps import create_audit_log, create_notification, get_current_user
from core.models import User, UserRole

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/whatsapp", tags=["whatsapp"])

DEFAULT_API_VERSION = "v21.0"
DEFAULT_TIMEZONE = "Asia/Kolkata"
WEBHOOK_PATH = "/api/whatsapp/webhook"

# Friendly tokens accepted when writing a template here -> the lead field
# that fills it when the Sales flow sends the template.
TOKEN_SOURCES = {
    "name": "name", "client": "name", "client_name": "name", "customer": "name",
    "phone": "phone", "phone_number": "phone",
    "city": "city", "location": "city",
    "sales_person": "sales_person", "executive": "sales_person",
    "company": "company_name", "company_name": "company_name",
    "package": "package_name", "package_name": "package_name",
}
SAMPLE_VALUES = {
    "name": "Ravi Kumar", "phone": "+919876543210", "city": "Chennai",
    "sales_person": "Arun", "company_name": "Urban Space Builders",
    "package_name": "Premium Home Package", "custom": "sample",
}

# Meta error codes worth explaining in plain words.
_META_ERRORS = {
    131026: "Not deliverable — the number may not be on WhatsApp.",
    131047: "More than 24 hours since the client's last message — send a template instead.",
    131049: "Meta held this marketing message back (per-user marketing limit). Try again in a few days.",
    132001: "Template not found for this language — sync templates and check it's approved.",
    132000: "Template variable count doesn't match.",
    131056: "Too many messages to this number in a short time.",
    190: "Access token expired or invalid — update it in Settings → WhatsApp Setup.",
    100: "Invalid parameter — check Phone Number ID / WABA ID in Settings → WhatsApp Setup.",
}
OPT_OUT_WORDS = {"stop", "unsubscribe", "stop messages", "remove me"}


# ============================ helpers ============================

def _require_admin(user: User):
    if user.role != UserRole.SUPER_ADMIN:
        raise HTTPException(status_code=403, detail="Only the Super Admin can manage WhatsApp settings")


def normalize_phone(raw: str, country_code: str = "") -> str:
    """Free-text phone -> WhatsApp's digits-only international form. A leading
    + or 00 means it already carries a country code; a leading 0 or a short
    (<=10 digit) number gets `country_code` prepended. "" if not a number."""
    raw = (raw or "").strip()
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return ""
    cc = re.sub(r"\D", "", country_code or "")
    if raw.startswith("+"):
        pass
    elif digits.startswith("00"):
        digits = digits[2:]
    elif digits.startswith("0"):
        digits = cc + digits.lstrip("0") if cc else ""
    elif len(digits) <= 10:
        digits = cc + digits if cc else ""
    return digits if 8 <= len(digits) <= 15 else ""


def convert_tokens(body: str):
    """Rewrite {{name}}/{{city}}/… into Meta's positional {{1}}, {{2}}… (in
    order of first appearance). Returns (text, variable_map)."""
    var_map: List[str] = []

    def repl(m):
        token = m.group(1).strip().lower().replace(" ", "_")
        if token.isdigit():
            raise ValueError("Use named tokens like {{name}} instead of {{1}}")
        source = TOKEN_SOURCES.get(token)
        if not source:
            raise ValueError(
                f"Unknown token {{{{{m.group(1)}}}}} — use {{{{name}}}}, {{{{phone}}}}, {{{{city}}}}, "
                "{{sales_person}}, {{company}} or {{package}}"
            )
        if source not in var_map:
            var_map.append(source)
        return "{{" + str(var_map.index(source) + 1) + "}}"

    return re.sub(r"\{\{\s*([^}]+?)\s*\}\}", repl, body or ""), var_map


def count_variables(text: str) -> int:
    nums = [int(n) for n in re.findall(r"\{\{\s*(\d+)\s*\}\}", text or "")]
    return max(nums) if nums else 0


def inbound_text(msg: dict) -> str:
    t = msg.get("type")
    if t == "text":
        return (msg.get("text") or {}).get("body", "")
    if t == "button":
        return (msg.get("button") or {}).get("text", "")
    if t == "interactive":
        inter = msg.get("interactive") or {}
        return (inter.get("button_reply") or inter.get("list_reply") or {}).get("title", "")
    if t in ("image", "video", "document", "audio", "sticker"):
        return f"[{t}] {(msg.get(t) or {}).get('caption', '')}".strip()
    if t == "location":
        return "[location]"
    if t == "reaction":
        return f"[reaction {(msg.get('reaction') or {}).get('emoji', '')}]".strip()
    return f"[{t or 'message'}]"


def valid_timezone(tz: str) -> bool:
    try:
        ZoneInfo(tz)
        return bool(tz)
    except Exception:
        return False


def verify_signature(app_secret: str, body: bytes, header: str) -> bool:
    if not app_secret:
        return True
    expected = "sha256=" + hmac.new(app_secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header or "")


def _meta_error(resp_json: dict) -> str:
    err = (resp_json or {}).get("error") or {}
    code = err.get("code")
    friendly = _META_ERRORS.get(code)
    meta_reason = (err.get("error_user_msg") or (err.get("error_data") or {}).get("details")
                   or err.get("message") or "")
    base = friendly or meta_reason or "Unknown error from Meta"
    reason = f" Meta says: {meta_reason}" if friendly and meta_reason else ""
    ids = ", ".join(f"{label} {err[key]}" for key, label in
                    (("error_subcode", "subcode"), ("fbtrace_id", "fbtrace_id")) if err.get(key))
    return f"{base} (code {code}{', ' + ids if ids else ''}){reason}" if code else base


def _meta_err_fields(resp_json: dict) -> dict:
    err = (resp_json or {}).get("error") or {}
    return {
        "code": err.get("code"), "subcode": err.get("error_subcode"), "type": err.get("type"),
        "fbtrace_id": err.get("fbtrace_id"),
        "message": err.get("error_user_msg") or err.get("message") or "Unknown error from Meta",
    }


def _now():
    return datetime.now(timezone.utc)


def _iso(dt=None):
    return (dt or _now()).isoformat(timespec="microseconds")


def _ts(unix) -> str:
    try:
        return _iso(datetime.fromtimestamp(int(unix), tz=timezone.utc))
    except Exception:
        return _iso()


async def _get_settings() -> dict:
    doc = await db.wa_settings.find_one({"key": "default"}, {"_id": 0}) or {}
    env = {
        "access_token": os.environ.get("WHATSAPP_ACCESS_TOKEN", ""),
        "phone_number_id": os.environ.get("WHATSAPP_PHONE_NUMBER_ID", ""),
        "waba_id": os.environ.get("WHATSAPP_WABA_ID", ""),
        "verify_token": os.environ.get("WHATSAPP_VERIFY_TOKEN", ""),
        "app_secret": os.environ.get("WHATSAPP_APP_SECRET", ""),
        "app_id": os.environ.get("WHATSAPP_APP_ID", ""),
    }
    s = {k: doc.get(k) or v for k, v in env.items()}
    s["api_version"] = doc.get("api_version") or DEFAULT_API_VERSION
    s["local_country_code"] = doc.get("local_country_code") or "91"
    s["international_country_code"] = doc.get("international_country_code") or "971"
    s["daily_send_cap"] = int(doc.get("daily_send_cap") or 250)
    s["default_timezone"] = doc.get("default_timezone") or DEFAULT_TIMEZONE
    return s


def _require_configured(s: dict, need_waba: bool = False):
    missing = [k for k in (["access_token", "phone_number_id"] + (["waba_id"] if need_waba else [])) if not s.get(k)]
    if missing:
        raise HTTPException(status_code=400, detail="WhatsApp isn't connected yet — fill "
                            + ", ".join(missing) + " in Settings → WhatsApp Setup.")


def _graph(s: dict, path: str) -> str:
    return f"https://graph.facebook.com/{s['api_version']}/{path.lstrip('/')}"


def _clean_token(raw: str) -> str:
    """Tokens pasted from Meta can carry a newline/space or a "Bearer " prefix;
    either one silently breaks the Authorization header."""
    tok = re.sub(r"\s+", "", raw or "")
    return re.sub(r"^(bearer)+", "", tok, flags=re.IGNORECASE)


def _auth(s: dict) -> dict:
    return {"Authorization": f"Bearer {_clean_token(s['access_token'])}"}


def _mask(token: str) -> str:
    return f"{token[:6]}…{token[-4:]}" if len(token or "") > 12 else ("set" if token else "")


async def _debug_token(client, s: dict) -> dict:
    try:
        r = await client.get(_graph(s, "debug_token"), params={"input_token": _clean_token(s["access_token"])},
                             headers=_auth(s))
        return (r.json() if r.content else {}).get("data") or {}
    except Exception:
        return {}


def _granted_targets(d: dict) -> Dict[str, List[str]]:
    return {g["scope"]: g.get("target_ids") or [] for g in d.get("granular_scopes") or [] if g.get("scope")}


async def _token_diagnosis(client, s: dict) -> str:
    d = await _debug_token(client, s)
    if not d:
        return ""
    scopes = d.get("scopes") or []
    has_mgmt = "whatsapp_business_management" in scopes
    parts = [
        f"Token: {d.get('type') or 'unknown type'}, {'valid' if d.get('is_valid') else 'NOT valid'}",
        f"whatsapp_business_management permission: {'yes' if has_mgmt else 'NO — template sync/create needs it'}",
    ]
    targets = _granted_targets(d)
    if "business_management" not in scopes:
        parts.append("business_management permission: no (portfolio WABA listing may come back empty)")
    for scope, label in (("whatsapp_business_messaging", "can message for"),
                         ("whatsapp_business_management", "can manage templates for")):
        ids = targets.get(scope)
        if ids:
            note = "" if s.get("waba_id") in ids else f" — saved WABA {s.get('waba_id')} is NOT one of them"
            parts.append(f"WABAs this token {label}: {', '.join(ids)}{note}")
    return " Token check → " + "; ".join(parts) + "."


def _public_base(request: Request) -> str:
    """https://myhomeusb.com — Meta must reach template images and the webhook."""
    base = os.environ.get("FRONTEND_URL") or str(request.base_url)
    if request.headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https":
        base = base.replace("http://", "https://", 1)
    return base.rstrip("/")


# ============================ settings ============================

class SettingsUpdate(BaseModel):
    app_id: Optional[str] = None
    access_token: Optional[str] = None   # blank / omitted = keep the saved one
    phone_number_id: Optional[str] = None
    waba_id: Optional[str] = None
    verify_token: Optional[str] = None
    app_secret: Optional[str] = None     # blank / omitted = keep the saved one
    api_version: Optional[str] = None
    local_country_code: Optional[str] = None
    international_country_code: Optional[str] = None
    daily_send_cap: Optional[int] = None
    default_timezone: Optional[str] = None


def _public_settings(s: dict, request: Request) -> dict:
    return {
        "configured": bool(s.get("access_token") and s.get("phone_number_id")),
        "phone_number_id": s.get("phone_number_id", ""),
        "waba_id": s.get("waba_id", ""),
        "app_id": s.get("app_id", ""),
        "access_token_masked": _mask(s.get("access_token", "")),
        "verify_token": s.get("verify_token", ""),
        "app_secret_set": bool(s.get("app_secret")),
        "api_version": s["api_version"],
        "local_country_code": s["local_country_code"],
        "international_country_code": s["international_country_code"],
        "daily_send_cap": s["daily_send_cap"],
        "default_timezone": s["default_timezone"],
        "webhook_url": _public_base(request) + WEBHOOK_PATH,
    }


@router.get("/settings")
async def get_settings(request: Request, user: User = Depends(get_current_user)):
    _require_admin(user)
    return _public_settings(await _get_settings(), request)


@router.put("/settings")
async def update_settings(payload: SettingsUpdate, request: Request, user: User = Depends(get_current_user)):
    _require_admin(user)
    data = {}
    for k, v in payload.dict().items():
        if v is None:
            continue
        if isinstance(v, str):
            v = _clean_token(v) if k == "access_token" else v.strip()
            if k in ("access_token", "app_secret") and not v:
                continue
        data[k] = v
    if "default_timezone" in data and not valid_timezone(data["default_timezone"]):
        raise HTTPException(status_code=400, detail=f"Unknown time zone: {data['default_timezone']}")
    if "daily_send_cap" in data and data["daily_send_cap"] < 1:
        raise HTTPException(status_code=400, detail="Daily send cap must be at least 1")
    if not data:
        raise HTTPException(status_code=400, detail="Nothing to update")
    data["updated_at"] = _iso()
    data["updated_by"] = user.user_id
    await db.wa_settings.update_one({"key": "default"}, {"$set": data}, upsert=True)
    try:
        # Field names only — never the token or secret themselves.
        await create_audit_log(user.user_id, "update", "whatsapp_settings", "default",
                               {"fields": sorted(k for k in data if k not in ("updated_at", "updated_by"))})
    except Exception:
        logger.warning("Audit log for WhatsApp settings failed", exc_info=True)
    return _public_settings(await _get_settings(), request)


@router.post("/settings/test")
async def test_settings(user: User = Depends(get_current_user)):
    """Ask Meta about the configured number (token + Phone Number ID work,
    quality rating, tier). With a WABA ID, also check templates are readable
    on it and the number belongs to it."""
    _require_admin(user)
    s = await _get_settings()
    _require_configured(s)
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            _graph(s, s["phone_number_id"]),
            params={"fields": "display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status"},
            headers=_auth(s),
        )
        data = resp.json() if resp.content else {}
        if resp.status_code != 200:
            raise HTTPException(status_code=400, detail=_meta_error(data))

        waba_id = s.get("waba_id")
        if waba_id:
            hint = ("Use the WhatsApp Business Account ID shown in Meta → WhatsApp → API Setup "
                    "(not the App ID, Business portfolio ID or Phone Number ID).")
            if waba_id == s["phone_number_id"]:
                raise HTTPException(status_code=400, detail=f"WABA ID is the same as the Phone Number ID. {hint}")
            tresp = await client.get(_graph(s, f"{waba_id}/message_templates"),
                                     params={"fields": "name,status", "limit": 1}, headers=_auth(s))
            tdata = tresp.json() if tresp.content else {}
            if tresp.status_code != 200:
                raise HTTPException(status_code=400, detail=(
                    f"Phone number works, but GET {s['api_version']}/{waba_id}/message_templates failed: "
                    f"{_meta_error(tdata)}{await _token_diagnosis(client, s)}"))
            wresp = await client.get(_graph(s, f"{waba_id}/phone_numbers"),
                                     params={"fields": "id,display_phone_number"}, headers=_auth(s))
            wdata = wresp.json() if wresp.content else {}
            if wresp.status_code != 200:
                raise HTTPException(status_code=400, detail=(
                    f"Phone number works, but WABA ID {waba_id} can't be used: {_meta_error(wdata)} {hint}"))
            numbers = wdata.get("data") or []
            if s["phone_number_id"] not in {n.get("id") for n in numbers}:
                listed = ", ".join(f"{n.get('display_phone_number')} (ID {n.get('id')})" for n in numbers) or "none"
                raise HTTPException(status_code=400, detail=(
                    f"Phone Number ID {s['phone_number_id']} isn't in WABA {waba_id}. Numbers in that WABA: {listed}."))
            data["waba_ok"] = True
    return data


class WabaDiscover(BaseModel):
    business_id: str


@router.post("/settings/discover-waba")
async def discover_waba(payload: WabaDiscover, user: User = Depends(get_current_user)):
    """Read-only: list the WABAs of a Business portfolio with the saved token,
    find which one holds the saved Phone Number ID and test its templates."""
    _require_admin(user)
    s = await _get_settings()
    _require_configured(s)
    business_id = re.sub(r"\D", "", payload.business_id or "")
    if not business_id:
        raise HTTPException(status_code=400, detail="Enter the Business portfolio ID (digits only)")

    steps = []

    async def call(client, path, params):
        resp = await client.get(_graph(s, path), params=params, headers=_auth(s))
        data = resp.json() if resp.content else {}
        ok = resp.status_code == 200
        steps.append({"call": f"GET {s['api_version']}/{path}", "ok": ok,
                      "count": len(data.get("data") or []) if ok else None,
                      "error": None if ok else _meta_err_fields(data)})
        return data if ok else None

    wabas = {}
    async with httpx.AsyncClient(timeout=30.0) as client:
        for edge, source in (("owned_whatsapp_business_accounts", "owned"),
                             ("client_whatsapp_business_accounts", "shared with you")):
            data = await call(client, f"{business_id}/{edge}", {"fields": "id,name", "limit": 100})
            for w in (data or {}).get("data") or []:
                wabas.setdefault(w["id"], {"id": w["id"], "name": w.get("name", ""), "source": source})
        token_targets = _granted_targets(await _debug_token(client, s))
        for scope, label in (("whatsapp_business_messaging", "token: messaging access"),
                             ("whatsapp_business_management", "token: template access")):
            for wid in token_targets.get(scope, []):
                wabas.setdefault(wid, {"id": wid, "name": "", "source": label})
        if s.get("waba_id") and s["waba_id"] not in wabas:
            wabas[s["waba_id"]] = {"id": s["waba_id"], "name": "",
                                   "source": "saved in Setup (not returned by the portfolio or token)"}

        for w in wabas.values():
            data = await call(client, f"{w['id']}/phone_numbers", {"fields": "id,display_phone_number,verified_name"})
            numbers = (data or {}).get("data") or []
            w["phone_numbers"] = [{"id": n.get("id"), "display": n.get("display_phone_number"),
                                   "name": n.get("verified_name")} for n in numbers]
            w["has_saved_phone"] = s["phone_number_id"] in {n.get("id") for n in numbers}
            w["is_saved_waba"] = w["id"] == s.get("waba_id")
            if w["has_saved_phone"] or w["is_saved_waba"]:
                data = await call(client, f"{w['id']}/message_templates", {"fields": "name,status,language", "limit": 5})
                w["templates_ok"] = data is not None
                w["templates"] = [{"name": t.get("name"), "status": t.get("status"), "language": t.get("language")}
                                  for t in (data or {}).get("data") or []]
                w["templates_error"] = None if data is not None else steps[-1]["error"]
        token_check = (await _token_diagnosis(client, s)).replace(" Token check → ", "").strip()

    match = next((w["id"] for w in wabas.values() if w.get("has_saved_phone")), None)
    return {
        "business_id": business_id, "api_version": s["api_version"], "phone_number_id": s["phone_number_id"],
        "saved_waba_id": s.get("waba_id", ""), "matching_waba_id": match,
        "wabas": list(wabas.values()), "steps": steps, "token_check": token_check,
    }


@router.post("/settings/token-check")
async def token_check(user: User = Depends(get_current_user)):
    """GET v27.0/{waba}/message_templates with the exact saved token, and
    report (without revealing it) stray whitespace / "Bearer" prefixes, the
    header's shape and which app/system user owns the token."""
    _require_admin(user)
    s = await _get_settings()
    _require_configured(s, need_waba=True)
    doc = await db.wa_settings.find_one({"key": "default"}, {"_id": 0, "access_token": 1}) or {}
    raw = s["access_token"]
    clean = _clean_token(raw)
    header = _auth(s)["Authorization"]
    token_report = {
        "source": "saved in Setup" if doc.get("access_token") else "WHATSAPP_ACCESS_TOKEN env var",
        "length_saved": len(raw), "length_used": len(clean),
        "leading_or_trailing_whitespace": raw != raw.strip(),
        "inner_whitespace_or_newlines": bool(re.search(r"\s", raw.strip())),
        "had_bearer_prefix": bool(re.match(r"\s*bearer", raw, re.IGNORECASE)),
        "authorization_header": f"Bearer {_mask(clean)}",
        "bearer_prefix_count": len(re.findall(r"bearer", header, re.IGNORECASE)),
    }
    v27 = {**s, "api_version": "v27.0"}
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.get(_graph(v27, f"{s['waba_id']}/message_templates"),
                                params={"fields": "name,status,language", "limit": 10}, headers=_auth(s))
        data = resp.json() if resp.content else {}
        dbg = await _debug_token(client, v27)
    ok = resp.status_code == 200
    return {
        "call": f"GET v27.0/{s['waba_id']}/message_templates", "ok": ok, "http_status": resp.status_code,
        "templates": [{"name": t.get("name"), "status": t.get("status"), "language": t.get("language")}
                      for t in data.get("data") or []] if ok else [],
        "error": None if ok else _meta_err_fields(data),
        "token": token_report,
        "token_owner": {
            "type": dbg.get("type"), "app_id": dbg.get("app_id"), "app_name": dbg.get("application"),
            "user_id": dbg.get("user_id"), "is_valid": dbg.get("is_valid"),
            "scopes": dbg.get("scopes") or [], "granted_waba_ids": _granted_targets(dbg),
        },
    }


# ============================ templates ============================

def _https_url(value: str) -> bool:
    try:
        parts = urlsplit(value)
        return bool(parts.scheme == "https" and parts.hostname and not parts.username and not parts.password
                    and not any(ch.isspace() for ch in value) and "{{" not in value and len(value) <= 2000)
    except ValueError:
        return False


def _image_url(request: Request, image_id: str) -> str:
    return f"{_public_base(request)}/api/whatsapp/template-images/{image_id}"


@router.post("/template-images")
async def upload_template_image(request: Request, user: User = Depends(get_current_user)):
    """Store a header image and get Meta's approval-sample handle for it."""
    _require_admin(user)
    s = await _get_settings()
    _require_configured(s, need_waba=True)
    content = bytearray()
    async for chunk in request.stream():
        content.extend(chunk)
        if len(content) > 5 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Choose a JPEG or PNG image under 5 MB")
    content = bytes(content)
    mime = ("image/png" if content.startswith(b"\x89PNG\r\n\x1a\n")
            else "image/jpeg" if content.startswith(b"\xff\xd8\xff") else "")
    if not mime:
        raise HTTPException(status_code=400, detail="Choose a JPEG or PNG image")
    from PIL import Image, UnidentifiedImageError
    try:
        with Image.open(io.BytesIO(content)) as decoded:
            if decoded.format not in ("PNG", "JPEG"):
                raise ValueError("Unsupported image")
            decoded.verify()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(status_code=400, detail="The image is damaged or too large to decode. Choose another JPEG or PNG.")
    async with httpx.AsyncClient(timeout=30.0) as client:
        app_id = s.get("app_id")
        if not app_id:
            app_id = (await _debug_token(client, s)).get("app_id")
        if not app_id:
            raise HTTPException(status_code=400, detail="Add your Meta App ID in WhatsApp Setup to upload template images")
        session = await client.post(_graph(s, f"{app_id}/uploads"),
                                    params={"file_name": "template.png" if mime == "image/png" else "template.jpg",
                                            "file_length": len(content), "file_type": mime}, headers=_auth(s))
        data = session.json()
        if session.status_code not in (200, 201) or not data.get("id"):
            raise HTTPException(status_code=400, detail=_meta_error(data))
        uploaded = await client.post(_graph(s, data["id"]), content=content, headers={
            "Authorization": f"OAuth {_clean_token(s['access_token'])}", "file_offset": "0", "Content-Type": mime})
        data = uploaded.json()
        if uploaded.status_code not in (200, 201) or not data.get("h"):
            raise HTTPException(status_code=400, detail=_meta_error(data))
    image_id = uuid.uuid4().hex
    await db.wa_template_images.insert_one({"image_id": image_id, "content": content, "mime": mime,
                                            "handle": data["h"], "created_by": user.user_id, "created_at": _iso()})
    return {"image_id": image_id, "url": _image_url(request, image_id)}


@router.get("/template-images/{image_id}")
async def get_template_image(image_id: str):
    # Public, unguessable URL: Meta fetches the header image when sending.
    image = await db.wa_template_images.find_one({"image_id": image_id})
    if not image:
        raise HTTPException(status_code=404, detail="Image not found")
    return Response(content=bytes(image["content"]), media_type=image["mime"],
                    headers={"Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"})


def _parse_template(t: dict) -> dict:
    body, header, footer, buttons = "", None, "", []
    supported, reason = True, ""
    for c in t.get("components") or []:
        ctype = (c.get("type") or "").upper()
        if ctype == "BODY":
            body = c.get("text", "")
        elif ctype == "HEADER":
            header = {"format": c.get("format"), "text": c.get("text", "")}
            if c.get("format") not in ("TEXT", "IMAGE"):
                supported, reason = False, f"{(c.get('format') or '').lower()} headers aren't supported yet"
            elif count_variables(c.get("text", "")):
                supported, reason = False, "header variables aren't supported yet"
        elif ctype == "FOOTER":
            footer = c.get("text", "")
        elif ctype == "BUTTONS":
            for b in c.get("buttons") or []:
                buttons.append({"type": b.get("type"), "text": b.get("text", ""), "url": b.get("url", "")})
                if b.get("type") == "URL" and "{{" in (b.get("url") or ""):
                    supported, reason = False, "dynamic URL buttons aren't supported yet"
    return {
        "meta_template_id": t.get("id", ""), "name": t.get("name", ""), "language": t.get("language", ""),
        "status": t.get("status", ""), "category": t.get("category", ""), "body": body, "header": header,
        "footer": footer, "buttons": buttons, "variable_count": count_variables(body),
        "supported": supported, "unsupported_reason": reason, "rejected_reason": t.get("rejected_reason", ""),
    }


@router.get("/templates")
async def list_templates(user: User = Depends(get_current_user)):
    _require_admin(user)
    return await db.wa_templates.find({}, {"_id": 0}).sort("name", 1).to_list(1000)


@router.post("/templates/sync")
async def sync_templates(user: User = Depends(get_current_user)):
    """Pull every template (and approval status) from the WABA, keeping the
    variable mapping of templates written here."""
    _require_admin(user)
    s = await _get_settings()
    _require_configured(s, need_waba=True)
    fetched = []
    url = _graph(s, f"{s['waba_id']}/message_templates")
    params = {"fields": "id,name,language,status,category,components,rejected_reason", "limit": 100}
    async with httpx.AsyncClient(timeout=30.0) as client:
        while url:
            resp = await client.get(url, params=params, headers=_auth(s))
            data = resp.json() if resp.content else {}
            if resp.status_code != 200:
                raise HTTPException(status_code=400, detail=(
                    f"GET {s['api_version']}/{s['waba_id']}/message_templates failed: "
                    f"{_meta_error(data)}{await _token_diagnosis(client, s)}"))
            fetched.extend(data.get("data") or [])
            url = (data.get("paging") or {}).get("next")
            params = None  # the `next` URL already carries them
    existing = {(t["name"], t["language"]): t for t in await db.wa_templates.find({}, {"_id": 0}).to_list(1000)}
    now = _iso()
    keep = []
    for raw in fetched:
        parsed = _parse_template(raw)
        key = (parsed["name"], parsed["language"])
        old = existing.get(key) or {}
        n = parsed["variable_count"]
        var_map = old.get("variable_map") or (["name"] + ["custom"] * (n - 1) if n else [])
        parsed.update({
            "template_id": old.get("template_id") or f"watpl_{uuid.uuid4().hex[:10]}",
            "variable_map": var_map[:n] + ["custom"] * max(0, n - len(var_map)),
            "created_in_erp": old.get("created_in_erp", False),
            "image_id": old.get("image_id", ""), "image_url": old.get("image_url", ""),
            "synced_at": now,
        })
        await db.wa_templates.update_one({"name": key[0], "language": key[1]}, {"$set": parsed}, upsert=True)
        keep.append(key)
    for key in set(existing) - set(keep):  # deleted in Meta -> gone here too
        await db.wa_templates.delete_one({"name": key[0], "language": key[1]})
    approved = sum(1 for t in fetched if t.get("status") == "APPROVED")
    return {"total": len(fetched), "approved": approved}


class TemplateCreate(BaseModel):
    name: str
    language: str = "en"
    category: str = "MARKETING"   # MARKETING | UTILITY
    body: str                     # with {{name}}, {{city}}, {{sales_person}}, {{company}}, {{package}}
    footer: str = ""
    quick_replies: List[str] = []
    image_id: str = ""
    booking_url: str = ""
    booking_button_text: str = "Book a site visit"


async def _template_components(payload: TemplateCreate, text_header=None):
    try:
        body, var_map = convert_tokens(payload.body.strip())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not body:
        raise HTTPException(status_code=400, detail="Message body is required")
    if re.match(r"^\s*\{\{", body) or re.search(r"\}\}\s*[.!?]?\s*$", body):
        raise HTTPException(status_code=400, detail="Meta rejects a message that starts or ends with a variable — add some words before/after it.")
    replies = [r.strip()[:25] for r in payload.quick_replies if r.strip()][:3]
    booking_url = payload.booking_url.strip()
    if booking_url and not _https_url(booking_url):
        raise HTTPException(status_code=400, detail="Button URL must be a complete HTTPS URL without variables")
    if booking_url and not 1 <= len(payload.booking_button_text.strip()) <= 25:
        raise HTTPException(status_code=400, detail="Button text must be between 1 and 25 characters")
    if len(body) > 1024:
        raise HTTPException(status_code=400, detail="Message body must be at most 1024 characters")
    image = None
    if payload.image_id:
        image = await db.wa_template_images.find_one({"image_id": payload.image_id})
        if not image:
            raise HTTPException(status_code=400, detail="Upload the template image again")

    body_component = {"type": "BODY", "text": body}
    if var_map:
        body_component["example"] = {"body_text": [[SAMPLE_VALUES[v] for v in var_map]]}
    components = [body_component]
    if image:
        components.insert(0, {"type": "HEADER", "format": "IMAGE", "example": {"header_handle": [image["handle"]]}})
    elif text_header:
        components.insert(0, {"type": "HEADER", "format": "TEXT", "text": text_header})
    if payload.footer.strip():
        components.append({"type": "FOOTER", "text": payload.footer.strip()[:60]})
    buttons = [{"type": "URL", "text": payload.booking_button_text.strip(), "url": booking_url}] if booking_url else []
    buttons.extend({"type": "QUICK_REPLY", "text": r} for r in replies)
    if buttons:
        components.append({"type": "BUTTONS", "buttons": buttons})
    return components, body, var_map, buttons, image


@router.post("/templates")
async def create_template(payload: TemplateCreate, request: Request, user: User = Depends(get_current_user)):
    """Write a template here and submit it to Meta for approval."""
    _require_admin(user)
    s = await _get_settings()
    _require_configured(s, need_waba=True)
    name = payload.name.strip().lower().replace(" ", "_")
    if not re.fullmatch(r"[a-z0-9_]{1,512}", name):
        raise HTTPException(status_code=400, detail="Template name: lowercase letters, numbers and underscores only")
    if payload.category not in ("MARKETING", "UTILITY"):
        raise HTTPException(status_code=400, detail="Category must be MARKETING or UTILITY")
    components, body, var_map, buttons, image = await _template_components(payload)

    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(_graph(s, f"{s['waba_id']}/message_templates"), headers=_auth(s), json={
            "name": name, "language": payload.language, "category": payload.category, "components": components})
    data = resp.json() if resp.content else {}
    if resp.status_code not in (200, 201):
        raise HTTPException(status_code=400, detail=_meta_error(data))

    doc = {
        "template_id": f"watpl_{uuid.uuid4().hex[:10]}", "meta_template_id": data.get("id", ""),
        "name": name, "language": payload.language, "status": data.get("status") or "PENDING",
        "category": data.get("category") or payload.category, "body": body,
        "header": {"format": "IMAGE"} if image else None, "image_id": payload.image_id,
        "image_url": _image_url(request, payload.image_id) if image else "",
        "footer": payload.footer.strip(), "buttons": buttons,
        "variable_count": len(var_map), "variable_map": var_map,
        "supported": True, "unsupported_reason": "", "rejected_reason": "",
        "created_in_erp": True, "created_by": user.user_id, "synced_at": _iso(),
    }
    await db.wa_templates.update_one({"name": name, "language": payload.language}, {"$set": doc}, upsert=True)
    return doc


@router.put("/templates/{template_id}")
async def edit_template(template_id: str, payload: TemplateCreate, request: Request,
                        user: User = Depends(get_current_user)):
    """Edit a template in Meta (name and language can't change). Meta reviews
    the edit again; an approved template can be edited once a day, up to 10
    times a month, and its category can't change."""
    _require_admin(user)
    s = await _get_settings()
    _require_configured(s, need_waba=True)
    tpl = await db.wa_templates.find_one({"template_id": template_id}, {"_id": 0})
    if not tpl:
        raise HTTPException(status_code=404, detail="Template not found — sync templates first")
    if not tpl.get("meta_template_id"):
        raise HTTPException(status_code=400, detail="This template has no Meta ID yet — sync templates, then edit it")
    header = tpl.get("header") or {}
    text_header = (header.get("text") if header.get("format") == "TEXT"
                   and not count_variables(header.get("text", "")) else None)
    components, body, var_map, buttons, image = await _template_components(payload, text_header=text_header)
    edit = {"components": components}
    category_changed = payload.category in ("MARKETING", "UTILITY") and payload.category != tpl.get("category")
    if category_changed:
        if tpl.get("status") == "APPROVED":
            raise HTTPException(status_code=400, detail="Meta doesn't allow changing the category of an approved template")
        edit["category"] = payload.category

    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(_graph(s, tpl["meta_template_id"]), json=edit, headers=_auth(s))
    data = resp.json() if resp.content else {}
    if resp.status_code not in (200, 201) or data.get("success") is False:
        raise HTTPException(status_code=400, detail=_meta_error(data))

    update = {
        "status": "PENDING", "category": payload.category if category_changed else tpl.get("category"),
        "body": body,
        "header": {"format": "IMAGE"} if image else ({"format": "TEXT", "text": text_header} if text_header else None),
        "image_id": payload.image_id if image else "",
        "image_url": _image_url(request, payload.image_id) if image else "",
        "footer": payload.footer.strip(), "buttons": buttons,
        "variable_count": len(var_map), "variable_map": var_map,
        "supported": True, "unsupported_reason": "", "rejected_reason": "",
        "edited_by": user.user_id, "edited_at": _iso(), "synced_at": _iso(),
    }
    await db.wa_templates.update_one({"template_id": template_id}, {"$set": update})
    return {**tpl, **update}


# ============================ webhook (public — called by Meta) ============================
# GET is the one-time verification handshake; POST carries delivery receipts
# and incoming messages. Always answer 200 quickly so Meta doesn't retry.

@router.get("/webhook")
async def webhook_verify(request: Request):
    s = await _get_settings()
    p = request.query_params
    if p.get("hub.mode") == "subscribe" and s.get("verify_token") and p.get("hub.verify_token") == s["verify_token"]:
        return PlainTextResponse(p.get("hub.challenge", ""))
    raise HTTPException(status_code=403, detail="Verification failed")


@router.post("/webhook")
async def webhook_receive(request: Request):
    raw = await request.body()
    s = await _get_settings()
    if not verify_signature(s.get("app_secret", ""), raw, request.headers.get("X-Hub-Signature-256", "")):
        raise HTTPException(status_code=403, detail="Bad signature")
    try:
        body = json.loads(raw or b"{}")
    except Exception:
        return {"ok": True}
    for entry in body.get("entry") or []:
        for change in entry.get("changes") or []:
            value = change.get("value") or {}
            try:
                for st in value.get("statuses") or []:
                    await _handle_status(st)
                names = {c.get("wa_id"): (c.get("profile") or {}).get("name", "") for c in value.get("contacts") or []}
                for msg in value.get("messages") or []:
                    await _handle_inbound(s, msg, names.get(msg.get("from"), ""))
            except Exception:
                logger.exception("WhatsApp webhook processing failed")
    return {"ok": True}


_STATUS_RANK = {"accepted": 0, "sent": 1, "delivered": 2, "read": 3}


async def _handle_status(st: dict):
    """Receipts can arrive late or out of order (read before delivered); a
    status never moves backwards, and a delivered/read message never turns
    into failed."""
    msg_id, status = st.get("id"), st.get("status")
    if not msg_id or status not in ("sent", "delivered", "read", "failed"):
        return
    ts = _ts(st.get("timestamp"))
    current = await db.wa_messages.find_one({"message_id": msg_id}, {"_id": 0, "status": 1})
    if not current:
        return
    cur = current.get("status") or "accepted"
    update = {f"{status}_at": ts}
    if status == "failed":
        if _STATUS_RANK.get(cur, 0) < 2:
            errs = st.get("errors") or [{}]
            update["status"] = "failed"
            update["error"] = _META_ERRORS.get(errs[0].get("code")) or errs[0].get("title") or errs[0].get("message") or "Failed"
    elif cur == "failed" or _STATUS_RANK[status] > _STATUS_RANK.get(cur, 0):
        update["status"] = status
        if status == "read":
            update.setdefault("delivered_at", ts)
    await db.wa_messages.update_one({"message_id": msg_id}, {"$set": update})


async def _find_lead_by_phone(s: dict, wa_phone: str) -> Optional[dict]:
    """Sales / Pre-Sales lead whose phone (or alternative phone) is this
    WhatsApp number. Matches on the last 10 digits first to keep it cheap."""
    tail = wa_phone[-10:]
    if len(tail) < 8:
        return None
    rx = re.compile(r"\D*".join(tail) + r"\D*$")
    rows = await db.leads.find({"$or": [{"phone": rx}, {"alternative_phone": rx}]},
                               {"_id": 0, "lead_id": 1, "name": 1, "phone": 1, "alternative_phone": 1}).to_list(20)
    for r in rows:
        for field in ("phone", "alternative_phone"):
            if normalize_phone(r.get(field, ""), s["local_country_code"]) == wa_phone:
                return r
    return rows[0] if rows else None


async def _handle_inbound(s: dict, msg: dict, profile_name: str):
    msg_id, wa_phone = msg.get("id"), msg.get("from")
    if not msg_id or not wa_phone:
        return
    if await db.wa_messages.find_one({"message_id": msg_id}, {"_id": 1}):
        return  # Meta retried a delivery we already stored
    await _ensure_indexes()
    text = inbound_text(msg)
    ts = _ts(msg.get("timestamp"))
    lead = await _find_lead_by_phone(s, wa_phone) or {}
    lead_id = lead.get("lead_id", "")
    had_unread = bool(lead_id) and bool(await db.wa_messages.find_one(
        {"lead_id": lead_id, "direction": "in", "read_by_us": False}, {"_id": 1}))
    try:
        await db.wa_messages.insert_one({
            "message_id": msg_id, "wa_phone": wa_phone, "direction": "in", "type": msg.get("type", ""),
            "text": text, "status": "received", "timestamp": ts, "profile_name": profile_name,
            "lead_id": lead_id, "read_by_us": False,
        })
    except DuplicateKeyError:
        return  # a parallel retry of the same delivery got there first
    if lead_id:
        set_fields = {"wa_last_reply_at": ts, "wa_last_reply_text": text[:500]}
        if " ".join(text.lower().split()) in OPT_OUT_WORDS:
            set_fields["wa_opt_out"] = True
        await db.leads.update_one({"lead_id": lead_id}, {"$set": set_fields})
        # One notification per burst of replies: only when nothing was unread.
        full = await db.leads.find_one({"lead_id": lead_id}, {"_id": 0, "assigned_to": 1, "name": 1})
        if not had_unread and (full or {}).get("assigned_to"):
            try:
                await create_notification(full["assigned_to"],
                                          f"WhatsApp reply from {full.get('name') or wa_phone}: {text[:120]}")
            except Exception:
                logger.warning("WhatsApp reply notification failed", exc_info=True)


# ============================ lead messaging (Sales / Pre-Sales) ============================
# Sales and Pre-Sales staff message their own leads; Super Admin, CRE and
# Sales Head can message any lead — the same rule as the lead pages.

FULL_ACCESS_ROLES = {"super_admin", "cre", "sales_head"}
REPLY_WINDOW_HOURS = 24
_indexes_ready = False


async def _ensure_indexes():
    """Unique message_id / client_msg_id stop duplicate webhook records and
    double-clicked sends. Partial filters skip docs that lack the field."""
    global _indexes_ready
    if _indexes_ready:
        return
    try:
        await db.wa_messages.create_index("message_id", unique=True,
                                          partialFilterExpression={"message_id": {"$type": "string"}})
        await db.wa_messages.create_index("client_msg_id", unique=True,
                                          partialFilterExpression={"client_msg_id": {"$type": "string"}})
        await db.wa_messages.create_index([("lead_id", 1), ("timestamp", 1)])
        await db.wa_messages.create_index([("wa_phone", 1), ("timestamp", 1)])
        _indexes_ready = True
    except Exception:
        logger.warning("Creating wa_messages indexes failed", exc_info=True)


def _role(user: User) -> str:
    return user.role if isinstance(user.role, str) else getattr(user.role, "value", str(user.role))


async def _lead_for_user(lead_id: str, user: User) -> dict:
    lead = await db.leads.find_one({"lead_id": lead_id}, {"_id": 0})
    if not lead:
        raise HTTPException(status_code=404, detail="Lead not found")
    role = _role(user)
    if role in FULL_ACCESS_ROLES:
        return lead
    own = lead.get("assigned_to") == user.user_id
    if own and ((role == "sales" and lead.get("stage_type") == "sales")
                or (role == "pre_sales" and lead.get("stage_type") == "pre_sales")):
        return lead
    raise HTTPException(status_code=403, detail="You can message only your own leads")


def _lead_phones(lead: dict, s: dict) -> List[str]:
    out = []
    for field in ("phone", "alternative_phone"):
        p = normalize_phone(lead.get(field) or "", s["local_country_code"])
        if p and p not in out:
            out.append(p)
    return out


async def _conversation_query(lead: dict, s: dict) -> dict:
    phones = _lead_phones(lead, s)
    return {"$or": [{"lead_id": lead["lead_id"]}] + ([{"wa_phone": {"$in": phones}}] if phones else [])}


async def _window(lead: dict, s: dict) -> dict:
    """Meta allows free text only within 24 h of the client's last message."""
    phones = _lead_phones(lead, s)
    q = {"direction": "in", "$or": [{"lead_id": lead["lead_id"]}] + ([{"wa_phone": {"$in": phones}}] if phones else [])}
    last = await db.wa_messages.find_one(q, {"_id": 0, "timestamp": 1}, sort=[("timestamp", -1)])
    if not last:
        return {"open": False, "expires_at": None}
    try:
        expires = datetime.fromisoformat(last["timestamp"]) + timedelta(hours=REPLY_WINDOW_HOURS)
    except Exception:
        return {"open": False, "expires_at": None}
    return {"open": expires > _now(), "expires_at": expires.isoformat()}


async def _company_name() -> str:
    doc = await db.company_settings.find_one({}, {"_id": 0, "company_name": 1}) or {}
    return doc.get("company_name") or "Urban Space Builders"


async def _lead_values(lead: dict, user: User) -> Dict[str, str]:
    cf = lead.get("custom_fields") or {}
    return {
        "name": lead.get("name") or "",
        "phone": lead.get("phone") or "",
        "city": lead.get("city") or lead.get("address") or "",
        "sales_person": lead.get("assigned_to_name") or user.name or "",
        "company_name": await _company_name(),
        "package_name": lead.get("package_name") or cf.get("package") or cf.get("package_name") or "",
    }


def _sendable(t: dict) -> Optional[str]:
    """Why a template can't be sent to a lead (None = it can)."""
    if t.get("status") != "APPROVED":
        return "not approved yet"
    if t.get("supported") is False:
        return t.get("unsupported_reason") or "not supported"
    if (t.get("header") or {}).get("format") == "IMAGE" and not t.get("image_url"):
        return "image header — re-save it in Settings → WhatsApp Setup with the image"
    return None


def _render(body: str, values: List[str]) -> str:
    def repl(m):
        i = int(m.group(1)) - 1
        return values[i] if 0 <= i < len(values) else m.group(0)
    return re.sub(r"\{\{\s*(\d+)\s*\}\}", repl, body or "")


def _message_view(m: dict) -> dict:
    return {k: m.get(k) for k in ("message_id", "client_msg_id", "direction", "type", "text", "status", "error",
                                  "timestamp", "sent_at", "delivered_at", "read_at", "failed_at", "template_name",
                                  "sent_by_name", "profile_name", "wa_phone")}


@router.get("/leads/{lead_id}/messages")
async def lead_messages(lead_id: str, user: User = Depends(get_current_user)):
    """The lead's WhatsApp conversation (oldest first). Opening it marks the
    client's messages as read for the team."""
    lead = await _lead_for_user(lead_id, user)
    s = await _get_settings()
    q = await _conversation_query(lead, s)
    msgs = await db.wa_messages.find(q, {"_id": 0}).sort("timestamp", 1).to_list(2000)
    unread = {**q, "direction": "in", "read_by_us": False}
    await db.wa_messages.update_many(unread, {"$set": {"read_by_us": True, "read_by": user.user_id, "read_by_us_at": _iso()}})
    phones = _lead_phones(lead, s)
    return {
        "configured": bool(s.get("access_token") and s.get("phone_number_id")),
        "phone": phones[0] if phones else "",
        "opted_out": bool(lead.get("wa_opt_out")),
        "window": await _window(lead, s),
        "messages": [_message_view(m) for m in msgs],
    }


@router.get("/leads/{lead_id}/templates")
async def lead_templates(lead_id: str, user: User = Depends(get_current_user)):
    """Approved templates with each variable pre-filled from this lead."""
    lead = await _lead_for_user(lead_id, user)
    values = await _lead_values(lead, user)
    out = []
    for t in await db.wa_templates.find({}, {"_id": 0}).sort("name", 1).to_list(1000):
        why = _sendable(t)
        if why == "not approved yet":
            continue
        var_map = (t.get("variable_map") or [])[:t.get("variable_count") or 0]
        out.append({
            "template_id": t["template_id"], "name": t["name"], "language": t.get("language"),
            "category": t.get("category"), "body": t.get("body", ""), "footer": t.get("footer", ""),
            "buttons": t.get("buttons") or [], "image_url": t.get("image_url", ""),
            "variables": [{"source": src, "value": values.get(src, "") if src != "custom" else ""} for src in var_map],
            "sendable": why is None, "reason": why or "",
        })
    return out


class SendTemplate(BaseModel):
    template_id: str
    values: List[str] = []
    client_msg_id: str


class SendText(BaseModel):
    text: str
    client_msg_id: str


async def _send(s: dict, payload: dict) -> dict:
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(_graph(s, f"{s['phone_number_id']}/messages"), json=payload, headers=_auth(s))
    data = resp.json() if resp.content else {}
    if resp.status_code not in (200, 201) or not (data.get("messages") or [{}])[0].get("id"):
        raise HTTPException(status_code=400, detail=_meta_error(data))
    return data


async def _prepare_send(lead_id: str, client_msg_id: str, user: User):
    await _ensure_indexes()
    lead = await _lead_for_user(lead_id, user)
    s = await _get_settings()
    _require_configured(s)
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", client_msg_id or ""):
        raise HTTPException(status_code=400, detail="Missing message id — refresh the page and try again")
    dup = await db.wa_messages.find_one({"client_msg_id": client_msg_id}, {"_id": 0})
    if dup:
        return lead, s, None, dup  # double click / retry — already sent
    if lead.get("wa_opt_out"):
        raise HTTPException(status_code=400, detail="This client replied STOP — they've opted out of WhatsApp messages")
    phones = _lead_phones(lead, s)
    if not phones:
        raise HTTPException(status_code=400, detail="This lead has no valid mobile number")
    return lead, s, phones[0], None


async def _record_out(lead: dict, user: User, to: str, client_msg_id: str, kind: str, text: str,
                      data: dict, template_name: str = "") -> dict:
    now = _iso()
    doc = {
        "message_id": data["messages"][0]["id"], "client_msg_id": client_msg_id, "wa_phone": to,
        "direction": "out", "type": kind, "text": text, "template_name": template_name,
        "status": "accepted", "timestamp": now, "sent_at": now, "lead_id": lead["lead_id"],
        "sent_by": user.user_id, "sent_by_name": user.name, "read_by_us": True,
    }
    try:
        await db.wa_messages.insert_one(doc)
    except DuplicateKeyError:
        pass
    await db.leads.update_one({"lead_id": lead["lead_id"]}, {"$set": {"wa_last_sent_at": now}})
    return _message_view(doc)


@router.post("/leads/{lead_id}/send-template")
async def send_template(lead_id: str, payload: SendTemplate, request: Request, user: User = Depends(get_current_user)):
    lead, s, to, dup = await _prepare_send(lead_id, payload.client_msg_id, user)
    if dup:
        return _message_view(dup)
    tpl = await db.wa_templates.find_one({"template_id": payload.template_id}, {"_id": 0})
    if not tpl:
        raise HTTPException(status_code=404, detail="Template not found — ask the Super Admin to sync templates")
    why = _sendable(tpl)
    if why:
        raise HTTPException(status_code=400, detail=f"This template can't be sent: {why}")
    n = tpl.get("variable_count") or 0
    values = [" ".join(str(v or "").split())[:1000] for v in payload.values[:n]]
    if len(values) < n or any(not v for v in values):
        raise HTTPException(status_code=400, detail="Fill every field in the template before sending")
    since = _iso(_now() - timedelta(hours=24))
    sent_today = await db.wa_messages.count_documents({"direction": "out", "type": "template", "timestamp": {"$gte": since}})
    if sent_today >= s["daily_send_cap"]:
        raise HTTPException(status_code=429, detail=f"Daily WhatsApp limit reached ({s['daily_send_cap']} template messages in 24 hours)")

    components = []
    if (tpl.get("header") or {}).get("format") == "IMAGE":
        components.append({"type": "header", "parameters": [{"type": "image", "image": {"link": tpl["image_url"]}}]})
    if n:
        components.append({"type": "body", "parameters": [{"type": "text", "text": v} for v in values]})
    template = {"name": tpl["name"], "language": {"code": tpl.get("language") or "en"}}
    if components:
        template["components"] = components
    data = await _send(s, {"messaging_product": "whatsapp", "to": to, "type": "template", "template": template})
    return await _record_out(lead, user, to, payload.client_msg_id, "template", _render(tpl.get("body", ""), values),
                             data, template_name=tpl["name"])


@router.post("/leads/{lead_id}/send-text")
async def send_text(lead_id: str, payload: SendText, user: User = Depends(get_current_user)):
    lead, s, to, dup = await _prepare_send(lead_id, payload.client_msg_id, user)
    if dup:
        return _message_view(dup)
    text = (payload.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Type a message")
    if len(text) > 4096:
        raise HTTPException(status_code=400, detail="Message is too long (4096 characters max)")
    if not (await _window(lead, s))["open"]:
        raise HTTPException(status_code=400, detail="More than 24 hours since the client's last message — send an approved template instead")
    data = await _send(s, {"messaging_product": "whatsapp", "to": to, "type": "text",
                           "text": {"body": text, "preview_url": False}})
    return await _record_out(lead, user, to, payload.client_msg_id, "text", text, data)


@router.get("/unread-counts")
async def unread_counts(user: User = Depends(get_current_user)):
    """{lead_id: unread client messages} for the leads this user can open."""
    rows = await db.wa_messages.aggregate([
        {"$match": {"direction": "in", "read_by_us": False, "lead_id": {"$nin": ["", None]}}},
        {"$group": {"_id": "$lead_id", "n": {"$sum": 1}}},
    ]).to_list(5000)
    counts = {r["_id"]: r["n"] for r in rows}
    role = _role(user)
    if counts and role not in FULL_ACCESS_ROLES:
        stage = {"sales": "sales", "pre_sales": "pre_sales"}.get(role)
        if not stage:
            return {"counts": {}, "total": 0}
        mine = await db.leads.find({"lead_id": {"$in": list(counts)}, "assigned_to": user.user_id, "stage_type": stage},
                                   {"_id": 0, "lead_id": 1}).to_list(5000)
        keep = {m["lead_id"] for m in mine}
        counts = {k: v for k, v in counts.items() if k in keep}
    return {"counts": counts, "total": sum(counts.values())}
