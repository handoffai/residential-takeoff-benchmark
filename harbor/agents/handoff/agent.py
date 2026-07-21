"""Harbor agent class — invokes run_inference.py inside the task's container.

The actual model call happens via /workspace/run_inference.py, baked into the
agent container by build-tasks.py. This thin class just plumbs the
MODEL_KEY through the environment and triggers the script.

If you're running on Harbor: register this class via Harbor's agent
discovery (see Harbor docs). If you're running offline, you don't need this
file — invoke run_inference.py directly inside any Python env that has the
shared/ lib + provider SDKs installed.
"""

from __future__ import annotations

import os
from typing import Any


try:
    # Optional: only present when running under Harbor.
    from harbor.agents.base import BaseAgent  # type: ignore
except ImportError:  # pragma: no cover - allows the file to import outside Harbor
    BaseAgent = object  # type: ignore


class HandoffAgent(BaseAgent):
    """Calls a vision LLM with PDF page images and writes predictions.json."""

    @staticmethod
    def name() -> str:
        return "handoff"

    async def run(self, instruction: str, environment: Any, context: Any) -> None:
        # Model name: Harbor's -m flag plumbs through `context.model` in current
        # versions. If that attribute is missing, fall back to MODEL_KEY env.
        model_key = getattr(context, "model", None) or os.environ.get("MODEL_KEY")
        if not model_key:
            raise RuntimeError(
                "No model selected. Pass -m provider/model on the harbor CLI, "
                "or set MODEL_KEY in the task's [environment.env]."
            )
        # TRADE_NAME is set on the task's [environment.env] by build-tasks.py.
        await environment.exec(
            f'MODEL_KEY="{model_key}" python /workspace/run_inference.py',
            user="agent",
        )
