"""Append FAKE transactions to the practice data.

The scheduled GitHub Actions workflow (.github/workflows/update-data.yml)
runs this, then runs the tests, then commits any change to data/.

Each run may:
  1. place an open CIP project in service (a project that has at least 6
     cost lines and no costs dated this month): the in-service date is set
     on all its cost lines and ONE subledger asset is created in
     data/assets.csv for the project's total cost (subledger = CIP/GL);
  2. add 1-3 new CIP cost lines (dated this month) to open projects;
  3. start a new CIP project if fewer than 3 are open.

Everything is made up. Run from the project root:
    python3 scripts/append_transaction.py                  # uses today's date
    python3 scripts/append_transaction.py --date 2026-03-15 --seed 1
"""
import argparse
import csv
import random
import statistics
from datetime import date, datetime, timezone

CIP_FILE = "data/cip_projects.csv"
ASSET_FILE = "data/assets.csv"

# Typical monthly spend by target class, and ideas for new project names
SIZE = {
    "Leasehold Improvements": 60000,
    "Production Equipment": 38000,
    "Capitalized Software": 26000,
    "Furniture & Fixtures": 8000,
}
NEW_NAMES = {
    "Leasehold Improvements": ["Floor 5 buildout", "Conference center remodel", "Parking structure upgrade"],
    "Production Equipment": ["Camera package upgrade", "Sound mixing suite", "Color grading bay"],
    "Capitalized Software": ["Scheduling tool", "Asset tracking app", "Reporting portal"],
    "Furniture & Fixtures": ["Break room refresh", "Reception furniture"],
}
FIRST_TYPE = {
    "Leasehold Improvements": "Soft costs",
    "Production Equipment": "Soft costs",
    "Capitalized Software": "Capitalized labor",
    "Furniture & Fixtures": "Soft costs",
}


def read(path):
    with open(path, newline="") as f:
        r = csv.DictReader(f)
        return list(r), r.fieldnames


def write(path, rows, fieldnames):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", help="pretend today is this date (YYYY-MM-DD)")
    ap.add_argument("--seed", type=int, help="make the run repeatable")
    args = ap.parse_args()

    today = date.fromisoformat(args.date) if args.date else datetime.now(timezone.utc).date()
    this_month = today.replace(day=1).isoformat()
    rng = random.Random(args.seed)

    cip, cip_cols = read(CIP_FILE)
    assets, asset_cols = read(ASSET_FILE)

    def projects():
        out = {}
        for r in cip:
            out.setdefault(r["project_id"], []).append(r)
        return out

    log = []

    # 1) Maybe place one project in service ---------------------------------
    ready = [
        pid for pid, lines in projects().items()
        if not lines[0]["cip_in_service_date"]
        and len(lines) >= 6
        and max(l["cost_date"] for l in lines) < this_month  # costs must precede in-service
    ]
    if ready and rng.random() < 0.15:
        pid = rng.choice(sorted(ready))
        lines = projects()[pid]
        total = round(sum(float(l["amount"]) for l in lines), 2)
        cls = lines[0]["target_class"]
        for l in lines:
            l["cip_in_service_date"] = this_month
        same_class = [a for a in assets if a["asset_class"] == cls]
        life = same_class[-1]["useful_life_months"] if same_class else "60"
        next_id = max(int(a["asset_id"].split("-")[1]) for a in assets) + 1
        assets.append({
            "asset_id": f"FA-{next_id:04d}",
            "description": f"{lines[0]['project_name']} (from {pid})",
            "asset_class": cls,
            "cost": f"{total:.2f}",
            "in_service_date": this_month,
            "useful_life_months": life,
            "disposal_date": "",
            "cip_project_id": pid,
        })
        log.append(f"placed {pid} in service {this_month}: new asset FA-{next_id:04d}, cost {total:,.2f}")

    # 2) Add spend to open projects -----------------------------------------
    open_ids = sorted(pid for pid, lines in projects().items() if not lines[0]["cip_in_service_date"])
    for pid in rng.sample(open_ids, min(len(open_ids), rng.randint(1, 3))) if open_ids else []:
        lines = projects()[pid]
        cost_type = rng.choice(sorted({l["cost_type"] for l in lines}))
        typical = statistics.median(float(l["amount"]) for l in lines)
        amount = round(typical * rng.uniform(0.6, 1.4), 2)
        cip.append({**lines[0], "cost_date": this_month, "cost_type": cost_type, "amount": f"{amount:.2f}"})
        log.append(f"added {cost_type} {amount:,.2f} to {pid}")

    # 3) Start a new project if fewer than 3 are open -----------------------
    open_ids = sorted(pid for pid, lines in projects().items() if not lines[0]["cip_in_service_date"])
    if len(open_ids) < 3:
        next_n = max(int(p.split("-")[1]) for p in projects()) + 1
        pid = f"CIP-{next_n:03d}"
        cls = rng.choice(sorted(SIZE))
        name = rng.choice(NEW_NAMES[cls])
        amount = round(SIZE[cls] * 0.5 * rng.uniform(0.6, 1.4), 2)
        cip.append({
            "project_id": pid, "project_name": name, "target_class": cls,
            "cost_date": this_month, "cost_type": FIRST_TYPE[cls],
            "amount": f"{amount:.2f}", "cip_in_service_date": "",
        })
        log.append(f"started {pid} ({name}, {cls}) with {FIRST_TYPE[cls]} {amount:,.2f}")

    cip.sort(key=lambda r: (r["project_id"], r["cost_date"]))
    write(CIP_FILE, cip, cip_cols)
    write(ASSET_FILE, assets, asset_cols)
    print("\n".join(log) if log else "no changes")


if __name__ == "__main__":
    main()
