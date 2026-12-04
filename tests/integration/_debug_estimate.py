import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from genlayer_py.transactions.fees import (  # noqa: E402
    CALL_KEY_UNNAMED, MESSAGE_ALLOCATION_ROOT_PARENT_INDEX,
    encode_external_message_fee_params,
)

from test_deposit_court_flow import (  # noqa: E402
    CLAIM_ITEMS, CLAIM_URL, MESSAGE_FEE_BUDGET, MOVE_OUT_URL,
    _deploy, _fees, _open_lease, _pick_tenant, _transact,
)


def test_debug_estimate_withdraw(gl_client, default_account, accounts):
    court = _deploy(gl_client)
    tenant = _pick_tenant(accounts, default_account)
    lease_id = _open_lease(gl_client, court, default_account, tenant)
    _transact(gl_client, court, 'submit_checkout', [lease_id, json.dumps([{'url': MOVE_OUT_URL, 'kind': 'page', 'label': 'Move-out report'}]), 'clean'], tenant)
    _transact(gl_client, court, 'file_claim', [lease_id, json.dumps(CLAIM_ITEMS), json.dumps([{'url': CLAIM_URL, 'kind': 'page', 'label': 'Landlord claim dossier'}]), 'claim'], default_account)
    _transact(gl_client, court, 'accept_claim', [lease_id], tenant)
    lease = court.get_lease(args=[lease_id]).call()
    print('BALANCE_CONTRACT', gl_client.get_balance(court.address), flush=True)
    print('REFUND', lease['refund_atto'], 'AWARD', lease['award_total_atto'], flush=True)
    alloc = {
        'messageType': 0,
        'onAcceptance': False,
        'parentIndex': MESSAGE_ALLOCATION_ROOT_PARENT_INDEX,
        'recipient': tenant.address,
        'callKey': CALL_KEY_UNNAMED,
        'budget': '10000000000000000',
        'feeParams': encode_external_message_fee_params({'gasLimit': 21000, 'maxGasPrice': 10 ** 10}),
    }
    try:
        est = gl_client.estimate_transaction_fees_for_write(
            address=court.address, function_name='withdraw', account=tenant,
            args=[lease_id], value=0,
            options={'totalMessageFees': '10000000000000000', 'messageAllocations': [alloc]},
        )
        print('EST_OK', json.dumps(est, default=str), flush=True)
    except Exception as exc:
        print('EST_FAIL', exc, flush=True)
        raise