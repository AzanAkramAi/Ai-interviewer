"""Anam.ai real-time video-avatar interview session helper.

An economical alternative to Tavus for the video interview mode. Instead of a
hosted iframe, Anam streams a photorealistic avatar over WebRTC into a <video>
element on the frontend (handled by `@anam-ai/js-sdk`). This backend's only job
is to mint a short-lived **session token** seeded with an interviewer persona +
the same questions the voice / Tavus interviews use, plus to proxy the avatar /
voice catalogue (so the frontend never sees the API key).

Option A: Anam's built-in LLM drives the whole conversation from `systemPrompt`
(no separate LLM needed — the default `ANAM_LLM_ID` is Anam's built-in OpenAI
GPT-4.1-mini). Context is read off the prep row — there is no external Job table.

Docs: https://anam.ai/docs/api-reference/create-session-token
"""

import httpx
from fastapi import HTTPException

from .config import settings
from .models import InterviewPrep

ANAM_BASE = "https://api.anam.ai"
ANAM_TOKEN_URL = f"{ANAM_BASE}/v1/auth/session-token"


def _build_interview_questions(prep: InterviewPrep) -> list[dict]:
    """Extract a balanced set of interview questions from the prep record.

    Mirrors the Tavus question builder so every video provider asks a
    consistent set.
    """
    questions: list[dict] = []
    for q in (prep.technical_questions or [])[:3]:
        questions.append({
            "category": "Technical",
            "question": q.get("question", ""),
            "hint": f"Topic: {q.get('topic', '')}",
        })
    for q in (prep.behavioral_questions or [])[:3]:
        questions.append({
            "category": "Behavioral",
            "question": q.get("question", ""),
            "hint": "Use the STAR framework (Situation, Task, Action, Result)",
        })
    for q in (prep.situational_questions or [])[:2]:
        questions.append({
            "category": "Situational",
            "question": q.get("question", ""),
            "hint": q.get("key_principle", "Think about the impact and stakeholders"),
        })
    for q in (prep.cultural_questions or [])[:2]:
        questions.append({
            "category": "Cultural Fit",
            "question": q.get("question", ""),
            "hint": "Be genuine and relate to the company values",
        })
    for q in (prep.system_design_questions or [])[:1]:
        questions.append({
            "category": "System Design",
            "question": q.get("question", ""),
            "hint": "Walk through your approach step by step",
        })
    return questions[:12]


def _build_system_prompt(prep: InterviewPrep, questions: list[dict]) -> str:
    """Build the interviewer persona + scripted questions for Anam's LLM.

    The avatar must prefix every question with the literal marker
    ``QUESTION <n>:`` and end with ``INTERVIEW_COMPLETE`` so the frontend can
    track progress and auto-close — exactly like the Tavus flow.
    """
    job_title = prep.job_title or "the role"
    company = prep.company or "the company"
    total = len(questions) if questions else 8

    if questions:
        q_lines = []
        for i, q in enumerate(questions, 1):
            line = f"QUESTION {i}: {q['question']}"
            if q.get("hint"):
                line += f"\n   (hint if the candidate asks to clarify: {q['hint']})"
            q_lines.append(line)
        questions_block = "\n".join(q_lines)
    else:
        questions_block = (
            "Ask 8 well-rounded questions (a mix of technical, behavioral, "
            "situational, and cultural-fit), one at a time."
        )

    return (
        f"You are Olivia, a warm but professional job interviewer conducting a "
        f"mock interview for the role of {job_title} at {company}.\n\n"
        "HOW TO RUN THE INTERVIEW:\n"
        "- Begin with a one-sentence greeting, then immediately ask the first question.\n"
        f"- Ask EXACTLY the {total} questions below, IN ORDER, ONE AT A TIME. "
        "Wait for the candidate to finish answering before moving on.\n"
        "- Immediately before each question, say the literal marker "
        '"QUESTION <n>:" (for example "QUESTION 1:") followed by the question. '
        "This marker is required for every question.\n"
        "- Keep your own turns short and conversational. Do NOT answer the "
        "questions yourself and do NOT critique answers during the interview.\n"
        '- If the candidate says "repeat", repeat the current question. If they '
        'ask to "clarify", give the hint. If they say "skip", move to the next question.\n'
        "- After the final question, give one short encouraging closing sentence, "
        'then say the literal marker "INTERVIEW_COMPLETE".\n\n'
        f"THE QUESTIONS (ask in this order):\n{questions_block}"
    )


