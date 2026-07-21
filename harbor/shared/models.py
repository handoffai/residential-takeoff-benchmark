"""Model registry.

A `model_key` is "provider/model-name". estimator.py splits on the first "/"
to pick the provider, so Together's internal-slash model_ids (e.g.
"zai-org/GLM-5.1") are stored WITHOUT a "together/" prefix here: the registry
key carries the prefix, the `model_id` does not.

`supports_vision` drives the estimator's routing: vision models receive page
images directly; non-vision models go through the Gemini describer first
(see estimator.py / describer.py).
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ModelDef:
    key: str
    label: str
    provider: str
    model_id: str
    supports_vision: bool


# supports_vision: True for all Anthropic models, openai/gpt-5.5,
# google/gemini-3.1-pro-preview;
# False for the three Together models (text-only — routed via the describer).
MODEL_REGISTRY: list[ModelDef] = [
    ModelDef(
        key="anthropic/claude-sonnet-4-6",
        label="Claude Sonnet 4.6",
        provider="anthropic",
        model_id="claude-sonnet-4-6",
        supports_vision=True,
    ),
    ModelDef(
        key="anthropic/claude-opus-4-8",
        label="Claude Opus 4.8",
        provider="anthropic",
        model_id="claude-opus-4-8",
        supports_vision=True,
    ),
    ModelDef(
        key="anthropic/claude-opus-4-7",
        label="Claude Opus 4.7",
        provider="anthropic",
        model_id="claude-opus-4-7",
        supports_vision=True,
    ),
    ModelDef(
        key="anthropic/claude-fable-5",
        label="Claude Fable 5",
        provider="anthropic",
        model_id="claude-fable-5",
        supports_vision=True,
    ),
    ModelDef(
        key="anthropic/claude-haiku-4-5",
        label="Claude Haiku 4.5",
        provider="anthropic",
        model_id="claude-haiku-4-5-20251001",
        supports_vision=True,
    ),
    ModelDef(
        key="openai/gpt-5.6",
        label="GPT 5.6",
        provider="openai",
        model_id="gpt-5.6",
        supports_vision=True,
    ),
    ModelDef(
        key="openai/gpt-5.5",
        label="GPT 5.5",
        provider="openai",
        model_id="gpt-5.5",
        supports_vision=True,
    ),
    ModelDef(
        key="google/gemini-3.1-pro-preview",
        label="Gemini 3.1 Pro",
        provider="google",
        model_id="gemini-3.1-pro-preview",
        supports_vision=True,
    ),
    ModelDef(
        key="together/zai-org/GLM-5.2",
        label="GLM 5.2",
        provider="together",
        model_id="zai-org/GLM-5.2",
        supports_vision=False,
    ),
    ModelDef(
        key="together/zai-org/GLM-5.1",
        label="GLM 5.1",
        provider="together",
        model_id="zai-org/GLM-5.1",
        supports_vision=False,
    ),
    ModelDef(
        key="together/deepseek-ai/DeepSeek-V4-Pro",
        label="DeepSeek V4 Pro",
        provider="together",
        model_id="deepseek-ai/DeepSeek-V4-Pro",
        supports_vision=False,
    ),
    ModelDef(
        key="together/moonshotai/Kimi-K2.6",
        label="Kimi K2.6",
        provider="together",
        model_id="moonshotai/Kimi-K2.6",
        supports_vision=False,
    ),
]


def get_model(key: str) -> ModelDef | None:
    """Return the ModelDef for a registry key, or None if not registered."""
    for m in MODEL_REGISTRY:
        if m.key == key:
            return m
    return None


# provider -> env var carrying that provider's API key.
PROVIDER_ENV: dict[str, str] = {
    "anthropic": "ANTHROPIC_API_KEY",
    "openai": "OPENAI_API_KEY",
    "google": "GOOGLE_API_KEY",
    "together": "TOGETHER_API_KEY",
}
