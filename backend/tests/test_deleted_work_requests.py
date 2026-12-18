"""Regression tests: an Additional Work payment request whose work was deleted.

Mr Divakaran: the old "Underground water sump" was deleted while money sat on
its payment request. Deleting that income put the request back to "pending",
and CRE later collected 1,20,000 on it - counted in Total Income, but shown
under no Additional Work row.

    python -m pytest tests/test_deleted_work_requests.py -q
"""
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from routes.projects import _is_workless_addition_stage, _money_on_costs_warning  # noqa: E402


def gone(stage, costs=(), sections=(), stages=()):
    return _is_workless_addition_stage({"stage_id": "ps1", "is_addition": True, **stage},
                                       set(costs), set(sections), set(stages))


def test_request_with_its_links_cleared_is_workless():
    assert gone({"linked_addition_id": None, "linked_addition_ids": []})


def test_request_pointing_at_a_deleted_row_is_workless():
    assert gone({"linked_addition_id": "ac_old"}, costs=["ac_new"])


def test_request_with_a_live_row_is_kept():
    assert not gone({"linked_addition_id": "ac1"}, costs=["ac1"])
    assert not gone({"linked_addition_ids": ["ac_old", "ac1"]}, costs=["ac1"])


def test_section_request_lives_while_the_section_has_rows():
    stage = {"linked_section_id": "asec1", "linked_addition_ids": [], "linked_addition_id": None}
    assert not gone(stage, sections=["asec1"])
    assert gone(stage, sections=["asec2"])


def test_row_pointing_back_at_the_request_keeps_it():
    assert not gone({"linked_addition_id": None}, stages=["ps1"])


def test_legacy_request_without_any_link_is_left_alone():
    assert not gone({})


def test_normal_stage_is_never_workless():
    assert not _is_workless_addition_stage({"stage_id": "ps1", "linked_addition_id": None}, set(), set(), set())


def test_warning_names_the_money_and_the_work():
    msg = _money_on_costs_warning([{"stage_name": "Sump", "amount_received": 98638}])
    assert "98,638" in msg and "Sump" in msg
