"""Dispatch a model_key like 'anthropic/claude-opus-4-7' to the right provider.

Routing:
  - Look up the model in the registry (shared/models.py). Unknown -> ValueError.
  - Vision-capable models (Anthropic, openai/gpt-5.5, google/gemini-3.1-pro-preview)
    get the page images directly via their provider's call(model_id, pages, trade).
  - Non-vision models (the current Together set) are routed through the Gemini
    describer first: describe_pages(pages) produces a dense text transcription,
    which is then fed to the text-only provider as a `description` instead of
    images.

All provider imports are lazy (per-branch) so a missing SDK for one provider
doesn't break the others at import time.
"""

from __future__ import annotations

import os
from pathlib import Path

from .models import get_model
from .schemas import EstimateRow


def call_model(model_key: str, pages: list[Path], trade: str | None) -> list[EstimateRow]:
    """model_key is 'provider/model-name'. Routes to the right SDK / describer path."""
    model = get_model(model_key)
    if model is None:
        raise ValueError(f"No registry entry for model_key {model_key!r}")

    provider = model.provider
    model_id = model.model_id

    if model.supports_vision:
        if provider == "anthropic":
            from .providers import anthropic_provider

            return anthropic_provider.call(model_id, pages, trade)
        if provider == "openai":
            from .providers import openai_provider

            return openai_provider.call(model_id, pages, trade)
        if provider == "google":
            from .providers import google_provider

            return google_provider.call(model_id, pages, trade)
        if provider == "together":
            # No vision-capable Together model is registered today, but keep the
            # image-first path wired for when one is added.
            from .providers import together_provider

            return together_provider.call(model_id, pages, trade)
        raise ValueError(f"Unknown provider {provider!r} for model_key {model_key!r}")

    # Non-vision path: describe the pages with Gemini, then send the text to the
    # text-only provider. The describer model is overridable via DESCRIBER_MODEL.
    from .describer import describe_pages

    describer_model = os.environ.get("DESCRIBER_MODEL")
    description = describe_pages(pages, model=describer_model)

    if provider == "together":
        from .providers import together_provider

        return together_provider.call(model_id, pages, trade, description=description)

    raise ValueError(
        f"Non-vision provider {provider!r} (model_key {model_key!r}) has no text-only path wired"
    )
