"""Google Gemini vision provider, built on the google-genai SDK (the new
`from google import genai` client — NOT the legacy `google.generativeai`).

SDK surface used (verified against google-genai 2.10.0):
    from google import genai
    from google.genai import types
    client = genai.Client(api_key=...)
    client.models.generate_content(model=..., contents=[Part, ...], config=...)

- Page images go in as inline parts: types.Part.from_bytes(data=..., mime_type=...).
- The lead-in text is a types.Part.from_text(...) part.
- The system prompt goes in config.system_instruction (NOT in contents).
- Structured output: config.response_mime_type="application/json" plus
  config.response_schema=EstimateOutput (the pydantic model — most robust against
  nullable fields, vs. a hand-rolled JSON schema).
- response.text carries the JSON; parse via _common.parse_rows.
"""

from __future__ import annotations

import os
from pathlib import Path

from ..prompts import USER_PROMPT_LEADIN, build_system_prompt
from ..schemas import EstimateOutput, EstimateRow
from . import _common

DEFAULT_MAX_OUTPUT_TOKENS = 32000


def _make_client():
    """Build a genai.Client from GOOGLE_API_KEY (lazy import keeps the SDK
    optional for other providers). Raises RuntimeError if the key is missing."""
    api_key = os.environ.get("GOOGLE_API_KEY")
    if not api_key:
        raise RuntimeError("GOOGLE_API_KEY not set")
    from google import genai  # lazy: only import when Gemini is actually used

    return genai.Client(api_key=api_key)


def _image_parts(pages: list[Path]):
    """Build inline image Parts for each page (PNG bytes)."""
    from google.genai import types

    return [
        types.Part.from_bytes(data=Path(p).read_bytes(), mime_type="image/png")
        for p in pages
    ]


def call(
    model: str,
    pages: list[Path],
    trade: str | None,
    max_output_tokens: int = DEFAULT_MAX_OUTPUT_TOKENS,
) -> list[EstimateRow]:
    """Call a Gemini vision model with the PDF pages and return parsed EstimateRows."""
    from google.genai import types

    client = _make_client()
    system = build_system_prompt(trade=trade)

    contents = _image_parts(pages)
    contents.append(types.Part.from_text(text=USER_PROMPT_LEADIN))

    config = types.GenerateContentConfig(
        system_instruction=system,
        response_mime_type="application/json",
        response_schema=EstimateOutput,
        max_output_tokens=max_output_tokens,
    )

    resp = client.models.generate_content(model=model, contents=contents, config=config)
    text = resp.text
    if not text:
        raise RuntimeError("Gemini returned no text content")
    return _common.parse_rows(text)
