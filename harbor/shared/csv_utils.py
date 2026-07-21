"""GT CSV loader.

Required columns: Group, Item Title, Quantity, UoM. The full CSV often has
more columns (Total, Category, materialName, ...); we only care about the four.
"""

import csv
from pathlib import Path
from typing import TypedDict


REQUIRED_COLUMNS = ("Group", "Item Title", "Quantity", "UoM")


class GtRow(TypedDict, total=False):
    Group: str
    Item_Title: str  # underscore-stable alias; index by original "Item Title" via dict lookup
    Quantity: str
    UoM: str


def load_gt(path: Path | str, trade: str | None = None) -> list[dict[str, str]]:
    """Load GT CSV, optionally filtered to one trade (matched on the Group column).

    Returns plain dicts keyed by the CSV header strings ("Item Title", "UoM",
    etc.) to keep parity with the TS GtRow shape. Strips whitespace on values.
    """
    p = Path(path)
    rows: list[dict[str, str]] = []
    with p.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        missing = [c for c in REQUIRED_COLUMNS if c not in (reader.fieldnames or [])]
        if missing:
            raise ValueError(f"GT CSV {p} missing required columns: {missing}")
        for row in reader:
            cleaned = {k: (v.strip() if isinstance(v, str) else v) for k, v in row.items()}
            if trade is not None and cleaned.get("Group", "") != trade:
                continue
            rows.append(cleaned)
    return rows


def distinct_trades(path: Path | str) -> list[str]:
    """Return all distinct non-empty Group values in the GT, sorted."""
    seen: set[str] = set()
    for row in load_gt(path):
        g = row.get("Group", "").strip()
        if g:
            seen.add(g)
    return sorted(seen)


def parse_quantity(v: object) -> float:
    """Best-effort numeric parse of the Quantity field. Handles "1,234.5" etc."""
    if v is None:
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "")
    if not s:
        return 0.0
    # Strip non-numeric trailing tokens like "EA"
    head = ""
    for ch in s:
        if ch.isdigit() or ch in ".-":
            head += ch
        else:
            break
    try:
        return float(head) if head else 0.0
    except ValueError:
        return 0.0
