"""Call the ERP's own API as the connected user.

Every MCP tool goes through the same routes the web app uses, so the role
checks, validation, notifications and side effects are the ones already in
place. The caller is passed in the ASGI scope (core/deps.py reads it), which
an HTTP client has no way to set.
"""
import json
import re
from typing import Any, Dict, Optional
from urllib.parse import quote

import httpx

SECRET_KEY = re.compile(
    r"passw|secret|token|totp|api_?key|sync_?key|private_?key|credential|cookie|"
    r"(^|_)(otp|pin|cvv|pan|ifsc|hash)(_|$)|aadha?ar|pan_?(no|num|card)|"
    r"(account|acc|ac|a/c)_?(no|num|number)$|ip_address|user_agent", re.I)
MAX_STRING = 2000


class ErpError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def clean(value: Any) -> Any:
    """Drop credentials and bank / ID numbers, and cut embedded files short."""
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items() if not SECRET_KEY.search(str(k))}
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, str):
        if value.startswith("data:"):
            return "[file omitted]"
        if len(value) > MAX_STRING:
            return value[:MAX_STRING] + "... [cut]"
    return value


def seg(value: str) -> str:
    """One path segment; an id can never reach another route."""
    value = str(value)
    if value in ("", ".", ".."):
        raise ErpError(400, "Invalid id")
    return quote(value, safe="")


async def call(user_id: str, method: str, path: str, params: Optional[Dict] = None,
               body: Any = None) -> Any:
    from server import app

    async def as_user(scope, receive, send):
        scope["erp_mcp_user_id"] = user_id
        await app(scope, receive, send)

    transport = httpx.ASGITransport(app=as_user, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://erp.internal") as client:
        r = await client.request(
            method, f"/api{path}", json=body,
            params={k: v for k, v in (params or {}).items() if v is not None},
            headers={"accept-encoding": "identity"})
    try:
        data = r.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        data = None
    if r.status_code >= 400:
        detail = data.get("detail") if isinstance(data, dict) else None
        if r.status_code >= 500 or not detail:
            detail = detail or f"The ERP returned an error ({r.status_code})"
        raise ErpError(r.status_code, detail if isinstance(detail, str) else json.dumps(detail))
    if data is None and r.content:
        raise ErpError(400, "This report is a file, not data")
    return clean(data)
