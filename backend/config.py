"""Configuration for the self-contained AI Interview module.

All values are read from environment variables (or a local `.env`). Only
`OPENAI_API_KEY` is required for the text-prep mode. Voice needs Deepgram +
Cartesia keys; video needs Tavus keys.
"""

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

# Always load THIS module's own .env (the file sitting next to this one),
# regardless of the working directory uvicorn is launched from.
_ENV_FILE = str(Path(__file__).resolve().parent / ".env")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=_ENV_FILE, extra="ignore")

    # ── LLM (OpenAI SDK) ─────────────────────────────────────────────────────
    OPENAI_API_KEY: str = ""
    INTERVIEW_LLM_MODEL: str = "gpt-4o-mini"

    # ── Voice interview (optional) ───────────────────────────────────────────
    DEEPGRAM_API_KEY: str = ""                       # STT
    CARTESIA_API_KEY: str = ""                       # TTS
    CARTESIA_VOICE_ID: str = "a0e99841-438c-4a64-b679-ae501e7d6091"

    # ── Video avatar interview (optional, Tavus) ─────────────────────────────
    TAVUS_API_KEY: str = ""
    TAVUS_REPLICA_ID: str = "r9fa0878977a"           # Olivia - Office stock replica
    # Optional + account-specific: an invalid persona_id makes Tavus return 400.
    # Leave empty to use Tavus's default persona (the interview is still driven
    # by the conversational_context + custom_greeting we send).
    TAVUS_PERSONA_ID: str = ""

    # ── Video avatar interview (optional, Anam — economical alternative) ──────
    # Real-time avatar over WebRTC (the frontend uses @anam-ai/js-sdk); this
    # backend only mints a short-lived session token. Anam's built-in LLM drives
    # the interview from the systemPrompt (Option A) — the default ANAM_LLM_ID is
    # Anam's built-in OpenAI GPT-4.1-mini, so no separate LLM is needed.
    # Defaults below are Anam's stock "Cara" avatar + voice. Verify / override
    # via GET /v1/avatars, /v1/voices, /v1/llms?includeDefaults=true on your account.
    ANAM_API_KEY: str = ""
    ANAM_AVATAR_ID: str = "30fa96d0-26c4-4e55-94a0-517025942e18"
    ANAM_VOICE_ID: str = "6bfbe25a-979d-40f3-a92b-5394170af54b"
    ANAM_LLM_ID: str = "0934d97d-0c3a-4f33-91b0-5e136a0ef466"   # built-in GPT-4.1-mini
    ANAM_AVATAR_MODEL: str = "cara-3"
    ANAM_NAME: str = "Olivia"

    # ── Database ─────────────────────────────────────────────────────────────
    # The module owns ONE table (`interview_preps`). Point this at your Postgres
    # to share the same database, e.g.
    #   postgresql+asyncpg://user:pass@host:5432/dbname
    # Defaults to a local SQLite file so it runs with zero setup.
    INTERVIEW_DATABASE_URL: str = "sqlite+aiosqlite:///./interview_module.db"

    # ── Auth (default shim — replace auth.py with your own) ──────────────────
    # When INTERVIEW_AUTH_DISABLED=true, all requests resolve to a single
    # "anonymous" owner. Handy for wiring up the UI before auth is ready.
    INTERVIEW_AUTH_DISABLED: bool = False
    INTERVIEW_JWT_SECRET: str = "change-me"
    INTERVIEW_JWT_ALGORITHM: str = "HS256"


settings = Settings()
