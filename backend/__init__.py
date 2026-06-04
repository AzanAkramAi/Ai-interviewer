"""Self-contained AI Interview module (FastAPI).

Three capabilities, fed context directly (no external Job/User tables):
  1. Interview Prep  — text Q&A bank, salary/company research, study plan, coach
  2. Voice interview — real-time spoken mock interview (Deepgram + Cartesia)
  3. Video interview — Tavus avatar session

Quick integration into a FastAPI app:

    from fastapi import FastAPI
    from interview_module.backend import register, init_db

    app = FastAPI()
    register(app)                       # mounts REST routes + the voice WS route

    @app.on_event("startup")
    async def _startup():
        await init_db()                 # skip if you manage the schema via Alembic

Then set OPENAI_API_KEY (+ DEEPGRAM/CARTESIA/TAVUS keys for voice/video) and
replace the two functions in `auth.py` with your own auth. See README.md.
"""

from fastapi import FastAPI

from .database import Base, init_db
from .models import InterviewPrep
from .routes import router
from .voice import voice_interview_endpoint

__all__ = [
    "register",
    "router",
    "voice_interview_endpoint",
    "init_db",
    "Base",
    "InterviewPrep",
]


def register(app: FastAPI, *, prefix: str = "") -> None:
    """Mount the interview REST routes and the voice-interview WebSocket route.

    `prefix` is prepended to both (e.g. prefix="/api" →
    `/api/interview/...` and `/api/ws/voice-interview/{prep_id}`).
    """
    app.include_router(router, prefix=prefix)
    app.add_api_websocket_route(
        f"{prefix}/ws/voice-interview/{{prep_id}}",
        voice_interview_endpoint,
    )
