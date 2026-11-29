"""Generate FAKE fixed asset data for the practice dashboard.

Run from the project root:
    python3 scripts/generate_data.py

Output: data/assets.csv       (fixed asset subledger listing, all values made up)
        data/cip_projects.csv (CIP cost detail by project, all values made up)
"""
import csv
import os
import random
from datetime import date

random.seed(42)  # same seed = same fake data every time

# class name: (useful life in months, min cost, max cost)
CLASSES = {
    "Computer Equipment": (36, 1500, 25000),
    "Production Equipment": (60, 20000, 400000),
    "Furniture & Fixtures": (84, 800, 30000),
    "Leasehold Improvements": (120, 50000, 900000),
    "Capitalized Software": (36, 25000, 350000),
}

# Useful life changes: class -> (new life in months, effective in-service year).
# Prospective only: assets placed in service before the effective year keep
# their old life, and so does any asset that is already fully depreciated
# (as of DATA_END) under the old life.
LIFE_CHANGES = {
    "Computer Equipment": (72, 2025),
}
DATA_END = date(2025, 12, 1)  # last month covered by the dashboard


def month_index(d):
    return d.year * 12 + (d.month - 1)


def effective_life(cls, old_life, in_service, disposal):
    """Return the useful life to use for one asset."""
    if cls not in LIFE_CHANGES:
        return old_life
    new_life, effective_year = LIFE_CHANGES[cls]
    if in_service.year < effective_year:
        return old_life
    end = min(month_index(DATA_END), month_index(disposal)) if disposal else month_index(DATA_END)
    months_depreciated = end - month_index(in_service) + 1
    if months_depreciated >= old_life:  # already fully depreciated: leave as is
        return old_life
    return new_life


rows = []
n = 1
for cls, (life, lo, hi) in CLASSES.items():
    for _ in range(26):
        year = random.choice([2021, 2022, 2023, 2024, 2025])
        in_service = date(year, random.randint(1, 12), 1)
        cost = round(random.uniform(lo, hi), 2)

        disposal = ""
        disposal_date = None
        # ~18% of assets get disposed some time after being placed in service
        if random.random() < 0.18:
            d_year = random.randint(year, 2025)
            d_month = random.randint(1, 12)
            d = date(d_year, d_month, 1)
            if d > in_service:
                disposal = d.isoformat()
                disposal_date = d

        rows.append({
            "asset_id": f"FA-{n:04d}",
            "description": f"{cls} item {n}",
            "asset_class": cls,
            "cost": f"{cost:.2f}",
            "in_service_date": in_service.isoformat(),
            "useful_life_months": effective_life(cls, life, in_service, disposal_date),
            "disposal_date": disposal,
        })
        n += 1

for r in rows:
    r["cip_project_id"] = ""  # blank = not created from a CIP project

# ---------------------------------------------------------------------------
# CIP (construction in progress) projects
#
# Costs pile up in the CIP balance with NO subledger fixed asset. When a
# project is placed in service, its total cost leaves CIP and a subledger
# asset is created in the target class (that is what keeps subledger = GL).
# So: data/cip_projects.csv holds the cost lines, and each completed project
# also gets one new row in data/assets.csv, linked by cip_project_id.
# Projects with no in-service date are still open (still in the CIP balance).
# ---------------------------------------------------------------------------
cip_rng = random.Random(2026)  # separate generator: the assets above don't change

# kind -> (early-phase cost type, late-phase cost type)
CIP_COST_TYPES = {
    "building": ("Soft costs", "Construction costs"),
    "equipment": ("Soft costs", "Equipment & installation"),
    "software": ("Capitalized labor", "Third-party services"),
}

