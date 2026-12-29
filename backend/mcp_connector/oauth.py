"""OAuth 2.1 authorization server for the MCP connector.

The AI app registers itself, sends the user here, the user signs in to the ERP
and allows it on /mcp/authorize, and the app swaps a one-time code (PKCE) for
tokens. The ERP password is never seen by the AI app.
"""
import base64
import hashlib
import hmac
import secrets
from datetime import timedelta
from typing import List, Optional
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel

from core.database import db
from core.deps import create_audit_log, get_current_user
from . import store
from .store import BASE_URL, READ, RESOURCE_URL, SCOPES, WRITE, aware, now, sha

router = APIRouter(prefix="/mcp-auth", tags=["MCP Connector"])

# Only these may register themselves. Any other app needs a client created in
# Settings > MCP Connector, so a stranger's site cannot pose as "Claude".
TRUSTED_REDIRECT_HOSTS = {
    "claude.ai", "claude.com", "chatgpt.com", "chat.openai.com",
    "vertexaisearch.cloud.google.com", "gemini.google.com", "vscode.dev",
}
LOOPBACK = {"localhost", "127.0.0.1", "::1"}
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}


def oauth_error(code: str, text: str, status: int = 400, headers=None):
    return JSONResponse({"error": code, "error_description": text}, status, {**NO_STORE, **(headers or {})})


def valid_redirect(uri: str, trusted_only: bool) -> bool:
    try:
        u = urlsplit(uri)
        host = u.hostname
        u.port
    except ValueError:
        return False
    if not host or u.fragment or u.username or u.password or "\\" in uri:
        return False
    if u.scheme == "http":
        return host in LOOPBACK
    return u.scheme == "https" and (not trusted_only or host in TRUSTED_REDIRECT_HOSTS)


def redirect_matches(uri: str, registered: List[str]) -> bool:
    if uri in registered:
        return True
    # Desktop and CLI apps listen on a random local port (RFC 8252, 7.3).
    if not valid_redirect(uri, False):
        return False
    u = urlsplit(uri)
    if u.scheme != "http" or u.hostname not in LOOPBACK:
        return False
    return any((r.scheme, r.hostname, r.path, r.query) == (u.scheme, u.hostname, u.path, u.query)
               for r in map(urlsplit, registered))


def with_params(uri: str, **params) -> str:
    query = urlencode({k: v for k, v in params.items() if v is not None})
    return f"{uri}{'&' if urlsplit(uri).query else '?'}{query}"


# ---- Discovery (nginx sends /.well-known/oauth-* here) ----

@router.get("/wk/authorization-server{rest:path}")
async def authorization_server_metadata(rest: str = ""):
    return {
        "issuer": BASE_URL,
        "authorization_endpoint": f"{BASE_URL}/api/mcp-auth/authorize",
        "token_endpoint": f"{BASE_URL}/api/mcp-auth/token",
        "registration_endpoint": f"{BASE_URL}/api/mcp-auth/register",
        "revocation_endpoint": f"{BASE_URL}/api/mcp-auth/revoke",
        "scopes_supported": SCOPES,
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "code_challenge_methods_supported": ["S256"],
        "authorization_response_iss_parameter_supported": True,
    }


@router.get("/wk/protected-resource{rest:path}")
async def protected_resource_metadata(rest: str = ""):
    return {
        "resource": RESOURCE_URL,
        "resource_name": "My Home USB ERP",
        "authorization_servers": [BASE_URL],
        "scopes_supported": SCOPES,
        "bearer_methods_supported": ["header"],
    }


# ---- Clients ----

async def create_client(name: str, redirect_uris: List[str], auth_method: str, manual: bool):
    secret = None if auth_method == "none" else f"mhu_secret_{secrets.token_urlsafe(32)}"
    client = {
        "client_id": store.new_id("mcpapp"), "name": name, "redirect_uris": redirect_uris,
        "auth_method": auth_method, "secret_hash": sha(secret) if secret else None,
        "manual": manual, "created_at": now(),
    }
    if not manual:
        # Kept for good once somebody allows it; otherwise forgotten.
        client["purge_at"] = now() + timedelta(days=1)
    await db.mcp_clients.insert_one(dict(client))
    return client, secret


@router.post("/register")
async def register(request: Request):
    if not (await store.get_settings())["enabled"]:
        return oauth_error("access_denied", "The MCP connector is switched off", 403)
    ip = request.headers.get("x-real-ip") or (request.client.host if request.client else "?")
    if not await store.within_rate(f"register:{ip}", 20):
        return oauth_error("temporarily_unavailable", "Too many registrations, try again in a minute", 429)
    try:
        data = await request.json()
    except ValueError:
        data = None
    if not isinstance(data, dict):
        return oauth_error("invalid_client_metadata", "Expected a JSON object")
    uris = data.get("redirect_uris")
    if not isinstance(uris, list) or not 0 < len(uris) <= 10 or not all(
            isinstance(u, str) and len(u) < 1000 and valid_redirect(u, True) for u in uris):
        return oauth_error(
            "invalid_redirect_uri",
            "This app's address is not on the trusted list. Ask the Super Admin to create an "
            "OAuth client for it in Settings > MCP Connector.")
    method = data.get("token_endpoint_auth_method") or "client_secret_basic"
    if method not in ("none", "client_secret_post", "client_secret_basic"):
        return oauth_error("invalid_client_metadata", "Unsupported token_endpoint_auth_method")
    name = str(data.get("client_name") or "AI app")[:80]
    client, secret = await create_client(name, uris, method, manual=False)
    out = {
        "client_id": client["client_id"], "client_id_issued_at": int(client["created_at"].timestamp()),
        "client_name": name, "redirect_uris": uris, "token_endpoint_auth_method": method,
        "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
        "scope": " ".join(SCOPES),
    }
    if secret:
        out.update(client_secret=secret, client_secret_expires_at=0)
    return JSONResponse(out, 201, NO_STORE)


