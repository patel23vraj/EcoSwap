"""Command line: python -m ecoswap [serve | gateway | renew | demo]"""

from __future__ import annotations

import argparse
import json
import time
import urllib.request


def serve(host: str, port: int) -> None:
    import uvicorn
    uvicorn.run("ecoswap.api:app", host=host, port=port)


def gateway(url: str, interval: float, count: int) -> None:
    """Act as the buses' data gateway: send simulated readings to a running EcoSwap server."""
    from .simulator import Gateway, build_fleet

    segments = build_fleet()
    gw = Gateway(segments, seed=11)
    sent = 0
    while count == 0 or sent < count:
        batch = [r.to_dict() for r in gw.tick(segments)]
        req = urllib.request.Request(url.rstrip("/") + "/api/telemetry", data=json.dumps(batch).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req) as resp:
            result = json.loads(resp.read())
        sent += 1
        print(f"batch {sent}: {len(batch)} readings, accepted {result['accepted']}, "
              f"rejected {len(result['rejected'])}, alarms {len(result['alarms'])}")
        time.sleep(interval)


def demo() -> None:
    """Walk through the full loop in the terminal, no server needed."""
    from . import safety
    from .service import FleetService

    s = FleetService()
    print("1. Monitor:", s.tick(24), "after 24 simulated hours")
    flagged = s.decisions()
    print(f"2. Decide: {len(flagged)} segments flagged for replacement")
    first = flagged[0]
    print(f"   {first['segment_id']} (health {first['soh']:.0%}): {first['reasons'][0]}")
    m = s.match(first["segment_id"])
    print(f"3. Match: {m['match']} at {m['match_soh']:.0%} (others average {m['target_soh']:.0%})")
    blocked = s.isolate(first["segment_id"], safety.BusState(charger_connected=True),
                        safety.Technician("Alex", True, True, True))
    print("4. Isolate with charger still plugged in ->", blocked["message"])
    ok = s.isolate(first["segment_id"], safety.BusState(), safety.Technician("Alex", True, True, True))
    print("   Isolate after unplugging ->", ok["message"])
    s.swap(first["segment_id"], m["match"], "Alex")
    print(f"5. Swap done; {first['segment_id']} moved to storage")
    print("6. Route before test ->", s.route(first["segment_id"])["next_step"])
    t = s.lab_test(first["segment_id"])
    print(f"   Lab test {t['segment']['soh_test']:.0%} ->", t["route"]["next_step"])
    print("   Applied ->", s.apply_route(first["segment_id"])["location"])
    print("\nSaving from one swap:", s.fleet()["saving"])


def main() -> None:
    p = argparse.ArgumentParser(prog="ecoswap", description="EcoSwap bus battery segment system")
    sub = p.add_subparsers(dest="cmd", required=True)
    sv = sub.add_parser("serve", help="run the API and web dashboard")
    sv.add_argument("--host", default="127.0.0.1")
    sv.add_argument("--port", type=int, default=8000)
    gw = sub.add_parser("gateway", help="stream simulated bus readings to a running server")
    gw.add_argument("--url", default="http://127.0.0.1:8000")
    gw.add_argument("--interval", type=float, default=2.0)
    gw.add_argument("--count", type=int, default=0, help="batches to send (0 = forever)")
    sub.add_parser("renew", help="run the RENEW challenge comparison")
    sub.add_parser("demo", help="walk through the full loop in the terminal")
    a = p.parse_args()
    if a.cmd == "serve":
        serve(a.host, a.port)
    elif a.cmd == "gateway":
        gateway(a.url, a.interval, a.count)
    elif a.cmd == "renew":
        from .renew import print_report
        print_report()
    else:
        demo()


if __name__ == "__main__":
    main()