# (id, name, target class, kind, first cost month, last cost month,
#  in-service month or None if still open, typical monthly spend)
CIP_PROJECTS = [
    ("CIP-001", "Office buildout - Floor 3", "Leasehold Improvements", "building", (2021, 3), (2021, 10), (2021, 11), 55000),
    ("CIP-002", "Production line expansion A", "Production Equipment", "equipment", (2021, 9), (2022, 4), (2022, 5), 38000),
    ("CIP-003", "Internal billing platform", "Capitalized Software", "software", (2022, 1), (2022, 9), (2022, 10), 24000),
    ("CIP-004", "Studio soundstage buildout", "Leasehold Improvements", "building", (2022, 6), (2023, 4), (2023, 5), 80000),
    ("CIP-005", "Edit bay equipment install", "Production Equipment", "equipment", (2023, 2), (2023, 8), (2023, 9), 30000),
    ("CIP-006", "Content tools platform", "Capitalized Software", "software", (2023, 7), (2024, 3), (2024, 4), 28000),
    ("CIP-007", "HQ lobby renovation", "Leasehold Improvements", "building", (2024, 1), (2024, 8), (2024, 9), 45000),
    ("CIP-008", "Furniture refresh - Building B", "Furniture & Fixtures", "building", (2024, 5), (2024, 10), (2024, 11), 7000),
    ("CIP-009", "Production line expansion B", "Production Equipment", "equipment", (2024, 10), (2025, 6), (2025, 7), 42000),
    # Still open at the end of 2025:
    ("CIP-010", "Analytics data platform", "Capitalized Software", "software", (2024, 11), (2025, 12), None, 30000),      # mid-stream
    ("CIP-011", "Warehouse buildout", "Leasehold Improvements", "building", (2025, 3), (2025, 12), None, 65000),           # mid-stream
    ("CIP-012", "New studio lot design", "Leasehold Improvements", "building", (2025, 10), (2025, 12), None, 40000),       # just beginning
]


def month_range(start, end):
    y, m = start
    while (y, m) <= end:
        yield (y, m)
        m += 1
        if m == 13:
            y, m = y + 1, 1


cip_rows = []
project_totals = {}
for pid, name, cls, kind, first, last, in_svc, size in CIP_PROJECTS:
    early_type, late_type = CIP_COST_TYPES[kind]
    months = list(month_range(first, last))
    total = 0.0
    for i, (y, m) in enumerate(months):
        phase = i / (len(months) - 1) if len(months) > 1 else 0
        lines = []
        # Soft costs / early work come first, and always show up in month one
        if i == 0 or phase < 0.5 or cip_rng.random() < 0.25:
            lines.append((early_type, size * 0.5))
        # Construction / main work ramps up from about a quarter of the way in
        if phase >= 0.25:
            lines.append((late_type, size))
        for cost_type, base in lines:
            amount = round(base * cip_rng.uniform(0.6, 1.4), 2)
            total += amount
            cip_rows.append({
                "project_id": pid,
                "project_name": name,
                "target_class": cls,
                "cost_date": date(y, m, 1).isoformat(),
                "cost_type": cost_type,
                "amount": f"{amount:.2f}",
                "cip_in_service_date": date(*in_svc, 1).isoformat() if in_svc else "",
            })
    project_totals[pid] = round(total, 2)

# Each completed project creates one subledger asset in its target class
for pid, name, cls, kind, first, last, in_svc, size in CIP_PROJECTS:
    if not in_svc:
        continue
    in_service = date(*in_svc, 1)
    life = CLASSES[cls][0]
    rows.append({
        "asset_id": f"FA-{n:04d}",
        "description": f"{name} (from {pid})",
        "asset_class": cls,
        "cost": f"{project_totals[pid]:.2f}",
        "in_service_date": in_service.isoformat(),
        "useful_life_months": effective_life(cls, life, in_service, None),
        "disposal_date": "",
        "cip_project_id": pid,
    })
    n += 1

os.makedirs("data", exist_ok=True)
with open("data/assets.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
    w.writeheader()
    w.writerows(rows)

with open("data/cip_projects.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(cip_rows[0].keys()))
    w.writeheader()
    w.writerows(cip_rows)

print(f"Wrote {len(rows)} fake assets to data/assets.csv")
print(f"Wrote {len(cip_rows)} CIP cost lines ({len(CIP_PROJECTS)} projects) to data/cip_projects.csv")
