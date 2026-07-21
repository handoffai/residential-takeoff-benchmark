"""Pydantic schemas: the agent's output rows plus the judge/tier LLM responses."""

from typing import Optional

from pydantic import BaseModel, Field


class EstimateRow(BaseModel):
    label: str
    qty: float
    uom: str
    rateUsd: float
    category: str = Field(
        description="One of: m (material), l (labor), lm (labor + material), o (other)"
    )
    sectionName: str
    roomName: Optional[str] = None
    description: Optional[str] = None
    markupPct: Optional[float] = None
    taxable: Optional[bool] = None
    internalLabel: Optional[str] = None
    rowTotalCostUsd: Optional[float] = None


class EstimateOutput(BaseModel):
    rows: list[EstimateRow]


class JudgeMatchedComparison(BaseModel):
    material_category: str
    gt_items: list[int]
    gt_total_qty: Optional[float] = None
    gt_uom: Optional[str] = None
    pred_items: list[int]
    pred_total_qty: Optional[float] = None
    pred_uom: Optional[str] = None
    pct_error: Optional[float] = None
    abs_pct_error: Optional[float] = None
    reasoning: str


class JudgeSectionResponse(BaseModel):
    """Schema the judge LLM returns for a single section (the JSON shape the judge prompt specifies)."""

    matched_comparisons: list[JudgeMatchedComparison]
    unmatched_gt_indices: list[int]
    unmatched_pred_indices: list[int]
    section_summary: str


class TierClassificationResponse(BaseModel):
    """Schema the tier-classifier LLM returns for a single section (the JSON
    shape the classification prompt specifies)."""

    primary_gt_indices: list[int]
    secondary_gt_indices: list[int]
    primary_pred_indices: list[int]
    secondary_pred_indices: list[int]
    reasoning: str = ""


class JudgeSectionResult(BaseModel):
    section: str
    gt_count: int
    pred_count: int
    matched: list[JudgeMatchedComparison]
    unmatched_gt_indices: list[int]
    unmatched_pred_indices: list[int]
    section_summary: str
    duration_ms: int
    error_type: Optional[str] = None
    error_message: Optional[str] = None
    # Tiering context: counts before the primary/secondary split (material rows
    # only), and the classifier error if it failed (section then scored with
    # every material item treated as primary).
    gt_material_count: Optional[int] = None
    pred_material_count: Optional[int] = None
    tier_error: Optional[str] = None


class JudgeMetrics(BaseModel):
    total_gt_items: int
    total_pred_items: int
    matched_comparisons: int
    unmatched_gt: int
    unmatched_pred: int
    coverage: float
    precision_at_25: float
    score: float
    mape: Optional[float] = None
    within_10: float
    within_25: float
    within_50: float
    # Matched comparisons whose UoMs the judge could not reconcile
    # (abs_pct_error == null). Counted as coverage errors, excluded from the
    # precision denominators.
    null_uom_comparisons: int = 0


class JudgeResult(BaseModel):
    judge_model: str
    sections: list[JudgeSectionResult]
    metrics: JudgeMetrics
    duration_ms: int
    error_type: Optional[str] = None
    error_message: Optional[str] = None
    tier_model: Optional[str] = None
