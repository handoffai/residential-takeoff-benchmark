"""Together provider. Uses the OpenAI SDK pointed at Together's OpenAI-compatible
endpoint (base_url=https://api.together.xyz/v1).

Together's models are loose about JSON-schema enforcement, so we use
response_format={"type":"json_object"} (NOT json_schema) and restate the
envelope contract + EstimateRow schema by appending it to the system prompt.

Vision vs. text:
    The current Together models in the registry are marked supports_vision=False,
    so the estimator (estimator.py) never sends them raw images. Instead it runs
    the Gemini describer first and passes the resulting page-by-page text via the
    `description` kwarg here — when `description` is set, we send it as a single
    text block in the user message instead of any image parts.

    call() still accepts (model, pages, trade) uniformly so a future vision-capable
    Together model could be routed image-first (supports_vision=True) and this
    provider would build image_url parts exactly like openai_provider.py. With
    `description` provided, `pages` is ignored.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from openai import OpenAI

from ..prompts import USER_PROMPT_LEADIN, build_system_prompt
from ..schemas import EstimateRow
from . import _common
from .openai_provider import JSON_SCHEMA_FOR_OUTPUT

TOGETHER_BASE_URL = "https://api.together.xyz/v1"
DEFAULT_MAX_TOKENS = 32000
# Open-source models intermittently emit malformed JSON / schema-violating
# output; re-sample a few times before failing the trial.
TOGETHER_MAX_ATTEMPTS = 4


def _system_with_schema(trade: str | None) -> str:
    """Append the explicit envelope contract + EstimateRow schema to the system
    prompt (belt-and-suspenders, since Together ignores json_schema)."""
    base = build_system_prompt(trade=trade)
    return (
        f"{base}\n\n"
        'Return a single JSON object with the shape: {"rows": [ EstimateRow, EstimateRow, ... ]}.\n'
        "Do NOT return a bare array. Do NOT return a single EstimateRow at the top level. "
        'The top-level object MUST have a "rows" key whose value is an array.\n\n'
        "Each EstimateRow follows this JSON Schema:\n"
        f"{json.dumps(JSON_SCHEMA_FOR_OUTPUT)}"
    )


def _image_part(path: Path) -> dict:
    b64 = _common.encode_image_b64(path)
    return {
        "type": "image_url",
        "image_url": {"url": f"data:image/png;base64,{b64}"},
    }


def call(
    model: str,
    pages: list[Path],
    trade: str | None,
    description: str | None = None,
    max_tokens: int = DEFAULT_MAX_TOKENS,
) -> list[EstimateRow]:
    """Call a Together model and return parsed EstimateRows.

    If `description` is provided (the describer path for non-vision models), send
    it as text and ignore `pages`. Otherwise build image_url parts from `pages`
    (vision path, only relevant for a hypothetical vision-capable Together model).
    """
    api_key = os.environ.get("TOGETHER_API_KEY")
    if not api_key:
        raise RuntimeError("TOGETHER_API_KEY not set")
    client = OpenAI(api_key=api_key, base_url=TOGETHER_BASE_URL)

    if description is not None:
        user_content: str | list[dict] = (
            f"{USER_PROMPT_LEADIN}\n\n"
            "The plan-set pages have been transcribed page-by-page below "
            "(no images are available to you; rely on this transcription):\n\n"
            f"{description}"
        )
    else:
        parts: list[dict] = [_image_part(p) for p in pages]
        parts.append({"type": "text", "text": USER_PROMPT_LEADIN})
        user_content = parts

    # Together's open-source models are loose about JSON-schema enforcement and
    # intermittently emit malformed JSON or schema-violating output. Both vary
    # per sample, so re-sample a few times before giving up.
    messages = [
        {"role": "system", "content": _system_with_schema(trade)},
        {"role": "user", "content": user_content},
    ]
    last_err: Exception | None = None
    for _attempt in range(TOGETHER_MAX_ATTEMPTS):
        resp = client.chat.completions.create(
            model=model,
            max_tokens=max_tokens,
            messages=messages,
            response_format={"type": "json_object"},
        )
        text = resp.choices[0].message.content
        if not text:
            last_err = RuntimeError("Together returned no message content")
            continue
        try:
            return _common.parse_rows(text)
        except Exception as e:  # noqa: BLE001 — malformed JSON / schema violation
            last_err = e

    raise RuntimeError(
        f"Together output failed to parse after {TOGETHER_MAX_ATTEMPTS} attempts: "
        f"{type(last_err).__name__}: {str(last_err)[:200]}"
    )
