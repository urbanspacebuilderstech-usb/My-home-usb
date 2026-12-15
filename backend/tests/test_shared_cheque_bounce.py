"""A release paid with two cheques writes one excess credit ("111, 222").
Bouncing one of them must cancel that cheque's share, and only that.

Needs a local MongoDB (uses its own throwaway database).
    python -m pytest tests/test_shared_cheque_bounce.py -q
"""
import asyncio
import sys
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import MongoClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from core.models import UserRole  # noqa: E402
from routes import financial, projects  # noqa: E402

URL = "mongodb://localhost:27017"
USER = SimpleNamespace(user_id="u1", name="Tester", role=UserRole.SUPER_ADMIN)
T = "2026-11-28T07:38:34+00:00"


def _run(monkeypatch, scenario, **seed):
    try:
        MongoClient(URL, serverSelectionTimeoutMS=1500).server_info()
    except Exception:
        pytest.skip("no local MongoDB")

    async def go():
        client = AsyncIOMotorClient(URL)
        name = f"test_shared_{uuid.uuid4().hex[:8]}"
        db = client[name]
        monkeypatch.setattr(financial, "db", db)
        monkeypatch.setattr(projects, "db", db)

        async def no_audit(*a, **k):
            return None
        monkeypatch.setattr(financial, "create_audit_log", no_audit)
        try:
            for coll, docs in seed.items():
                await db[coll].insert_many([dict(d) for d in docs])
            return await scenario(db)
        finally:
            await client.drop_database(name)
    return asyncio.run(go())


def _cheque(cid, number, status="bounced"):
    return {"cheque_id": cid, "cheque_number": number, "status": status, "used_for_request_id": "pr1"}


def _alloc(cid, amount, excess=True, at=T):
    return {"cheque_id": cid, "request_id": "pr1", "amount": amount, "created_at": at,
            **({"source": "labour_cheque_excess"} if excess else {})}


def _led(lid, kind, amount, date=T, **kw):
    return {"ledger_id": lid, "contractor_id": "c1", "contractor_name": "Con", "type": kind, "amount": amount,
            "date": date, "reference_id": "pr1",
            "source_type": "cheque_excess" if kind == "credit" else "release", **kw}


def _seed(**over):
    seed = dict(
        cheques=[_cheque("q1", "111", "received"), _cheque("q2", "222")],
        cheque_allocations=[_alloc("q1", 25000, False), _alloc("q2", 20200, False), _alloc("q2", 4800)],
        recorded_expenses=[{"expense_id": f"e{i}", "category": "labour", "contractor_id": "c1",
                            "request_id": f"pr{i}", "status": "approved"} for i in (1, 2)],
        contractor_suspense_ledger=[_led("s1", "credit", 4800, cheque_no="111, 222")])
    return {**seed, **over}


async def _bal():
    return await projects._get_contractor_suspense_balance("c1")


def test_bounce_cancels_the_share_once(monkeypatch):
    async def go(db):
        assert await _bal() == 4800
        for _ in range(2):
            await financial._reverse_cheque_pooled_suspense_credit(_cheque("q2", "222"), USER, False)
        assert await _bal() == 0
    _run(monkeypatch, go, **_seed())


def test_the_good_cheque_has_no_share(monkeypatch):
    async def go(db):
        await financial._reverse_cheque_pooled_suspense_credit(_cheque("q1", "111"), USER, False)
        assert await _bal() == 4800
    _run(monkeypatch, go, **_seed())


def test_both_cheques_bounce(monkeypatch):
    async def go(db):
        await financial._reverse_cheque_pooled_suspense_credit(_cheque("q1", "111"), USER, False)
        assert await _bal() == 3800
        await financial._reverse_cheque_pooled_suspense_credit(_cheque("q2", "222"), USER, False)
        assert await _bal() == 0
    _run(monkeypatch, go, **_seed(cheque_allocations=[_alloc("q1", 1000), _alloc("q2", 3800)]))


def test_unknown_share_is_listed_not_guessed(monkeypatch):
    async def go(db):
        scan = await financial.shared_cheque_bounce_scan(USER)
        assert scan["to_fix"] == [] and scan["needs_manual_check"][0]["credit_ledger_id"] == "s1"
        assert await _bal() == 4800
    _run(monkeypatch, go, **_seed(cheque_allocations=[_alloc("q2", 4800, at="2026-01-01")]))


def test_similar_number_is_not_matched(monkeypatch):
    async def go(db):
        await financial._reverse_cheque_pooled_suspense_credit(_cheque("q2", "22"), USER, False)
        assert await _bal() == 4800
    _run(monkeypatch, go, **_seed())


def test_scan_then_apply(monkeypatch):
    async def go(db):
        before = await db.contractor_suspense_ledger.count_documents({})
        row = (await financial.shared_cheque_bounce_scan(USER))["to_fix"][0]
        assert (row["cancel_amount"], row["balance_now"], row["balance_after"]) == (4800, 4800, 0)
        assert await db.contractor_suspense_ledger.count_documents({}) == before
        with pytest.raises(HTTPException):
            await financial.shared_cheque_bounce_apply("s1", "q2", 9999, USER)
        done = await financial.shared_cheque_bounce_apply("s1", "q2", 4800, USER)
        assert done["balance_verified"] == 0
        assert (await financial.shared_cheque_bounce_scan(USER))["to_fix"] == []
        with pytest.raises(HTTPException):
            await financial.shared_cheque_bounce_apply("s1", "q2", 0, USER)
        assert await db.contractor_suspense_ledger.count_documents({}) == before + 1
    _run(monkeypatch, go, **_seed())


def test_single_cheque_bounce_skips_a_payment_already_taken_back(monkeypatch):
    async def go(db):
        await financial._reverse_cheque_pooled_suspense_credit(_cheque("q2", "222"), USER, False)
        assert await _bal() == 0
    _run(monkeypatch, go, **_seed(contractor_suspense_ledger=[
        _led("s1", "credit", 4800, cheque_no="222"),
        _led("s2", "debit", 4800, "2026-11-29", reference_id="pr2", reversed_by_delete={"at": "x"})]))
