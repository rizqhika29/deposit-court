"""Localnet helper for DepositCourt.

Wraps the GenLayer simulator (a docker compose stack managed by the
`genlayer` CLI) so the whole team uses the same commands:

    python scripts/localnet.py status
    python scripts/localnet.py start --validators 5
    python scripts/localnet.py stop
    python scripts/localnet.py integration --network localnet

The simulator needs Docker Desktop with the WSL2 backend. Everything else
(studionet) works without a local install.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

RPC_URL = "http://127.0.0.1:4000/api"
CLI_HINT = "Install Docker Desktop with WSL2, reboot, start Docker Desktop, then rerun. See https://docs.genlayer.com/developers/localnet"


def fail(message: str) -> "NoReturn":
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(1)


def genlayer_path() -> str:
    path = shutil.which("genlayer")
    if path is None:
        fail("the genlayer CLI was not found on PATH (npm install -g genlayer)")
    return path


def run_genlayer(args: list[str]) -> int:
    path = genlayer_path()
    command = [path, *args]
    if path.lower().endswith((".cmd", ".bat")):
        command = ["cmd", "/c", *command]
    return subprocess.run(command, check=False).returncode


def require_docker() -> None:
    if shutil.which("docker") is None:
        fail(f"Docker was not found on PATH. {CLI_HINT}")
    probe = subprocess.run(
        ["docker", "info"], capture_output=True, text=True, check=False
    )
    if probe.returncode != 0:
        fail("Docker is installed but the daemon is not running. Start Docker Desktop first.")


def rpc_ready(timeout: float = 2.0) -> bool:
    payload = json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": "eth_chainId", "params": []}
    ).encode()
    request = urllib.request.Request(
        RPC_URL, data=payload, headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status == 200
    except (urllib.error.URLError, OSError, ValueError):
        return False


def wait_for_rpc(minutes: float = 10.0) -> None:
    deadline = time.monotonic() + minutes * 60
    while time.monotonic() < deadline:
        if rpc_ready():
            print(f"localnet is up: {RPC_URL}")
            return
        time.sleep(3)
    fail(f"the localnet RPC did not answer within {minutes:g} minutes")


def cmd_status(_args: argparse.Namespace) -> int:
    if rpc_ready():
        print(f"localnet is up: {RPC_URL}")
        return 0
    print(f"localnet is down ({RPC_URL})")
    return 1


def cmd_start(args: argparse.Namespace) -> int:
    require_docker()
    cli_args = ["up", "--headless", "--numValidators", str(args.validators)]
    if args.reset_db:
        cli_args.append("--reset-db")
    code = run_genlayer(cli_args)
    if code != 0:
        fail(f"genlayer up failed with exit code {code}")
    wait_for_rpc(args.timeout)
    return 0


def cmd_stop(_args: argparse.Namespace) -> int:
    code = run_genlayer(["stop"])
    if code != 0:
        fail(f"genlayer stop failed with exit code {code}")
    print("localnet stopped")
    return 0


def cmd_integration(args: argparse.Namespace) -> int:
    command = [
        sys.executable,
        "-m",
        "pytest",
        "tests/integration",
        "-v",
        "-s",
        "--network",
        args.network,
    ]
    if args.filter:
        command.extend(["-k", args.filter])
    return subprocess.run(command, check=False).returncode


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Manage the DepositCourt GenLayer localnet.")
    sub = parser.add_subparsers(dest="command", required=True)

    status = sub.add_parser("status", help="report whether the localnet RPC answers")
    status.set_defaults(func=cmd_status)

    start = sub.add_parser("start", help="start the simulator and wait for its RPC")
    start.add_argument("--validators", type=int, default=5)
    start.add_argument("--reset-db", action="store_true")
    start.add_argument("--timeout", type=float, default=10.0, help="minutes to wait")
    start.set_defaults(func=cmd_start)

    stop = sub.add_parser("stop", help="stop the simulator")
    stop.set_defaults(func=cmd_stop)

    integration = sub.add_parser("integration", help="run the integration suite")
    integration.add_argument(
        "--network", default="localnet", choices=["localnet", "studionet", "testnet_bradbury"]
    )
    integration.add_argument("--filter", default="", help="pytest -k expression")
    integration.set_defaults(func=cmd_integration)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
