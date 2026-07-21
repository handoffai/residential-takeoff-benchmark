"""LLM-as-a-judge, scoring primary-tier materials only — the same policy
used to produce Handoff's published numbers.

Pipeline, section by section:
1. Group GT rows by Group and predictions by sectionName, keeping MATERIAL
   items only (GT: Category in {'', 'material'}; preds: m/lm/material/empty).
2. Classify each section's items into PRIMARY vs SECONDARY tiers with one LLM
   call (shared/tiers.py).
3. Judge the PRIMARY items only; secondary items are not scored.
4. Aggregate: coverage = matched primary GT / total primary GT. A matched
   comparison whose UoMs the judge could not reconcile (abs_pct_error == null)
   counts as a COVERAGE error (its GT items are unmatched unless covered by a
   scoreable comparison) and is excluded from the precision denominators.

The judge model is configurable via JUDGE_MODEL (default gpt-5.5) and the tier
classifier via TIER_MODEL (default gpt-5.4-2026-03-05), matching the models the
published numbers were produced with.
"""

import json
import os
import time
from collections import defaultdict
from typing import Any

from openai import OpenAI

from .csv_utils import parse_quantity
from .prompts import DEFAULT_JUDGE_PROMPT
from .schemas import (
    JudgeMatchedComparison,
    JudgeMetrics,
    JudgeResult,
    JudgeSectionResponse,
    JudgeSectionResult,
)
from .scoring import compute_score
from .tiers import TIER_MODEL, classify_primary


JUDGE_MODEL = os.environ.get("JUDGE_MODEL", "gpt-5.5")


def _group_gt_by_section(gt_rows: list[dict[str, str]]) -> dict[str, list[dict[str, Any]]]:
    """Material GT rows only, grouped by Group, indexed globally.

    Keep rows whose Category is 'material' or empty; drop labor / other /
    labor + material.
    """
    out: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for idx, row in enumerate(gt_rows):
        category = (row.get("Category", "") or "").strip().lower()
        if category not in ("", "material"):
            continue
        section = (row.get("Group", "") or "").strip() or "Unknown"
        label = row.get("Item Title", "") or ""
        if not label:
            continue
        out[section].append(
            {
                "index": idx,
                "label": label,
                "qty": parse_quantity(row.get("Quantity", 0)),
                "uom": row.get("UoM", "") or "",
            }
        )
    return out


