"""Settings, connections, tokens and the activity log for the MCP connector.

Tokens and client secrets are stored only as SHA-256 hashes: a database dump
does not let anybody connect.
"""
import hashlib
import logging
import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from core.database import db

logger = logging.getLogger(__name__)

BASE_URL = os.environ.get("MCP_PUBLIC_URL", "https://myhomeusb.com").rstrip("/")
RESOURCE_URL = f"{BASE_URL}/api/mcp"

READ, WRITE = "erp.read", "erp.write"
SCOPES = [READ, WRITE]

ACCESS_TOKEN_TTL = timedelta(hours=1)
REFRESH_TOKEN_TTL = timedelta(days=60)
# A client that lost the reply to a refresh retries with the old token.
REFRESH_RETRY_WINDOW = timedelta(minutes=2)

DEFAULT_SETTINGS = {
    "enabled": False,
    "allow_actions": True,
    # "chat": the user says yes in the AI chat. "erp": a Super Admin presses
    # Approve in Settings, which the AI cannot do by itself.
    "approval_mode": "chat",
    "allowed_roles": ["super_admin"],
}


def now() -> datetime:
    return datetime.now(timezone.utc)


def aware(value: datetime) -> datetime:
    """Mongo returns naive UTC datetimes."""
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def sha(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


async def ensure_indexes():
    async def idx(coll, keys, **opts):
        try:
            await coll.create_index(keys, **opts)
        except Exception as e:
            logger.debug(f"MCP index on {coll.name} skipped: {e}")

    await idx(db.mcp_tokens, [("hash", 1)], unique=True)
    await idx(db.mcp_tokens, [("connection_id", 1)])
    await idx(db.mcp_connections, [("connection_id", 1)], unique=True)
    await idx(db.mcp_clients, [("client_id", 1)], unique=True)
    await idx(db.mcp_actions, [("action_id", 1)], unique=True)
    await idx(db.mcp_actions, [("status", 1), ("created_at", -1)])
    await idx(db.mcp_activity, [("at", -1)])
    for coll in (db.mcp_tokens, db.mcp_auth_requests, db.mcp_codes, db.mcp_clients,
                 db.mcp_activity, db.mcp_rate, db.mcp_actions):
        await idx(coll, [("purge_at", 1)], expireAfterSeconds=0)


async def get_settings() -> Dict[str, Any]:
    doc = await db.mcp_settings.find_one({"_id": "mcp"}) or {}
    return {k: doc.get(k, v) for k, v in DEFAULT_SETTINGS.items()}


async def save_settings(changes: Dict[str, Any], user_id: str) -> Dict[str, Any]:
    await db.mcp_settings.update_one(
        {"_id": "mcp"}, {"$set": {**changes, "updated_by": user_id, "updated_at": now()}}, upsert=True)
    return await get_settings()


async def within_rate(key: str, limit: int) -> bool:
    """Fixed one-minute window, shared by all backend workers."""
    minute = now().strftime("%Y%m%d%H%M")
    await db.mcp_rate.update_one(
        {"_id": f"{key}:{minute}"},
        {"$inc": {"n": 1}, "$setOnInsert": {"purge_at": now() + timedelta(minutes=5)}}, upsert=True)
    doc = await db.mcp_rate.find_one({"_id": f"{key}:{minute}"})
    return doc["n"] <= limit


async def create_connection(user: Dict[str, Any], name: str, kind: str, scopes, client_id: Optional[str] = None):
    conn = {
        "connection_id": new_id("mcpc"), "user_id": user["user_id"], "user_name": user.get("name"),
        "name": name, "kind": kind, "scopes": [s for s in SCOPES if s in scopes],
        "client_id": client_id, "created_at": now(), "last_used_at": None, "revoked_at": None,
    }
    await db.mcp_connections.insert_one(dict(conn))
    return conn


async def issue_token(connection_id: str, kind: str, ttl: Optional[timedelta]) -> str:
    raw = f"mhu_{kind}_{secrets.token_urlsafe(40)}"
    expires = now() + ttl if ttl else None
    doc = {"hash": sha(raw), "kind": kind, "connection_id": connection_id,
           "created_at": now(), "expires_at": expires}
    if expires:
        doc["purge_at"] = expires + timedelta(days=1)
    await db.mcp_tokens.insert_one(doc)
    return raw


async def revoke_connection(connection_id: str):
    await db.mcp_connections.update_one(
        {"connection_id": connection_id, "revoked_at": None}, {"$set": {"revoked_at": now()}})
    await db.mcp_tokens.delete_many({"connection_id": connection_id})
    await db.mcp_actions.update_many(
        {"connection_id": connection_id, "status": "pending"}, {"$set": {"status": "cancelled"}})


async def load_allowed_user(user_id: str, settings: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    user = await db.users.find_one({"user_id": user_id}, {"_id": 0})
    if not user or not user.get("is_active", True) or user.get("role") not in settings["allowed_roles"]:
        return None
    return user


async def authenticate(raw: str) -> Optional[Dict[str, Any]]:
    """The connection behind a bearer token, or None. Checked on every request,
    so switching the connector off, revoking it, deactivating the user or
    changing their role takes effect at once."""
    tok = await db.mcp_tokens.find_one({"hash": sha(raw), "kind": {"$in": ["access", "personal"]}})
    if not tok or (tok.get("expires_at") and aware(tok["expires_at"]) <= now()):
        return None
    conn = await db.mcp_connections.find_one(
        {"connection_id": tok["connection_id"], "revoked_at": None}, {"_id": 0})
    if not conn:
        return None
    settings = await get_settings()
    if not settings["enabled"]:
        return None
    user = await load_allowed_user(conn["user_id"], settings)
    if not user:
        return None
    await db.mcp_connections.update_one(
        {"connection_id": conn["connection_id"]}, {"$set": {"last_used_at": now()}})
    return {"connection": conn, "user": user, "settings": settings,
            "can_write": settings["allow_actions"] and WRITE in conn["scopes"]}


async def log_activity(ctx: Dict[str, Any], tool: str, summary: str, ok: bool):
    try:
        await db.mcp_activity.insert_one({
            "at": now(), "connection_id": ctx["connection"]["connection_id"],
            "connection_name": ctx["connection"]["name"], "user_id": ctx["user"]["user_id"],
            "user_name": ctx["user"].get("name"), "tool": tool, "summary": summary[:300], "ok": ok,
            "purge_at": now() + timedelta(days=90)})
    except Exception as e:
        logger.warning(f"MCP activity log failed: {e}")
