"""Labour "Suspense by cheque" chips (Accounts > Suspense A/c > Labour > View).

    python -m pytest tests/test_labour_suspense_by_cheque.py -q
"""
import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from routes import projects  # noqa: E402
from routes.projects import labour_suspense_by_cheque as chips  # noqa: E402


def _row(lid, kind, amount, date, cheque=None, reverses=None):
    return {"ledger_id": lid, "type": kind, "amount": amount, "date": date,
            "cheque_no": cheque, "reversed_ledger_id": reverses}


def _d(rows):
    return {c["label"]: c["balance"] for c in chips(rows)}


def test_one_cheque():
    assert chips([_row("a", "credit", 3000, "2026-11-11", "111126")]) == [{"label": "#111126", "balance": 3000.0}]


def test_oldest_cheque_is_spent_first():
    rows = [_row("b", "credit", 1000, "2026-02", "222222"), _row("a", "credit", 500, "2026-01", "111111"),
            _row("c", "debit", 700, "2026-03")]
    assert _d(rows) == {"#222222": 800.0}


def test_fully_spent_shows_nothing():
    assert chips([_row("a", "credit", 500, "1", "111111"), _row("b", "debit", 500, "2")]) == []
    assert chips([]) == []


def test_several_cheques_and_no_cheque():
    rows = [_row("a", "credit", 500, "1", "111111, 222222"), _row("b", "credit", 100, "2")]
    assert _d(rows) == {"#111111 + #222222": 500.0, "Other": 100.0}


def test_bounced_cheque_is_cancelled_not_charged_to_a_good_one():
    rows = [_row("good", "credit", 1000, "1", "111111"), _row("bad", "credit", 400, "2", "222222"),
            _row("void", "debit", 400, "3", reverses="bad")]
    assert _d(rows) == {"#111111": 1000.0}


def test_overspend_stays_visible():
    assert _d([_row("a", "credit", 100, "1", "111111"), _row("b", "debit", 300, "2")]) == {"Other": -200.0}


class _Coll:
    def __init__(self, docs):
        self.docs = docs

    def find(self, *a, **k):
        return self

    async def to_list(self, n):
        return self.docs

    async def find_one(self, *a, **k):
        return self.docs[0] if self.docs else None


def test_endpoint_counts_only_the_rows_the_balance_counts(monkeypatch):
    def led(lid, ref, **kw):
        return {**_row(lid, "credit", 3000, "2026-11-11", "111126"), "contractor_id": "c1", "reference_id": ref, **kw}
    monkeypatch.setattr(projects, "db", SimpleNamespace(
        labour_contractors=_Coll([{"contractor_id": "c1", "name": "Anbu"}]),
        projects=_Coll([]), project_work_orders=_Coll([]),
        recorded_expenses=_Coll([
            {"contractor_id": "c1", "request_id": "pr1", "status": "approved"},
            {"contractor_id": "c1", "request_id": "pr2", "status": "cheque_bounced"}]),
        contractor_suspense_ledger=_Coll([
            led("ok", "pr1"), led("dead", "pr2"), led("other", "pr1", contractor_id="c2"),
            led("rev", "pr1", source_type="expense_delete_reversal"),
            led("ret", "pr1", reversed_by_delete={"at": "x"})])))
    user = SimpleNamespace(role=projects.UserRole.SUPER_ADMIN)
    res = asyncio.run(projects.labour_contractor_payment_ledger("c1", user=user))
    assert res["suspense_by_cheque"] == [{"label": "#111126", "balance": 3000.0}]
