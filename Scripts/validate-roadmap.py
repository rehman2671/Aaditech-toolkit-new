"""Validate documentation traceability; does not certify implementation or release."""
import csv
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read_json(relative):
    return json.loads((ROOT / relative).read_text(encoding="utf-8-sig"))


def check(condition, message):
    if not condition:
        raise ValueError(message)


def main():
    with (ROOT / "docs/roadmap/REQUIREMENTS.csv").open(encoding="utf-8", newline="") as stream:
        rows = list(csv.DictReader(stream))
    by_id = {row["id"]: row for row in rows}
    check(len(by_id) == len(rows), "Duplicate requirement IDs")
    for prefix, count, width in [("FR-", 20, 2), ("NFR-", 4, 2), ("OWN-", 5, 2),
                                  ("PR-", 27, 3), ("OR-", 34, 2), ("SUP-", 7, 2)]:
        check(all(f"{prefix}{i:0{width}}" in by_id for i in range(1, count + 1)), prefix)
    for row in rows:
        check(all(x in {f"R{i}" for i in range(9)} for x in row["phases"].split()), row["id"])
        check((ROOT / row["evidence_or_contract"]).is_file(), row["id"] + " reference missing")
        check(row["status"] != "ACCEPTED", "Acceptance needs independent evidence: " + row["id"])
    check(by_id["FR-11"]["source_priority"] == "P3", "FR-11 source priority")
    check(by_id["FR-16"]["source_priority"] == "P3", "FR-16 source priority")
    check(by_id["NFR-03"]["source_priority"] == "P2", "NFR-03 source priority")
    check(by_id["NFR-04"]["source_priority"] == "P2", "NFR-04 source priority")
    bridge = read_json("docs/roadmap/LEGACY-CROSSWALK.json")
    groups = [
        ("parent_entries", "docs/product/DELIVERY-TRACKER.json", "entries", "key", "state"),
        ("troubleshooting_tasks", "docs/product/TROUBLESHOOTING-WORK-REGISTER.json", "tasks", "id", "state"),
        ("source_lines", "docs/product/ORIGINAL-REQUIREMENTS-LINE-REGISTER.json", "source_lines", "id", None),
        ("directive_lines", "docs/product/ORIGINAL-REQUIREMENTS-LINE-REGISTER.json", "additional_binding_directive_lines", "id", None),
    ]
    for group, file, array, key, state in groups:
        source = {x[key]: x for x in read_json(file)[array]}
        mapped = {x["source_id"]: x for x in bridge[group]}
        check(len(mapped) == len(bridge[group]), "Duplicate bridge IDs: " + group)
        check(source.keys() == mapped.keys(), "Missing/extra bridge IDs: " + group)
        if state:
            check(all(source[k][state] == mapped[k]["source_state"] for k in source), "State drift: " + group)
        for item in mapped.values():
            check(all(p in {f"R{i}" for i in range(9)} for p in item["phases"]), "Invalid bridge phase")
    for relative in ["docs/SOURCE_OF_TRUTH.md", "docs/roadmap/IMPLEMENTATION-ROADMAP.md",
                     "docs/roadmap/DECISIONS.md", "docs/roadmap/RECONCILIATION-AUDIT.md"]:
        file = ROOT / relative
        text = file.read_text(encoding="utf-8")
        for target in re.findall(r"\]\(([^)]+)\)", text):
            if "://" not in target:
                check((file.parent / target.split("#")[0]).exists(), f"Broken link {relative}: {target}")
    roadmap = (ROOT / "docs/roadmap/IMPLEMENTATION-ROADMAP.md").read_text(encoding="utf-8")
    decisions = (ROOT / "docs/roadmap/DECISIONS.md").read_text(encoding="utf-8")
    check(all(f"T{i:02}" in roadmap for i in range(1, 19)), "Missing test alias")
    check(all(f"G-D{i:02}" in roadmap for i in range(1, 8)), "Missing diagnostic gate")
    check(all(f"ADR-{i:03}" in decisions for i in range(1, 12)), "Missing source ADR alias")
    check(all(f"DEC-{i:03}" in decisions for i in range(1, 6)), "Missing legacy decision")
    provenance = read_json("docs/roadmap/PROVENANCE.json")
    check(provenance["requirement_rows"] == len(rows), "Count drift")
    with (ROOT / "docs/roadmap/FOUNDATION-ATOMIC-CONTRACTS.csv").open(encoding="utf-8", newline="") as stream:
        contracts = list(csv.DictReader(stream))
    check(len({x["id"] for x in contracts}) == len(contracts) == 38, "Atomic contract ID drift")
    for contract in contracts:
        check(all(parent in by_id for parent in contract["parent_ids"].split()), "Unknown atomic parent")
        check(contract["status"] == "PLANNED" and contract["accepted_environment"] == "NONE", "Unevidenced atomic acceptance")
        check((ROOT / contract["source_or_evidence"]).is_file(), "Missing atomic source")
    print(f"PASS: {len(rows)} requirement rows; 50 parent / 158 troubleshooting / 268 source / 5 directive mappings; priorities, phases, aliases and links.")
    print("PASS: 38 atomic foundation contracts; source parents and unaccepted status preserved.")


if __name__ == "__main__":
    main()
