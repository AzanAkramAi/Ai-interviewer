"""Standalone runner for the interview module — smoke-test it before integrating.

Run from the directory that CONTAINS `interview_module/` (e.g. the repo root):

    uvicorn interview_module.backend.main:app --reload --port 8090
    # or:
    python -m interview_module.backend.main

This mounts the full module under `/api` (REST + voice WebSocket), enables CORS
for a local frontend, and adds two DEV-ONLY helpers so the demo frontend can
authenticate without you building auth first:

    GET  /api/health      → which features are configured
    POST /api/dev/login   → mints a JWT the default auth.py shim accepts

⚠️  Remove `/api/dev/login` (and tighten CORS) before any real deployment, and
    replace the functions in `auth.py` with your own auth.
"""

from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

import jwt
import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import init_db, register
from .config import settings

API_PREFIX = "/api"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_db()           # creates the interview_preps table if missing
    yield


app = FastAPI(title="AI Interview Module (standalone)", lifespan=lifespan)

# Dev CORS — wide open so any local frontend works. Tighten for production.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount the module: REST at /api/interview/*, WS at /api/ws/voice-interview/{id}
register(app, prefix=API_PREFIX)


@app.get(f"{API_PREFIX}/health")
async def health():
    return {
        "ok": True,
        "features": {
            "prep_llm": bool(settings.OPENAI_API_KEY),
            "voice": bool(settings.DEEPGRAM_API_KEY and settings.CARTESIA_API_KEY),
            "video_tavus": bool(settings.TAVUS_API_KEY),
            "video_anam": bool(settings.ANAM_API_KEY),
        },
        "auth_disabled": settings.INTERVIEW_AUTH_DISABLED,
        "llm_model": settings.INTERVIEW_LLM_MODEL,
    }


@app.post(f"{API_PREFIX}/dev/login")
async def dev_login(user: str = "demo-user"):
    """DEV ONLY — mint a JWT the default auth.py shim will accept."""
    payload = {
        "sub": user,
        "exp": datetime.now(timezone.utc) + timedelta(hours=12),
    }
    token = jwt.encode(
        payload,
        settings.INTERVIEW_JWT_SECRET,
        algorithm=settings.INTERVIEW_JWT_ALGORITHM,
    )
    return {"token": token, "user": user}


if __name__ == "__main__":
    uvicorn.run(
        "interview_module.backend.main:app",
        host="0.0.0.0",
        port=8090,
        reload=True,
    )