def _group_pred_by_section(predictions: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Predicted material rows only, grouped by sectionName, indexed globally."""
    out: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for idx, row in enumerate(predictions):
        cat = (row.get("category", "") or "").lower()
        # Skip labor / other; only score material rows.
        if cat and not (cat == "m" or cat == "lm" or "material" in cat):
            continue
        section = (row.get("sectionName", "") or "").strip() or "Unknown"
        out[section].append(
            {
                "index": idx,
                "label": row.get("label", "") or "",
                "qty": float(row.get("qty") or 0),
                "uom": row.get("uom", "") or "",
            }
        )
    return out


def _judge_one_section(
    client: OpenAI,
    system_prompt: str,
    section: str,
    gt_items: list[dict[str, Any]],
    pred_items: list[dict[str, Any]],
) -> JudgeSectionResult:
    started = time.time()
    if not gt_items and not pred_items:
        return JudgeSectionResult(
            section=section,
            gt_count=0,
            pred_count=0,
            matched=[],
            unmatched_gt_indices=[],
            unmatched_pred_indices=[],
            section_summary="No items in this section.",
            duration_ms=0,
        )

    # Reindex to dense local indices for the judge, then translate back.
    local_gt = [{**it, "_local": i} for i, it in enumerate(gt_items)]
    local_pred = [{**it, "_local": i} for i, it in enumerate(pred_items)]
    gt_formatted = [{"index": it["_local"], "label": it["label"], "qty": it["qty"], "uom": it["uom"]} for it in local_gt]
    pred_formatted = [{"index": it["_local"], "label": it["label"], "qty": it["qty"], "uom": it["uom"]} for it in local_pred]

    user_prompt = (
        f"## Section: {section}\n## Tier: Primary\n\n"
        f"## GT Items\n{json.dumps(gt_formatted, indent=2)}\n\n"
        f"## Predicted Items\n{json.dumps(pred_formatted, indent=2)}"
    )

    try:
        completion = client.chat.completions.create(
            model=JUDGE_MODEL,
            response_format={"type": "json_object"},
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        )
        content = completion.choices[0].message.content if completion.choices else None
        if not content:
            return JudgeSectionResult(
                section=section,
                gt_count=len(gt_items),
                pred_count=len(pred_items),
                matched=[],
                unmatched_gt_indices=[it["index"] for it in gt_items],
                unmatched_pred_indices=[it["index"] for it in pred_items],
                section_summary="Empty judge response.",
                duration_ms=int((time.time() - started) * 1000),
                error_type="provider_error",
                error_message="Empty judge response",
            )
        parsed = JudgeSectionResponse.model_validate_json(content)
    except Exception as err:
        return JudgeSectionResult(
            section=section,
            gt_count=len(gt_items),
            pred_count=len(pred_items),
            matched=[],
            unmatched_gt_indices=[it["index"] for it in gt_items],
            unmatched_pred_indices=[it["index"] for it in pred_items],
            section_summary="Judge call failed.",
            duration_ms=int((time.time() - started) * 1000),
            error_type="provider_error",
            error_message=str(err)[:500],
        )

    # Translate local indices back to global.
    def to_global_gt(local_idx: int) -> int:
        return local_gt[local_idx]["index"] if 0 <= local_idx < len(local_gt) else -1

    def to_global_pred(local_idx: int) -> int:
        return local_pred[local_idx]["index"] if 0 <= local_idx < len(local_pred) else -1

    matched: list[JudgeMatchedComparison] = []
    for m in parsed.matched_comparisons:
        matched.append(
            JudgeMatchedComparison(
                material_category=m.material_category,
                gt_items=[g for g in (to_global_gt(i) for i in m.gt_items) if g >= 0],
                gt_total_qty=m.gt_total_qty,
                gt_uom=m.gt_uom,
                pred_items=[p for p in (to_global_pred(i) for i in m.pred_items) if p >= 0],
                pred_total_qty=m.pred_total_qty,
                pred_uom=m.pred_uom,
                pct_error=m.pct_error,
                abs_pct_error=m.abs_pct_error,
                reasoning=m.reasoning,
            )
        )

    return JudgeSectionResult(
        section=section,
        gt_count=len(gt_items),
        pred_count=len(pred_items),
        matched=matched,
        unmatched_gt_indices=[g for g in (to_global_gt(i) for i in parsed.unmatched_gt_indices) if g >= 0],
        unmatched_pred_indices=[p for p in (to_global_pred(i) for i in parsed.unmatched_pred_indices) if p >= 0],
        section_summary=parsed.section_summary,
        duration_ms=int((time.time() - started) * 1000),
    )


def run_judge(
    gt_rows: list[dict[str, str]],
    predictions: list[dict[str, Any]],
) -> JudgeResult:
    """Run the tier-classified, primary-only judge over one trade's GT + predictions.

    Caller is responsible for filtering inputs to the relevant trade; this
    function applies the material filter, splits tiers, judges the primary
    items, and aggregates metrics (UoM-incompatible matches count against
    coverage, not precision).
    """
    started = time.time()
    api_key = os.environ.get("OPENAI_API_KEY") or os.environ.get("JUDGE_OPENAI_API_KEY")
    if not api_key:
        return JudgeResult(
            judge_model=JUDGE_MODEL,
            sections=[],
            metrics=_empty_metrics(),
            duration_ms=0,
            error_type="auth_missing",
            error_message="OPENAI_API_KEY (or JUDGE_OPENAI_API_KEY) not set; cannot run LLM judge.",
        )
    client = OpenAI(api_key=api_key)

    gt_by_section = _group_gt_by_section(gt_rows)
    pred_by_section = _group_pred_by_section(predictions)
    all_sections = sorted(set(gt_by_section.keys()) | set(pred_by_section.keys()))

    sections: list[JudgeSectionResult] = []
    total_pred_primary = 0
    for section in all_sections:
        gt_items = gt_by_section.get(section, [])
        pred_items = pred_by_section.get(section, [])
        primary_gt, primary_pred, tier_error = classify_primary(client, section, gt_items, pred_items)
        total_pred_primary += len(primary_pred)
        result = _judge_one_section(
            client,
            DEFAULT_JUDGE_PROMPT,
            section,
            primary_gt,
            primary_pred,
        )
        sections.append(
            result.model_copy(
                update={
                    "gt_material_count": len(gt_items),
                    "pred_material_count": len(pred_items),
                    "tier_error": tier_error,
                }
            )
        )

    # Aggregate over primary-tier items. UoM-incompatible matches
    # (abs_pct_error == null): their GT items count as unmatched (coverage
    # error) unless a scoreable comparison also covers them, and the
    # comparisons themselves are excluded from the precision denominators.
    matched_all: list[JudgeMatchedComparison] = [m for s in sections for m in s.matched]
    scoreable = [c for c in matched_all if c.abs_pct_error is not None]
    abs_errors = [c.abs_pct_error for c in scoreable]
    mape = (sum(abs_errors) / len(abs_errors)) if abs_errors else None

    def within(limit: float) -> float:
        if not scoreable:
            return 0.0
        return sum(1 for c in scoreable if c.abs_pct_error <= limit) / len(scoreable)

    null_uom_unmatched = 0
    for s in sections:
        covered: set[int] = set()
        null_only: set[int] = set()
        for m in s.matched:
            if m.abs_pct_error is None:
                null_only.update(m.gt_items)
            else:
                covered.update(m.gt_items)
        null_uom_unmatched += len(null_only - covered)

    total_gt = sum(s.gt_count for s in sections)  # primary GT items judged
    unmatched_gt = sum(len(s.unmatched_gt_indices) for s in sections) + null_uom_unmatched
    matched_gt = max(0, total_gt - unmatched_gt)
    coverage = (matched_gt / total_gt) if total_gt > 0 else 0.0
    precision_at_25 = within(25)
    score = compute_score(coverage, precision_at_25)

    metrics = JudgeMetrics(
        total_gt_items=total_gt,
        total_pred_items=total_pred_primary,
        matched_comparisons=len(matched_all),
        unmatched_gt=unmatched_gt,
        unmatched_pred=sum(len(s.unmatched_pred_indices) for s in sections),
        coverage=coverage,
        precision_at_25=precision_at_25,
        score=score,
        mape=mape,
        within_10=within(10),
        within_25=within(25),
        within_50=within(50),
        null_uom_comparisons=len(matched_all) - len(scoreable),
    )

    return JudgeResult(
        judge_model=JUDGE_MODEL,
        sections=sections,
        metrics=metrics,
        duration_ms=int((time.time() - started) * 1000),
        tier_model=TIER_MODEL,
    )


def _empty_metrics() -> JudgeMetrics:
    return JudgeMetrics(
        total_gt_items=0,
        total_pred_items=0,
        matched_comparisons=0,
        unmatched_gt=0,
        unmatched_pred=0,
        coverage=0.0,
        precision_at_25=0.0,
        score=0.0,
        mape=None,
        within_10=0.0,
        within_25=0.0,
        within_50=0.0,
    )
