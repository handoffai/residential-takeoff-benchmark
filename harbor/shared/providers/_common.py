"""Shared provider helpers.

Best-effort JSON extraction and rows-envelope normalization, plus a one-shot
`parse_rows` that wraps extract -> json -> normalize -> pydantic validation,
and a base64 image-encoder used by the vision providers.

Only the raw base64 step is shared: each provider builds its own image-block
shape (Anthropic image source vs OpenAI image_url vs Gemini inline Part), so
that shaping stays in the provider module.
"""

from __future__ import annotations

import base64
import json
import re
from pathlib import Path
from typing import Any

from ..schemas import EstimateOutput, EstimateRow

_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```")


def encode_image_b64(path: Path) -> str:
    """Read an image file and return its standard base64 encoding as ASCII str."""
    return base64.standard_b64encode(Path(path).read_bytes()).decode("ascii")


def extract_json(text: str) -> str:
    """Best-effort extraction of a JSON document from a model's text output.

    Prefer a leading brace/bracket, then a fenced code block, then the widest
    brace span.
    """
    trimmed = text.strip()
    if trimmed.startswith("{") or trimmed.startswith("["):
        return trimmed
    fenced = _FENCE_RE.search(trimmed)
    if fenced:
        return fenced.group(1).strip()
    first_brace = trimmed.find("{")
    last_brace = trimmed.rfind("}")
    if first_brace != -1 and last_brace > first_brace:
        return trimmed[first_brace : last_brace + 1]
    return trimmed


def normalize_to_rows_envelope(value: Any) -> Any:
    """Coerce a bare array or single-row object into a {"rows": [...]} envelope.

    Some models emit a bare array or a single row object instead of
    {rows:[...]}; normalize so we score them instead of erroring.
    """
    if isinstance(value, dict) and isinstance(value.get("rows"), list):
        return value
    if isinstance(value, list):
        return {"rows": value}
    if (
        isinstance(value, dict)
        and isinstance(value.get("label"), str)
        and isinstance(value.get("qty"), (int, float))
    ):
        return {"rows": [value]}
    return value


def parse_rows(text: str) -> list[EstimateRow]:
    """extract -> json.loads -> normalize -> EstimateOutput.model_validate -> rows.

    Raises on unparseable JSON or schema-validation failure (the caller turns
    those into provider errors, same as the TS callModel.ts flow).
    """
    raw = extract_json(text or "")
    data = json.loads(raw)
    data = normalize_to_rows_envelope(data)
    parsed = EstimateOutput.model_validate(data)
    return parsed.rows
