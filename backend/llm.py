"""OpenAI SDK adapter.

The agent/voice code was written against a LangChain-style chat model whose
only used surface is `await llm.ainvoke(prompt)` returning an object with a
`.content` string. This module reproduces that exact surface on top of the
OpenAI SDK so the ported logic is unchanged.

`get_llm(...)` keeps the original signature (it accepts `task` and
`preferred_model`) so call sites need no edits. A `preferred_model` is only
honored if it names an OpenAI model (starts with "gpt"); otherwise the
configured default (gpt-4o-mini) is used.
"""

from dataclasses import dataclass
from typing import Optional

from openai import AsyncOpenAI

from .config import settings


@dataclass
class LLMResponse:
    content: str


class OpenAILLM:
    def __init__(self, model: str):
        self._client = AsyncOpenAI(api_key=settings.OPENAI_API_KEY)
        self._model = model

    async def ainvoke(self, prompt: str) -> LLMResponse:
        resp = await self._client.chat.completions.create(
            model=self._model,
            messages=[{"role": "user", "content": prompt}],
        )
        content = resp.choices[0].message.content or ""
        return LLMResponse(content=content)


def get_llm(
    task: str = "",
    preferred_model: Optional[str] = None,
    **_kwargs,
) -> OpenAILLM:
    model = (
        preferred_model
        if (preferred_model or "").startswith("gpt")
        else settings.INTERVIEW_LLM_MODEL
    )
    return OpenAILLM(model=model)