# ---- Authorize ----

@router.get("/authorize")
async def authorize(
    client_id: str = "", redirect_uri: str = "", response_type: str = "", state: Optional[str] = None,
    code_challenge: Optional[str] = None, code_challenge_method: Optional[str] = None,
    scope: Optional[str] = None, resource: Optional[str] = None,
):
    client = await db.mcp_clients.find_one({"client_id": client_id}, {"_id": 0})
    # Never redirect to an address that has not been checked.
    if not client:
        return oauth_error("invalid_client", "Unknown app. Remove the connector in the AI app and add it again.")
    if not redirect_uri and len(client["redirect_uris"]) == 1:
        redirect_uri = client["redirect_uris"][0]
    if not redirect_matches(redirect_uri, client["redirect_uris"]):
        return oauth_error("invalid_request", "redirect_uri does not match the registered app")

    def fail(code, text):
        return RedirectResponse(with_params(
            redirect_uri, error=code, error_description=text, state=state, iss=BASE_URL), 302, NO_STORE)

    if not (await store.get_settings())["enabled"]:
        return fail("access_denied", "The MCP connector is switched off")
    if response_type != "code":
        return fail("unsupported_response_type", "Only response_type=code is supported")
    if code_challenge:
        if code_challenge_method != "S256":
            return fail("invalid_request", "code_challenge_method must be S256")
    elif not (client["manual"] and client["secret_hash"]):
        return fail("invalid_request", "PKCE code_challenge is required")
    if resource and resource.rstrip("/") not in (RESOURCE_URL, BASE_URL):
        return fail("invalid_target", "Unknown resource")
    wanted = [s for s in SCOPES if s in (scope or "").split()] or SCOPES
    request_id = secrets.token_urlsafe(32)
    await db.mcp_auth_requests.insert_one({
        "request_id": request_id, "client_id": client_id, "redirect_uri": redirect_uri, "state": state,
        "code_challenge": code_challenge, "scopes": wanted,
        "expires_at": now() + timedelta(minutes=15), "purge_at": now() + timedelta(hours=1)})
    return RedirectResponse(f"{BASE_URL}/mcp/authorize?request_id={request_id}", 302, NO_STORE)


async def _open_request(request_id: str):
    req = await db.mcp_auth_requests.find_one({"request_id": request_id}, {"_id": 0})
    client = await db.mcp_clients.find_one({"client_id": req["client_id"]}, {"_id": 0}) if req else None
    if not req or not client or aware(req["expires_at"]) <= now():
        raise HTTPException(404, "This request has expired. Start again from the AI app.")
    return req, client


@router.get("/requests/{request_id}")
async def consent_details(request_id: str, user=Depends(get_current_user)):
    req, client = await _open_request(request_id)
    settings = await store.get_settings()
    return {
        "client_name": client["name"], "redirect_host": urlsplit(req["redirect_uri"]).hostname,
        "can_write": WRITE in req["scopes"] and settings["allow_actions"],
        "approval_mode": settings["approval_mode"],
        "allowed": settings["enabled"] and user.role in settings["allowed_roles"],
        "user": {"name": user.name, "email": user.email, "role": user.role},
    }


class ConsentDecision(BaseModel):
    approve: bool
    allow_actions: bool = False


@router.post("/requests/{request_id}/decision")
async def consent_decision(request_id: str, data: ConsentDecision, request: Request,
                           user=Depends(get_current_user)):
    # The session cookie is SameSite=None, so check the exact page this came
    # from: another site must not be able to press Allow for the user.
    allowed = {BASE_URL, BASE_URL.replace("://", "://www.", 1)}
    if request.headers.get("origin") not in allowed:
        raise HTTPException(403, "Open this page on the ERP website and try again")
    req, client = await _open_request(request_id)
    settings = await store.get_settings()
    if data.approve and not (settings["enabled"] and user.role in settings["allowed_roles"]):
        raise HTTPException(403, "Your role is not allowed to connect AI apps")
    # One use only, even if the button is pressed twice.
    if not await db.mcp_auth_requests.find_one_and_delete({"request_id": request_id}):
        raise HTTPException(409, "Already answered")
    back = {"state": req["state"], "iss": BASE_URL}
    if not data.approve:
        return {"redirect_url": with_params(req["redirect_uri"], error="access_denied", **back)}
    scopes = [READ] + ([WRITE] if data.allow_actions and WRITE in req["scopes"] else [])
    code = secrets.token_urlsafe(40)
    await db.mcp_codes.insert_one({
        "hash": sha(code), "client_id": client["client_id"], "redirect_uri": req["redirect_uri"],
        "code_challenge": req["code_challenge"], "scopes": scopes, "user_id": user.user_id,
        "expires_at": now() + timedelta(minutes=5), "purge_at": now() + timedelta(hours=1)})
    await db.mcp_clients.update_one({"client_id": client["client_id"]}, {"$unset": {"purge_at": ""}})
    await create_audit_log(user.user_id, "approve", "mcp_connection", client["client_id"],
                           {"client_name": client["name"], "scopes": " ".join(scopes)})
    return {"redirect_url": with_params(req["redirect_uri"], code=code, **back)}


