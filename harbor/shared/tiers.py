"""Primary/secondary tier classification — the categorization step used to
produce Handoff's published numbers.

One LLM call per section splits the material items into PRIMARY (the main
materials of the trade) and SECONDARY (fasteners, accessories, consumables).
The harness scores the primary tier only, so this runs before the judge.

The classifier model is configurable via TIER_MODEL (default gpt-5.4-2026-03-05,
temperature 0 — the published-numbers configuration, so tier assignments stay
comparable).

Fail-open: if the call errors, every item is treated as primary (the prompt's
rule is "when in doubt, prefer PRIMARY") and the error string is returned so it
lands on the section result for debugging.
"""

import json
import os
from typing import Any

from openai import OpenAI

from .prompts import DEFAULT_CATEGORIZATION_SYSTEM_PROMPT
from .schemas import TierClassificationResponse


TIER_MODEL = os.environ.get("TIER_MODEL", "gpt-5.4-2026-03-05")


def classify_primary(
    client: OpenAI,
    section: str,
    gt_items: list[dict[str, Any]],
    pred_items: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str | None]:
    """Split a section's items into tiers; return (primary_gt, primary_pred, error).

    Items are the dicts built by the judge's grouping helpers (carrying their
    global `index`); the classifier sees dense local indices, matching the
    prompt's per-section format. Indices the LLM drops are assigned to
    primary (defensive default).
    """
    if not gt_items and not pred_items:
        return [], [], None

    gt_fmt = [
        {"index": i, "label": it["label"], "qty": it["qty"], "uom": it["uom"]}
        for i, it in enumerate(gt_items)
    ]
    pred_fmt = [
        {"index": i, "label": it["label"], "qty": it["qty"], "uom": it["uom"]}
        for i, it in enumerate(pred_items)
    ]
    user_prompt = (
        f"## Section / Trade: {section}\n\n"
        f"## GT Items\n{json.dumps(gt_fmt, indent=2)}\n\n"
        f"## Predicted Items\n{json.dumps(pred_fmt, indent=2)}"
    )

    try:
        completion = client.chat.completions.create(
            model=TIER_MODEL,
            temperature=0,
            response_format={"type": "json_object"},
            messages=[
                {"role": "system", "content": DEFAULT_CATEGORIZATION_SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
        )
        content = completion.choices[0].message.content if completion.choices else None
        if not content:
            raise ValueError("empty tier-classifier response")
        parsed = TierClassificationResponse.model_validate_json(content)
    except Exception as err:  # fail open: everything primary
        return list(gt_items), list(pred_items), str(err)[:500]

    def pick(primary: list[int], secondary: list[int], total: int) -> set[int]:
        p = {i for i in primary if 0 <= i < total}
        s = {i for i in secondary if 0 <= i < total}
        for i in range(total):
            if i not in p and i not in s:
                p.add(i)  # dropped index -> primary
        return p

    gt_primary = pick(parsed.primary_gt_indices, parsed.secondary_gt_indices, len(gt_items))
    pred_primary = pick(parsed.primary_pred_indices, parsed.secondary_pred_indices, len(pred_items))
    return (
        [it for i, it in enumerate(gt_items) if i in gt_primary],
        [it for i, it in enumerate(pred_items) if i in pred_primary],
        None,
    )