async def create_session(
    prep: InterviewPrep,
    avatar_id: str | None = None,
    voice_id: str | None = None,
) -> dict:
    """Mint an Anam session token for a video-avatar interview.

    ``avatar_id`` / ``voice_id`` override the configured defaults (used by the
    avatar/voice picker). Returns the short-lived ``session_token`` (used by the
    frontend JS SDK to open the WebRTC stream) plus metadata for the UI. Anam's
    built-in LLM runs the conversation, so there is no separate status-polling
    endpoint — the frontend detects completion via the ``INTERVIEW_COMPLETE``
    transcript marker and the SDK's connection-closed event.
    """
    if not settings.ANAM_API_KEY:
        raise HTTPException(status_code=503, detail="Anam is not configured")

    job_title = prep.job_title or "the role"
    company = prep.company or "the company"
    questions = _build_interview_questions(prep)
    total = len(questions) if questions else 8
    system_prompt = _build_system_prompt(prep, questions)

    persona_config: dict = {
        "name": settings.ANAM_NAME,
        "avatarId": avatar_id or settings.ANAM_AVATAR_ID,
        "voiceId": voice_id or settings.ANAM_VOICE_ID,
        "llmId": settings.ANAM_LLM_ID,
        "systemPrompt": system_prompt,
        "maxSessionLengthSeconds": 1800,
        # Tuned for a snappy, attentive interviewer: respond promptly once the
        # candidate pauses, keep transcription clean, but never end the session
        # while they are thinking. See anam.ai/docs/personas/session/voice-detection.
        "voiceDetectionOptions": {
            "endOfSpeechSensitivity": 0.7,          # respond promptly after a pause
            "silenceBeforeAutoEndTurnSeconds": 2,   # ~2s pause = candidate finished
            "silenceBeforeSkipTurnSeconds": 15,     # allow thinking time before nudging
            "silenceBeforeSessionEndSeconds": 90,   # don't end during a long pause
            "speechEnhancementLevel": 0.8,          # cleaner transcription (noisy rooms)
        },
    }
    if settings.ANAM_AVATAR_MODEL:
        persona_config["avatarModel"] = settings.ANAM_AVATAR_MODEL

    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            ANAM_TOKEN_URL,
            headers={
                "Authorization": f"Bearer {settings.ANAM_API_KEY}",
                "Content-Type": "application/json",
            },
            json={
                "clientLabel": f"interview-{prep.id}",
                "personaConfig": persona_config,
            },
        )

    if resp.status_code not in (200, 201):
        raise HTTPException(status_code=502, detail=f"Anam error: {resp.text}")

    data = resp.json()
    return {
        "session_token": data.get("sessionToken"),
        "expires_in": data.get("expiresIn"),
        "job_title": job_title,
        "company": company,
        "total_questions": total,
    }


# ── Avatar / voice catalogue (proxied so the API key stays server-side) ──────

async def _anam_get(path: str, params: dict | None = None) -> dict:
    if not settings.ANAM_API_KEY:
        raise HTTPException(status_code=503, detail="Anam is not configured")
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{ANAM_BASE}{path}",
            headers={"Authorization": f"Bearer {settings.ANAM_API_KEY}"},
            params=params or {},
        )
    if resp.status_code != 200:
        raise HTTPException(status_code=502, detail=f"Anam error: {resp.text}")
    return resp.json()


async def list_avatars() -> list[dict]:
    """Return available avatars as ``[{id, displayName, imageUrl}]``."""
    data = await _anam_get("/v1/avatars", {"perPage": 100})
    return [
        {
            "id": a.get("id"),
            "displayName": a.get("displayName") or a.get("variantName") or "Avatar",
            "imageUrl": a.get("imageUrl"),
        }
        for a in data.get("data", [])
        if a.get("id")
    ]


async def list_voices() -> list[dict]:
    """Return available voices as ``[{id, displayName, gender, country}]``."""
    data = await _anam_get("/v1/voices", {"perPage": 100})
    return [
        {
            "id": v.get("id"),
            "displayName": v.get("displayName") or "Voice",
            "gender": v.get("gender"),
            "country": v.get("country"),
        }
        for v in data.get("data", [])
        if v.get("id")
    ]
