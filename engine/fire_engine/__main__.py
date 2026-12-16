"""python -m fire_engine [--port 8848] [--door NAME=PORT ...] [--no-warm]   (run from engine/; see apps/fire/run.sh).

With no ``--door`` the engine serves Fire alone on ``--port`` (else FIRE_PORT, else 8848).
``--door fire=8848 --door myapp=8847`` serves each door on its own port, from one process
(fire_engine/doors.py). ``--no-warm`` skips the speech models' warm-up, for a test engine that
won't speak (another app's e2e); the models then load on first use.
``--phone`` turns the phone door on at start (else FIRE_PHONE=1; off by default: Fire's window turns it on),
``--phone-host ADDR`` names its LAN address (FIRE_PHONE_HOST), ``--phone-port`` its port (FIRE_PHONE_PORT,
else 8851): fire_engine/phone_door.py.
"""

from __future__ import annotations

import argparse
import logging
import os

import uvicorn

HOST = "127.0.0.1"


def main() -> int:
    parser = argparse.ArgumentParser(prog="fire_engine", description="Fire: one window and one voice for all your agents")
    parser.add_argument("--port", type=int, default=int(os.environ.get("FIRE_PORT") or 8848),
                        help="Fire's port when no --door is given")
    parser.add_argument("--door", action="append", default=[], metavar="NAME=PORT",
                        help="serve a door on a port; repeat for more doors (e.g. --door fire=8848 --door myapp=8847)")
    parser.add_argument("--no-warm", action="store_true",
                        help="skip the speech models' warm-up (test engines that won't speak); they load on first use")
    parser.add_argument("--phone", action="store_true", help="turn the phone door on at start (fire_engine/phone_door.py)")
    parser.add_argument("--phone-host", metavar="ADDR", help="the phone door's LAN address(es), comma-separated")
    parser.add_argument("--phone-port", type=int, metavar="PORT", help="the phone door's port (default 8851)")
    args = parser.parse_args()
    if args.phone:
        os.environ["FIRE_PHONE"] = "1"
    if args.phone_host:
        os.environ["FIRE_PHONE_HOST"] = args.phone_host
    if args.phone_port:
        os.environ["FIRE_PHONE_PORT"] = str(args.phone_port)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    from fire_engine import preview_mode

    # A development read-only preview (fire_engine/preview_mode.py): never in a shipped build; guarded before anything starts.
    preview_mode.check_start()
    preview_mode.install_guard()
    if not preview_mode.on():
        # Settings the move from the old app's folder left behind (fire_engine/old_state.py), before anything reads them.
        from fire_engine.old_state import carry
        carry()

    from fire_engine.doors import Engine, check_doors, default_doors, extra_doors, parse_doors

    try:
        doors = parse_doors(args.door) if args.door else default_doors(port=args.port)
        if not args.door:  # the data folder's doors.json may add doors (fire_engine/doors.py); none = Fire alone
            doors += extra_doors()
            check_doors(doors)
    except ValueError as exc:
        parser.error(str(exc))
    parent = os.environ.pop("FIRE_PARENT_PID", None)
    if parent:
        import signal
        import threading
        import time

        def watch_parent(parent_pid: int) -> None:
            while os.getppid() == parent_pid:
                time.sleep(0.5)
            os.kill(os.getpid(), signal.SIGTERM)
            time.sleep(4)
            os._exit(1)

        threading.Thread(target=watch_parent, args=(int(parent),), daemon=True).start()
    engine = Engine(doors, warm=not args.no_warm)

    os.environ.pop("FIRE_SESSION_SECRET", None)  # bridges and model workers have their own credentials

    # One server on every door's port: each socket is bound the way uvicorn binds its own.
    config = uvicorn.Config(preview_mode.Gate(engine) if preview_mode.on() else engine, host=HOST, port=doors[0].port, log_level="info", timeout_graceful_shutdown=3)
    server = uvicorn.Server(config)
    from fire_engine.desktop_platform import inherited_socket, serve_http

    inherited = os.environ.pop("FIRE_INHERITED_SOCKET", None) == "1"
    if inherited:
        sockets = [inherited_socket()]
        if sockets[0].getsockname() != (HOST, doors[0].port):
            raise RuntimeError("Unexpected shell socket")
        with open(os.devnull, "rb") as devnull:
            os.dup2(devnull.fileno(), 0)
        for door in doors[1:]:  # extra doors from doors.json: one that can't bind is skipped, never fatal
            try:
                sockets.append(uvicorn.Config(engine, host=HOST, port=door.port, log_level="info").bind_socket())
            except SystemExit:
                logging.getLogger(__name__).warning("engine: door %s: port %s is taken; not served", door.name, door.port)
    else:
        sockets = [uvicorn.Config(engine, host=HOST, port=door.port, log_level="info").bind_socket() for door in doors]
    try:
        serve_http(server, sockets, inherited=inherited)
    except KeyboardInterrupt:  # Ctrl-C: uvicorn has shut down cleanly, then raises it again
        pass
    return 0 if server.started else 3  # uvicorn.run's exit code when startup fails


if __name__ == "__main__":
    raise SystemExit(main())
