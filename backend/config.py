"""Configuration for the self-contained AI Interview module.

All values are read from environment variables (or a local `.env`). Only
`OPENAI_API_KEY` is required for the text-prep mode. Voice needs Deepgram +
Cartesia keys; video needs Tavus keys.
"""

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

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
    TAVUS_PERSONA_ID: str = "p526ecdcfdef"           # Interviewer persona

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
