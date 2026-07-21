"""OpenAI vision provider: send PDF pages as image_url content parts, get back
the construction estimate JSON via the chat.completions structured-output
(json_schema strict mode). Mirrors anthropic_provider.py's surface.
"""

from __future__ import annotations

import os
from pathlib import Path

from openai import OpenAI

from ..prompts import USER_PROMPT_LEADIN, build_system_prompt
from ..schemas import EstimateRow
from . import _common

DEFAULT_MAX_COMPLETION_TOKENS = 32000

# JSON schema for the rows envelope. OpenAI strict
# mode requires every property listed in `required` and additionalProperties:false,
# so nullable fields are declared with type ["<t>", "null"] and still required.
JSON_SCHEMA_FOR_OUTPUT: dict = {
    "type": "object",
    "additionalProperties": False,
    "required": ["rows"],
    "properties": {
        "rows": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "label",
                    "qty",
                    "uom",
                    "rateUsd",
                    "category",
                    "sectionName",
                    "roomName",
                    "description",
                    "markupPct",
                    "taxable",
                    "internalLabel",
                    "rowTotalCostUsd",
                ],
                "properties": {
                    "label": {"type": "string"},
                    "qty": {"type": "number"},
                    "uom": {"type": "string"},
                    "rateUsd": {"type": "number"},
                    "category": {
                        "type": "string",
                        "description": "One of: m (material), l (labor), lm (labor + material), o (other)",
                    },
                    "sectionName": {"type": "string"},
                    "roomName": {"type": ["string", "null"]},
                    "description": {"type": ["string", "null"]},
                    "markupPct": {"type": ["number", "null"]},
                    "taxable": {"type": ["boolean", "null"]},
                    "internalLabel": {"type": ["string", "null"]},
                    "rowTotalCostUsd": {"type": ["number", "null"]},
                },
            },
        }
    },
}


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
    max_completion_tokens: int = DEFAULT_MAX_COMPLETION_TOKENS,
) -> list[EstimateRow]:
    """Call an OpenAI vision model with the PDF pages and return parsed EstimateRows."""
    api_key = os.environ.get("OPENAI_API_KEY")
    if not api_key:
        raise RuntimeError("OPENAI_API_KEY not set")
    client = OpenAI(api_key=api_key)

    content: list[dict] = [_image_part(p) for p in pages]
    content.append({"type": "text", "text": USER_PROMPT_LEADIN})

    system = build_system_prompt(trade=trade)

    resp = client.chat.completions.create(
        model=model,
        max_completion_tokens=max_completion_tokens,
        messages=[
            {"role": "system", "content": system},
            {"role": "user", "content": content},
        ],
        response_format={
            "type": "json_schema",
            "json_schema": {
                "name": "estimate_output",
                "strict": True,
                "schema": JSON_SCHEMA_FOR_OUTPUT,
            },
        },
    )

    text = resp.choices[0].message.content
    if not text:
        raise RuntimeError("OpenAI returned no message content")
    return _common.parse_rows(text)
