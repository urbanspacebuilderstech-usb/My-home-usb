"""Settings > MCP Connector. Super Admin only."""
from datetime import timedelta
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from core.database import db
from core.deps import create_audit_log, get_current_user
from core.models import UserRole
from . import actions, store
from .erp import ErpError
from .oauth import create_client, valid_redirect
from .store import BASE_URL, READ, RESOURCE_URL, WRITE, now
from .tools import TOOLS

router = APIRouter(prefix="/mcp-admin", tags=["MCP Connector"])
OUTSIDE_ROLES = {"client", "vendor", "prospect"}


async def admin(user=Depends(get_current_user)):
    if user.role != UserRole.SUPER_ADMIN:
        raise HTTPException(403, "Super Admin access required")
    return user


def stamp(doc):
    """Mongo datetimes have no zone; the browser needs one."""
    return {k: store.aware(v).isoformat() if hasattr(v, "isoformat") else v for k, v in doc.items()}


@router.get("/overview")
async def overview(user=Depends(admin)):
    async def rows(coll, query, sort, limit, hide=()):
        cur = coll.find(query, {"_id": 0, "purge_at": 0, **{h: 0 for h in hide}}).sort(sort, -1).limit(limit)
        return [stamp(d) async for d in cur]
    return {
        "url": RESOURCE_URL,
        "authorize_url": f"{BASE_URL}/api/mcp-auth/authorize",
        "token_url": f"{BASE_URL}/api/mcp-auth/token",
        "settings": await store.get_settings(),
        "roles": [r.value for r in UserRole if r.value not in OUTSIDE_ROLES],
        "connections": await rows(db.mcp_connections, {"revoked_at": None}, "created_at", 200),
        "clients": await rows(db.mcp_clients, {"manual": True}, "created_at", 100, ("secret_hash",)),
        "pending_actions": await rows(
            db.mcp_actions, {"status": "pending", "mode": "erp", "expires_at": {"$gt": now()}},
            "created_at", 100, ("steps", "guard")),
        "recent_actions": await rows(
            db.mcp_actions, {"status": {"$in": ["done", "failed", "rejected"]}}, "created_at", 30, ("steps", "guard")),
        "activity": await rows(db.mcp_activity, {}, "at", 50),
        "tools": [{"name": n, "title": t["spec"]["title"], "write": t["write"]} for n, t in TOOLS.items()],
    }


class SettingsChange(BaseModel):
    enabled: Optional[bool] = None
    allow_actions: Optional[bool] = None
    approval_mode: Optional[Literal["chat", "erp"]] = None
    allowed_roles: Optional[List[UserRole]] = None


@router.patch("/settings")
async def change_settings(data: SettingsChange, user=Depends(admin)):
    changes = data.model_dump(exclude_none=True, mode="json")
    if "allowed_roles" in changes:
        roles = set(changes["allowed_roles"])
        if roles & OUTSIDE_ROLES:
            raise HTTPException(400, "Clients, vendors and prospects cannot connect AI apps")
        changes["allowed_roles"] = sorted(roles | {"super_admin"})
    if not changes:
        raise HTTPException(400, "Nothing to change")
    saved = await store.save_settings(changes, user.user_id)
    await create_audit_log(user.user_id, "update", "mcp_settings", None, changes)
    return saved


class NewToken(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    allow_actions: bool = False
    expires_days: Literal[7, 30, 90, 365] = 90


@router.post("/tokens")
async def create_token(data: NewToken, user=Depends(admin)):
    """A token for apps that take a bearer token instead of signing in. Shown once."""
    scopes = [READ] + ([WRITE] if data.allow_actions else [])
    conn = await store.create_connection({"user_id": user.user_id, "name": user.name}, data.name, "token", scopes)
    ttl = timedelta(days=data.expires_days)
    raw = await store.issue_token(conn["connection_id"], "personal", ttl)
    await db.mcp_connections.update_one(
        {"connection_id": conn["connection_id"]}, {"$set": {"expires_at": now() + ttl}})
    await create_audit_log(user.user_id, "create", "mcp_connection", conn["connection_id"],
                           {"name": data.name, "scopes": " ".join(scopes)})
    return {"generated_value": raw, "url": RESOURCE_URL}


@router.delete("/connections/{connection_id}")
async def disconnect(connection_id: str, user=Depends(admin)):
    await store.revoke_connection(connection_id)
    await create_audit_log(user.user_id, "delete", "mcp_connection", connection_id)
    return {"message": "Disconnected"}


class NewClient(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    redirect_uri: str = Field(max_length=1000)


@router.post("/clients")
async def add_client(data: NewClient, user=Depends(admin)):
    """An OAuth client id and secret for apps that cannot register themselves. The secret is shown once."""
    uri = data.redirect_uri.strip()
    if not valid_redirect(uri, trusted_only=False):
        raise HTTPException(400, "The callback URL must start with https:// (or http://localhost)")
    client, secret = await create_client(data.name, [uri], "client_secret_post", manual=True)
    await create_audit_log(user.user_id, "create", "mcp_client", client["client_id"], {"name": data.name})
    return {"client_id": client["client_id"], "client_secret": secret}


@router.delete("/clients/{client_id}")
async def remove_client(client_id: str, user=Depends(admin)):
    await db.mcp_clients.delete_one({"client_id": client_id, "manual": True})
    async for c in db.mcp_connections.find({"client_id": client_id, "revoked_at": None}):
        await store.revoke_connection(c["connection_id"])
    await create_audit_log(user.user_id, "delete", "mcp_client", client_id)
    return {"message": "Removed"}


@router.post("/actions/{action_id}/{decision}")
async def decide_action(action_id: str, decision: Literal["approve", "reject"], user=Depends(admin)):
    action = await db.mcp_actions.find_one({"action_id": action_id, "status": "pending"}, {"_id": 0})
    if not action:
        raise HTTPException(404, "Already handled or expired")
    if decision == "reject":
        await db.mcp_actions.update_one({"action_id": action_id, "status": "pending"}, {
            "$set": {"status": "rejected", "approved_by": user.user_id, "finished_at": now()}})
        return {"status": "rejected"}
    try:
        return await actions.execute(action, user.user_id)
    except ErpError as e:
        raise HTTPException(e.status if e.status < 500 else 502, str(e))
