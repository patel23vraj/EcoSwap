"""The RENEW challenge test: six fictional used batteries, two projects, two versions of the rules.

- Baseline trusts the reported energy only.
- EcoSwap asks the same four questions as routing.py, in the same order.
"""

from __future__ import annotations

PROJECTS = [  # highest requirement first
    ("Community greenhouse (solar storage)", 4.0),
    ("Tool library (backup power)", 2.0),
]

RECORDS = [
    {"id": "R-01", "reported_kwh": 5.0, "report_kwh": None, "missing": [], "note": "Test report and usage history on file"},
    {"id": "R-02", "reported_kwh": 2.6, "report_kwh": None, "missing": [], "note": "Test report and usage history on file"},
    {"id": "R-03", "reported_kwh": 4.5, "report_kwh": None, "missing": ["usage history"], "note": "Usage history missing"},
    {"id": "R-04", "reported_kwh": 3.2, "report_kwh": 1.8, "missing": [], "note": "Attached report says 1.8 kWh"},
    {"id": "R-05", "reported_kwh": None, "report_kwh": None, "missing": ["test report"], "note": "Test report missing"},
    {"id": "R-06", "reported_kwh": 1.5, "report_kwh": None, "missing": [], "note": "Test report and usage history on file"},
]


def best_project(kwh: float):
    for name, need in PROJECTS:
        if kwh >= need:
            return name
    return None


def weak_evidence(r: dict) -> bool:
    return r["reported_kwh"] is None or r["report_kwh"] is not None or bool(r["missing"])


def baseline(r: dict) -> tuple[str, str]:
    if r["reported_kwh"] is None:
        return "Review", "Energy figure missing"
    project = best_project(r["reported_kwh"])
    if project is None:
        return "Review", f"{r['reported_kwh']} kWh fits neither project"
    return "Match", project


def ecoswap(r: dict) -> tuple[str, str]:
    if r["reported_kwh"] is None:
        return "Test", "No energy figure: run a capacity test before any match"
    if r["report_kwh"] is not None and r["report_kwh"] != r["reported_kwh"]:
        low = min(r["reported_kwh"], r["report_kwh"])
        plan = best_project(low) or "no project"
        return "Test", (f"Record says {r['reported_kwh']} kWh, report says {r['report_kwh']} kWh: "
                        f"re-test; planning with {low} kWh fits {plan}")
    project = best_project(r["reported_kwh"])
    if project is None:
        return "No match", f"{r['reported_kwh']} kWh fits neither project"
    if r["missing"]:
        return "Ask", f"Fits {project}, but ask the owner for the {', '.join(r['missing'])}"
    return "Match", project


def compare() -> dict:
    rows, base_risky, eco_risky, base_review, eco_review, eco_test = [], 0, 0, 0, 0, 0
    for r in RECORDS:
        b, b_why = baseline(r)
        e, e_why = ecoswap(r)
        weak = weak_evidence(r)
        base_risky += b == "Match" and weak
        eco_risky += e == "Match" and weak
        base_review += b != "Match"
        eco_review += e != "Match"
        eco_test += e == "Test"
        rows.append({**r, "baseline": b, "baseline_reason": b_why, "ecoswap": e, "ecoswap_reason": e_why,
                     "changed": b != e})
    return {
        "rows": rows,
        "summary": {
            "matched_on_weak_evidence": {"baseline": base_risky, "ecoswap": eco_risky},
            "sent_to_review": {"baseline": base_review, "ecoswap": eco_review},
            "lab_tests_needed": eco_test,
            "records": len(RECORDS),
        },
        "example": ("R-04 is reported at 3.2 kWh, but its own test report says 1.8 kWh. The baseline sends it "
                    "to the tool library (needs 2 kWh), where it would run out during a power cut. EcoSwap holds "
                    "it for a re-test. Trade-off: one more battery waits for a test, in exchange for no match "
                    "made on conflicting data."),
    }


def print_report() -> None:
    result = compare()
    print(f"{'Record':<7}{'Baseline':<10}{'EcoSwap':<10}Reason (EcoSwap)")
    print("-" * 90)
    for row in result["rows"]:
        print(f"{row['id']:<7}{row['baseline']:<10}{row['ecoswap']:<10}{row['ecoswap_reason']}")
    s = result["summary"]
    print()
    print(f"Matched despite missing or conflicting evidence: baseline "
          f"{s['matched_on_weak_evidence']['baseline']}, EcoSwap {s['matched_on_weak_evidence']['ecoswap']}")
    print(f"Sent to review (no match): baseline {s['sent_to_review']['baseline']}, "
          f"EcoSwap {s['sent_to_review']['ecoswap']}")
    print(f"Needing a lab test under EcoSwap: {s['lab_tests_needed']} of {s['records']}")
    print()
    print(result["example"])
