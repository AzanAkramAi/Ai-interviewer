"""Tavus CVI (video avatar) interview session helpers.

Creates a Tavus conversation seeded with the same questions the voice interview
uses, so the avatar ("Olivia") asks a consistent set. Reads context off the
prep row — no external Job table.
"""

import httpx
from fastapi import HTTPException

from .config import settings
from .models import InterviewPrep

TAVUS_BASE = "https://tavusapi.com/v2"


def _build_tavus_questions(prep: InterviewPrep) -> list[dict]:
    """Extract a balanced set of interview questions from the prep record."""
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


async def create_conversation(prep: InterviewPrep) -> dict:
    """Create a Tavus conversation for a human-avatar interview session.

    Injects the prep questions so the avatar asks the same questions as the
    voice interview. Returns the conversation URL + metadata.
    """
    if not settings.TAVUS_API_KEY:
        raise HTTPException(status_code=503, detail="Tavus is not configured")

    job_title = prep.job_title or "the role"
    company   = prep.company   or "the company"

    questions = _build_tavus_questions(prep)
    total = len(questions) if questions else 8

    # ── Custom greeting embeds Q1 as pre-generated TTS (zero LLM delay) ─────
    if questions:
        q1_text = questions[0]["question"]
        q1_hint = questions[0].get("hint", "")
        custom_greeting = (
            f"Hi! I'm Olivia, your interviewer for {job_title} at {company}. "
            f"We have {total} questions today. Let's get straight into it. "
            f"QUESTION 1: {q1_text}"
        )
        remaining = questions[1:]
        q_lines = []
        for i, q in enumerate(remaining, 2):
            line = f"QUESTION {i}: {q['question']}"
            if q.get("hint"):
                line += f" (hint if asked: {q['hint']})"
            q_lines.append(line)
        questions_block = "\n".join(q_lines) if q_lines else "No further questions."
        q1_hint_line = f"\nQ1 hint if asked to clarify: {q1_hint}" if q1_hint else ""
    else:
        custom_greeting = (
            f"Hi! I'm Olivia, your interviewer for {job_title} at {company}. "
            f"We have {total} questions today. Let's start: "
            "QUESTION 1: Tell me about yourself and your background relevant to this role."
        )
        questions_block = "Ask 7 more questions: technical, behavioral, situational, cultural."
        q1_hint_line = ""

    conversational_context = (
        f"ROLE: {job_title} | COMPANY: {company} | TOTAL: {total} questions\n"
        f"Q1 ALREADY ASKED in greeting.{q1_hint_line}\n\n"
        f"REMAINING QUESTIONS:\n{questions_block}"
    )

    payload = {
        "replica_id": settings.TAVUS_REPLICA_ID,
        "conversation_name": f"Interview: {job_title} at {company}",
        "conversational_context": conversational_context,
        "custom_greeting": custom_greeting,
        "properties": {
            "max_call_duration": 1800,
            "enable_recording": False,
            "enable_closed_captions": False,
            "language": "english",
        },
    }
    # persona_id is OPTIONAL and account-specific — an id from another account
    # returns 400 "Invalid persona_id". Only send it when configured; otherwise
    # Tavus uses its default persona (the interview is still driven by the
    # conversational_context + custom_greeting above).
    if settings.TAVUS_PERSONA_ID:
        payload["persona_id"] = settings.TAVUS_PERSONA_ID

    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            f"{TAVUS_BASE}/conversations",
            headers={
                "x-api-key": settings.TAVUS_API_KEY,
                "Content-Type": "application/json",
            },
            json=payload,
        )

    if resp.status_code not in (200, 201):
        raise HTTPException(status_code=502, detail=f"Tavus error: {resp.text}")

    data = resp.json()
    return {
        "conversation_url": data.get("conversation_url"),
        "conversation_id":  data.get("conversation_id"),
        "job_title": job_title,
        "company":   company,
        "total_questions": total,
    }


async def conversation_status(conversation_id: str) -> dict:
    """Poll Tavus conversation status. Returns ended=True when complete."""
    if not settings.TAVUS_API_KEY:
        return {"ended": False}

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(
            f"{TAVUS_BASE}/conversations/{conversation_id}",
            headers={"x-api-key": settings.TAVUS_API_KEY},
        )

    if resp.status_code != 200:
        return {"ended": False}

    data = resp.json()
    status = data.get("status", "")
    ended = status in ("ended", "error", "failed")
    return {"ended": ended, "status": status}