# ---- Tokens ----

async def _client_from(request: Request, form):
    client_id, secret = form.get("client_id"), form.get("client_secret")
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("basic "):
        from urllib.parse import unquote_plus
        try:
            a, b = base64.b64decode(auth[6:]).decode().split(":", 1)
            client_id, secret = unquote_plus(a), unquote_plus(b)
        except ValueError:
            return None
    client = await db.mcp_clients.find_one({"client_id": str(client_id or "")}, {"_id": 0})
    if not client:
        return None
    if client["secret_hash"] and not hmac.compare_digest(client["secret_hash"], sha(str(secret or ""))):
        return None
    return client


async def _token_reply(conn):
    cid = conn["connection_id"]
    return JSONResponse({
        "access_token": await store.issue_token(cid, "access", store.ACCESS_TOKEN_TTL),
        "token_type": "Bearer", "expires_in": int(store.ACCESS_TOKEN_TTL.total_seconds()),
        "refresh_token": await store.issue_token(cid, "refresh", store.REFRESH_TOKEN_TTL),
        "scope": " ".join(conn["scopes"]),
    }, headers=NO_STORE)


@router.post("/token")
async def token(request: Request):
    form = await request.form()
    client = await _client_from(request, form)
    if not client:
        return oauth_error("invalid_client", "Unknown app or wrong secret", 401,
                           {"WWW-Authenticate": 'Basic realm="mcp"'})
    settings = await store.get_settings()
    if not settings["enabled"]:
        return oauth_error("invalid_grant", "The MCP connector is switched off")
    grant = form.get("grant_type")

    if grant == "authorization_code":
        code = await db.mcp_codes.find_one_and_delete({"hash": sha(str(form.get("code") or ""))})
        if (not code or code["client_id"] != client["client_id"] or aware(code["expires_at"]) <= now()
                or (form.get("redirect_uri") or code["redirect_uri"]) != code["redirect_uri"]):
            return oauth_error("invalid_grant", "The code is wrong, used or expired")
        if code["code_challenge"]:
            digest = hashlib.sha256(str(form.get("code_verifier") or "").encode()).digest()
            challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
            if not hmac.compare_digest(challenge.encode(), code["code_challenge"].encode()):
                return oauth_error("invalid_grant", "PKCE check failed")
        user = await store.load_allowed_user(code["user_id"], settings)
        if not user:
            return oauth_error("invalid_grant", "This user may not connect AI apps")
        conn = await store.create_connection(user, client["name"], "oauth", code["scopes"], client["client_id"])
        return await _token_reply(conn)

    if grant == "refresh_token":
        h = sha(str(form.get("refresh_token") or ""))
        tok = await db.mcp_tokens.find_one({"hash": h, "kind": "refresh"})
        conn = await db.mcp_connections.find_one(
            {"connection_id": tok["connection_id"], "revoked_at": None}, {"_id": 0}) if tok else None
        if not conn or conn["client_id"] != client["client_id"] or aware(tok["expires_at"]) <= now():
            return oauth_error("invalid_grant", "The refresh token is wrong or expired")
        used = tok.get("used_at")
        if used and aware(used) + store.REFRESH_RETRY_WINDOW < now():
            # An old token turning up again means a copy leaked.
            await store.revoke_connection(conn["connection_id"])
            return oauth_error("invalid_grant", "The refresh token was already used")
        if not await store.load_allowed_user(conn["user_id"], settings):
            return oauth_error("invalid_grant", "This user may not connect AI apps")
        await db.mcp_tokens.update_one({"hash": h, "used_at": None}, {"$set": {"used_at": now()}})
        return await _token_reply(conn)

    return oauth_error("unsupported_grant_type", "Use authorization_code or refresh_token")


@router.post("/revoke")
async def revoke(request: Request):
    form = await request.form()
    client = await _client_from(request, form)
    if not client:
        return oauth_error("invalid_client", "Unknown app or wrong secret", 401)
    tok = await db.mcp_tokens.find_one({"hash": sha(str(form.get("token") or ""))})
    if tok and await db.mcp_connections.find_one(
            {"connection_id": tok["connection_id"], "client_id": client["client_id"]}):
        await store.revoke_connection(tok["connection_id"])
    return JSONResponse({}, headers=NO_STORE)
