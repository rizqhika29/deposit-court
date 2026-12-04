"""Fixtures for DepositCourt direct-mode tests."""

import json

import pytest

from helpers import (
    APPEAL_FEE,
    DEPOSIT,
    DEPOSIT_COURT_PATH,
    STANDARD,
    default_items,
    evidence,
    file_claim,
    fund_lease,
    make_lease,
    move_out,
    MOVE_IN_URL,
)

# ---------------------------------------------------------------------------
# Windows compatibility patch for genlayer-test 0.30.x
#
# loader._inject_message_to_fd0 dup2()s a temp file onto stdin and then calls
# os.unlink() on it. On Windows the file is still open as fd 0, so unlink
# raises PermissionError (WinError 32) even though message injection already
# succeeded. Swallow that specific error so deploys work on Windows.
# ---------------------------------------------------------------------------

import gltest.direct.loader as _gltest_loader

_inject_message = _gltest_loader._inject_message_to_fd0


def _inject_message_windows(vm):
    try:
        _inject_message(vm)
    except PermissionError:
        pass


_gltest_loader._inject_message_to_fd0 = _inject_message_windows


@pytest.fixture
def court(direct_deploy):
    """Deploy the court with a 0.001 GEN appeal fee."""
    return direct_deploy(DEPOSIT_COURT_PATH, str(APPEAL_FEE))


@pytest.fixture
def lease_id(court, direct_vm, direct_owner, direct_alice):
    """An open lease awaiting the tenant deposit."""
    return make_lease(court, direct_vm, direct_owner, direct_alice)


@pytest.fixture
def funded_id(court, lease_id, direct_vm, direct_alice):
    """A funded lease in the active state."""
    fund_lease(court, direct_vm, direct_alice, lease_id)
    return lease_id


@pytest.fixture
def checkout_id(court, funded_id, direct_vm, direct_alice):
    """A lease whose tenant already recorded the move-out condition."""
    move_out(court, direct_vm, direct_alice, funded_id)
    return funded_id


@pytest.fixture
def claimed_id(court, checkout_id, direct_vm, direct_owner):
    """A lease with a filed deduction claim awaiting the tenant response."""
    file_claim(court, direct_vm, direct_owner, checkout_id)
    return checkout_id