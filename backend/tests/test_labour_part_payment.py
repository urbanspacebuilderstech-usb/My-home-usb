"""Labour RAB part payments (Accounts > Approvals > Labour Work Order).

Nov 30 2026 — the Accountant could only release a RAB in full: Pushpanathan
RAB-01 (16,659) could not go out as 16,650 now and 9 later. A RAB can now be
released in parts; a part-paid RAB stays planning_approved, listed under the
Partial Payment tab, until the part that clears it.

Rules under test:
  • the balance owed is the bill less what has been part-paid
  • part-paid money moves from a stage's pending to its released, so the
    stage balance (total - released - pending) does not move
  • one part is shared across a multi-stage bill's siblings by what each
    still owes, and the shares add up exactly
  • taking one part back (send-back, bounce) re-opens only that part's
    money, never the whole bill, and never the same row twice

    python -m pytest tests/test_labour_part_payment.py -q
"""
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from routes.projects import (  # noqa: E402
    allocate_installment, merge_installments, rab_outstanding_amount, rab_partial_paid,
    split_row_allocations, stage_payment_rollups,
)
from routes.financial import apply_installment_reversal  # noqa: E402

NOW = "2026-11-30T10:00:00+00:00"


def _wo(*prs, stage_amount=100000.0, paid=0.0):
    return {"work_order_id": "wo_1", "paid_amount": paid,
            "stages": [{"stage_id": "st_1", "amount": stage_amount, "payment_requests": list(prs)}]}


# --- what is owed -------------------------------------------------------------

def test_balance_is_the_bill_less_part_payments():
    pr = {"status": "planning_approved", "amount": 16659.0, "partial_paid_amount": 16650.0}
    assert rab_partial_paid(pr) == 16650.0
    assert rab_outstanding_amount(pr) == 9.0


def test_part_payment_counts_only_while_the_rab_is_open():
    # Cleared: approved_amount carries it; a stale figure must not count twice.
    pr = {"status": "approved", "amount": 50000.0, "approved_amount": 50000.0, "partial_paid_amount": 20000.0}
    assert rab_partial_paid(pr) == 0.0


def test_part_payment_after_a_bounce_reopen_works_off_the_reopened_amount():
    pr = {"status": "planning_approved", "amount": 100000.0, "reopened_amount": 90000.0,
          "partial_paid_amount": 40000.0}
    assert rab_outstanding_amount(pr) == 50000.0


def test_never_owes_less_than_nothing():
    pr = {"status": "planning_approved", "amount": 1000.0, "partial_paid_amount": 1000.4}
    assert rab_outstanding_amount(pr) == 0.0


# --- stage rollups ------------------------------------------------------------

def test_part_payment_moves_from_pending_to_released_and_balance_holds():
    stage = {"amount": 100000.0, "payment_requests": [
        {"status": "approved", "amount": 30000.0, "approved_amount": 30000.0},
        {"status": "planning_approved", "amount": 50000.0, "partial_paid_amount": 20000.0},
        {"status": "requested", "amount": 10000.0},
        {"status": "rejected", "amount": 99999.0},
    ]}
    released, pending = stage_payment_rollups(stage)
    assert released == 50000.0          # 30,000 + 20,000 part-paid
    assert pending == 40000.0           # 30,000 still owed + 10,000 requested
    assert stage["amount"] - released - pending == 10000.0   # as without the part payment


def test_rollups_without_part_payments_match_the_old_formula():
    prs = [{"status": "approved", "amount": 5000.0, "approved_amount": 5000.0},
           {"status": "planning_approved", "amount": 7000.0},
           {"status": "pm_approved", "amount": 1000.0}]
    old_released = sum(p.get("approved_amount", 0) for p in prs if p["status"] == "approved")
    old_pending = sum(p["amount"] for p in prs if p["status"] in ("requested", "pm_approved", "qc_approved", "planning_approved"))
    assert stage_payment_rollups({"payment_requests": prs}) == (old_released, old_pending)


# --- sharing a part across a multi-stage bill ---------------------------------

def test_one_part_is_shared_by_what_each_stage_owes_and_adds_up():
    shares = allocate_installment([29900.0, 28380.0, 55000.0], 50000.0)
    assert round(sum(shares), 2) == 50000.0
    assert shares[0] < shares[2] and shares[1] < shares[0]


def test_paying_the_whole_balance_clears_every_stage_exactly():
    owed = [1234.56, 789.01, 3333.33]
    assert allocate_installment(owed, round(sum(owed), 2)) == owed


def test_single_stage_takes_the_whole_part():
    assert allocate_installment([16659.0], 16650.0) == [16650.0]


def test_row_shares_add_up_to_the_row():
    allocs = [{"request_id": "a", "amount": 13187.0}, {"request_id": "b", "amount": 12517.0},
              {"request_id": "c", "amount": 24296.0}]
    rows = split_row_allocations(20000.0, 50000.0, allocs)
    assert round(sum(r["amount"] for r in rows), 2) == 20000.0
    assert [r["request_id"] for r in rows] == ["a", "b", "c"]


