"""Anthropic vision provider: send PDF pages as image content blocks, get back
the construction estimate JSON. Uses Claude's structured-output format
(json_schema), matching the pattern in examples/tasks/llm-judge-example.
"""

import base64
import os
from pathlib import Path

from anthropic import Anthropic, transform_schema

from ..prompts import USER_PROMPT_LEADIN, build_system_prompt
from ..schemas import EstimateOutput, EstimateRow


DEFAULT_MAX_TOKENS = 16000


def _image_block(path: Path) -> dict:
    data = base64.standard_b64encode(path.read_bytes()).decode("ascii")
    return {
        "type": "image",
        "source": {"type": "base64", "media_type": "image/png", "data": data},
    }


def call(
    model: str,
    pages: list[Path],
    trade: str | None,
    max_tokens: int = DEFAULT_MAX_TOKENS,
) -> list[EstimateRow]:
    """Call an Anthropic vision model with the PDF pages and return parsed EstimateRows."""
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        raise RuntimeError("ANTHROPIC_API_KEY not set")
    client = Anthropic(api_key=api_key)

    content: list[dict] = []
    for p in pages:
        content.append(_image_block(p))
    content.append({"type": "text", "text": USER_PROMPT_LEADIN})

    schema = transform_schema(EstimateOutput.model_json_schema())
    system = build_system_prompt(trade=trade)

    resp = client.messages.create(
        model=model,
        max_tokens=max_tokens,
        system=system,
        messages=[{"role": "user", "content": content}],
        output_config={"format": {"type": "json_schema", "schema": schema}},
    )

    # Claude returns content blocks; the structured-output block carries text.
    text_blocks = [b.text for b in resp.content if getattr(b, "type", None) == "text"]
    if not text_blocks:
        raise RuntimeError("Anthropic returned no text content")
    parsed = EstimateOutput.model_validate_json(text_blocks[0])
    return parsed.rows
