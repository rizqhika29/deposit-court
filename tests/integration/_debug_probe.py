import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from genlayer_py.transactions.fees import (
    CALL_KEY_UNNAMED, MESSAGE_ALLOCATION_ROOT_PARENT_INDEX,
    encode_external_message_fee_params, normalize_message_fee_allocations,
)

PROBE = '0x31d7B2E30DEDEC60aa2ffCec0562BC92e44dC7C9'
ROOT = MESSAGE_ALLOCATION_ROOT_PARENT_INDEX


def _est(gl_client, label, account, options):
    try:
        est = gl_client.estimate_transaction_fees_for_write(
            address=PROBE, function_name='send', account=account,
            args=[account.address], value=0, options=options,
        )
        print('RESULT', label, 'OK feeValue=', est.get('feeValue'), 'allocs=', est.get('messageAllocations'), flush=True)
    except Exception as exc:
        print('RESULT', label, 'FAIL', exc, flush=True)


def _variant(gl_client, label, account, gas, price, budget, recipient, call_key=CALL_KEY_UNNAMED):
    raw = [{
        'messageType': 0,
        'onAcceptance': False,
        'parentIndex': ROOT,
        'recipient': recipient,
        'callKey': call_key,
        'budget': budget,
        'feeParams': encode_external_message_fee_params({'gasLimit': gas, 'maxGasPrice': price}),
    }]
    allocs = normalize_message_fee_allocations(raw)
    _est(gl_client, label, account, {'totalMessageFees': budget, 'messageAllocations': allocs})


def test_probe(gl_client, default_account, accounts):
    recipient = default_account.address
    _variant(gl_client, 'gas21000', default_account, 21000, 10 ** 10, '10000000000000000', recipient)
    _variant(gl_client, 'gas1m', default_account, 10 ** 6, 10 ** 9, '10000000000000000', recipient)
    _variant(gl_client, 'gas10m', default_account, 10 ** 7, 10 ** 9, '10000000000000000', recipient)
    _variant(gl_client, 'gas1m-lower', default_account, 10 ** 6, 10 ** 9, '10000000000000000', recipient.lower())
    _variant(gl_client, 'gas1m-budget1', default_account, 10 ** 6, 10 ** 9, '1000000000000', recipient)
