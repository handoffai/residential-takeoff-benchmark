"""Describer: turn PDF page images into a dense page-by-page text transcription
using Gemini, so non-vision models (the current Together set) can still be fed
the plan content as text.

Mirrors the Next.js note that non-vision models run through a Gemini describer.
The describer model is overridable via the DESCRIBER_MODEL env var (default
google/gemini-3.1-pro-preview). GOOGLE_API_KEY is required; if it's missing we
raise a clear RuntimeError telling the user non-vision models need it.
"""

from __future__ import annotations

import os
from pathlib import Path

DEFAULT_DESCRIBER_MODEL = "google/gemini-3.1-pro-preview"

DESCRIBE_SYSTEM_PROMPT = (
    "You are an expert at reading architectural and construction plan sets. "
    "You are given the pages of a plan set as images. Produce a dense, faithful, "
    "page-by-page textual transcription that another estimator (who CANNOT see the "
    "images) will use to build a construction takeoff.\n\n"
    "For every page, transcribe:\n"
    "- All dimensions, counts, and measurements exactly as shown (with units).\n"
    "- All schedules and tables, row by row (door/window/finish/fixture schedules, etc.).\n"
    "- All callouts, keynotes, general notes, and specification text.\n"
    "- Room/area names and their associated finishes or dimensions.\n"
    "- What each drawing depicts (floor plans, elevations, sections, details) and the "
    "trades/work visible in it.\n\n"
    "Be exhaustive and precise — do not summarize away numbers. Do not invent values that "
    "are not shown. Organize the output with a clear heading per page (e.g. 'Page 1:')."
)

DESCRIBE_LEADIN = (
    "Transcribe the following plan-set pages page-by-page, capturing every dimension, "
    "schedule, note, and callout, so an estimator who cannot see the images can build a "
    "takeoff from your text alone."
)

DEFAULT_MAX_OUTPUT_TOKENS = 65536
# Gemini 3.1's thinking can consume the whole output budget (finish=MAX_TOKENS,
# empty text). Cap it so there's always room for the transcription.
DEFAULT_THINKING_BUDGET = 8192
# Gemini intermittently returns empty text on dense plan pages — either
# MAX_TOKENS (thinking ate the budget) or RECITATION (content filter). Both are
# transient and clear on a fresh sample, so retry a few times before failing.
DESCRIBE_MAX_ATTEMPTS = 5


def describe_pages(
    pages: list[Path],
    model: str | None = None,
    max_output_tokens: int = DEFAULT_MAX_OUTPUT_TOKENS,
) -> str:
    """Render the pages to a dense text description via Gemini, returning the text.

    `model` is a registry-style key like "google/gemini-3.1-pro-preview"; only the
    Gemini model_id (the part after "google/") is used. Defaults to the
    DESCRIBER_MODEL env var, then DEFAULT_DESCRIBER_MODEL.
    """
    if not os.environ.get("GOOGLE_API_KEY"):
        raise RuntimeError(
            "Non-vision models are routed through the Gemini describer, which needs "
            "GOOGLE_API_KEY. Set GOOGLE_API_KEY (or pick a vision-capable MODEL_KEY)."
        )

    model_key = model or os.environ.get("DESCRIBER_MODEL") or DEFAULT_DESCRIBER_MODEL
    # Accept either a bare model_id or a "google/<id>" registry key.
    model_id = model_key.split("/", 1)[1] if "/" in model_key else model_key

    # Reuse the google provider's client + inline-part helpers (lazy SDK import).
    from google.genai import types

    from .providers import google_provider

    client = google_provider._make_client()
    contents = google_provider._image_parts(pages)
    contents.append(types.Part.from_text(text=DESCRIBE_LEADIN))

    config_kwargs = dict(
        system_instruction=DESCRIBE_SYSTEM_PROMPT,
        max_output_tokens=max_output_tokens,
    )
    # Bound thinking when the SDK supports it (older SDKs may not).
    try:
        config_kwargs["thinking_config"] = types.ThinkingConfig(
            thinking_budget=DEFAULT_THINKING_BUDGET
        )
    except Exception:  # noqa: BLE001
        pass
    config = types.GenerateContentConfig(**config_kwargs)

    last_reason = None
    for _attempt in range(DESCRIBE_MAX_ATTEMPTS):
        resp = client.models.generate_content(
            model=model_id, contents=contents, config=config
        )
        text = resp.text
        if text:
            return text
        # Empty response — record why (MAX_TOKENS / RECITATION / ...) and retry.
        cand = (getattr(resp, "candidates", None) or [None])[0]
        last_reason = getattr(cand, "finish_reason", None)

    raise RuntimeError(
        f"Gemini describer returned no text content after {DESCRIBE_MAX_ATTEMPTS} "
        f"attempts (last finish_reason={last_reason})"
    )
