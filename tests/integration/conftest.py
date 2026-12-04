import json
from genlayer_py.provider.provider import GenLayerProvider

_orig = GenLayerProvider._raise_on_error


def _debug(self, resp, ctx):
    if resp.get('error'):
        print('DEBUG_RESP ' + ctx + ' ' + json.dumps(resp, default=str)[:12000], flush=True)
    return _orig(self, resp, ctx)


GenLayerProvider._raise_on_error = _debug