def test_merge_installments_sums_sibling_shares():
    a = {"partial_payments": [{"installment_id": "i1", "installment_no": 1, "allocated_amount": 600.0, "paid_at": "1"}]}
    b = {"partial_payments": [{"installment_id": "i1", "installment_no": 1, "allocated_amount": 400.0, "paid_at": "1"},
                              {"installment_id": "i2", "installment_no": 2, "allocated_amount": 50.0, "paid_at": "2"}]}
    merged = merge_installments([a, b])
    assert [(m["installment_id"], m["amount"]) for m in merged] == [("i1", 1000.0), ("i2", 50.0)]


# --- taking one part back -----------------------------------------------------

def test_send_back_of_a_part_on_an_open_bill_returns_only_that_part():
    pr = {"request_id": "pr_1", "status": "planning_approved", "amount": 16659.0,
          "partial_paid_amount": 16650.0,
          "partial_payments": [{"installment_id": "i1", "allocated_amount": 16650.0}]}
    wo = _wo(pr, paid=16650.0)
    row = {"expense_id": "exp_1", "amount": 16650.0, "installment_id": "i1",
           "installment_allocations": [{"request_id": "pr_1", "amount": 16650.0}]}
    res = apply_installment_reversal(wo, row, 16650.0, NOW, "u1", "sent_back")
    assert res["amount"] == 16650.0
    assert pr["status"] == "planning_approved"
    assert rab_outstanding_amount(pr) == 16659.0
    assert pr["partial_payments"][0]["status"] == "reversed"
    assert wo["paid_amount"] == 0.0


def test_bounce_of_one_part_of_a_cleared_bill_reopens_just_that_part():
    """60,000 cash + 40,000 cheque paid in two parts; the cheque bounces.
    40,000 is owed again — not 1,00,000 — and the cash part stays paid."""
    pr = {"request_id": "pr_1", "status": "approved", "amount": 100000.0, "approved_amount": 100000.0,
          "paid_installments": [{"installment_id": "i1", "allocated_amount": 60000.0},
                                {"installment_id": "i2", "allocated_amount": 40000.0}]}
    wo = _wo(pr, paid=100000.0)
    row = {"expense_id": "exp_2", "amount": 40000.0, "installment_id": "i2",
           "installment_allocations": [{"request_id": "pr_1", "amount": 40000.0}]}
    res = apply_installment_reversal(wo, row, 40000.0, NOW, None, "cheque_bounced")
    assert res["reopened"] == ["pr_1"]
    assert pr["status"] == "planning_approved"
    assert rab_partial_paid(pr) == 60000.0
    assert rab_outstanding_amount(pr) == 40000.0
    assert wo["paid_amount"] == 60000.0
    released, pending = stage_payment_rollups(wo["stages"][0])
    assert (released, pending) == (60000.0, 40000.0)


def test_the_same_row_is_never_taken_back_twice():
    pr = {"request_id": "pr_1", "status": "planning_approved", "amount": 10000.0,
          "partial_paid_amount": 6000.0, "partial_payments": [{"installment_id": "i1", "allocated_amount": 6000.0}]}
    wo = _wo(pr, paid=6000.0)
    row = {"expense_id": "exp_1", "amount": 6000.0, "installment_id": "i1",
           "installment_allocations": [{"request_id": "pr_1", "amount": 6000.0}]}
    apply_installment_reversal(wo, row, 6000.0, NOW, None, "cheque_bounced")
    again = apply_installment_reversal(wo, row, 6000.0, NOW, None, "cheque_bounced")
    assert again["skipped"] is True and again["amount"] == 0.0
    assert rab_partial_paid(pr) == 0.0
    assert wo["paid_amount"] == 0.0


def test_multi_stage_part_comes_back_off_each_stage_by_its_share():
    a = {"request_id": "a", "status": "planning_approved", "amount": 30000.0, "partial_paid_amount": 6000.0}
    b = {"request_id": "b", "status": "planning_approved", "amount": 20000.0, "partial_paid_amount": 4000.0}
    wo = {"paid_amount": 10000.0, "stages": [
        {"stage_id": "s1", "amount": 30000.0, "payment_requests": [a]},
        {"stage_id": "s2", "amount": 20000.0, "payment_requests": [b]},
    ]}
    row = {"expense_id": "exp_1", "amount": 10000.0, "installment_id": "i1",
           "installment_allocations": [{"request_id": "a", "amount": 6000.0}, {"request_id": "b", "amount": 4000.0}]}
    apply_installment_reversal(wo, row, 5000.0, NOW, None, "cheque_bounced")   # half the row bounced
    assert (rab_partial_paid(a), rab_partial_paid(b)) == (3000.0, 2000.0)
    assert wo["paid_amount"] == 5000.0
