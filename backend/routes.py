"""REST routes for the self-contained interview module.

Endpoints (all mounted under `/interview`):
  POST /interview/prepare                  → create + generate a prep (background)
  GET  /interview/list                     → list the caller's preps
  GET  /interview/{prep_id}                → fetch one prep (poll until status=completed)
  POST /interview/{prep_id}/chat           → chat with the AI coach
  POST /interview/{prep_id}/tavus-session  → start a Tavus video interview
  GET  /interview/tavus-status/{conv_id}   → poll Tavus conversation status
  POST /interview/{prep_id}/anam-session   → start an Anam video interview (mint token)
"""

import asyncio
import json

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .auth import get_owner_id
from .database import AsyncSessionLocal, get_db
from .log import get_logger
from .models import InterviewPrep
from .schemas import InterviewChatRequest, PrepareRequest, PrepResponse
from . import tavus as tavus_service
from . import anam as anam_service

logger = get_logger()

router = APIRouter(prefix="/interview", tags=["Interview"])


# ── Serialization helpers ─────────────────────────────────────────────────────────

def _safe_list(val) -> list:
    if val is None:
        return []
    if isinstance(val, list):
        return val
    if isinstance(val, str):
        try:
            parsed = json.loads(val)
            return parsed if isinstance(parsed, list) else []
        except Exception:
            return []
    return []


def _safe_dict(val) -> dict:
    if val is None:
        return {}
    if isinstance(val, dict):
        return val
    if isinstance(val, str):
        try:
            parsed = json.loads(val)
            return parsed if isinstance(parsed, dict) else {}
        except Exception:
            return {}
    return {}


def _to_response(prep: InterviewPrep) -> PrepResponse:
    return PrepResponse(
        id=prep.id,
        owner_id=prep.owner_id,
        job_title=prep.job_title,
        company=prep.company,
        company_research=_safe_dict(prep.company_research),
        technical_questions=_safe_list(prep.technical_questions),
        behavioral_questions=_safe_list(prep.behavioral_questions),
        situational_questions=_safe_list(prep.situational_questions),
        cultural_questions=_safe_list(prep.cultural_questions),
        system_design_questions=_safe_list(prep.system_design_questions),
        coding_challenges=_safe_list(prep.coding_challenges),
        salary_research=_safe_dict(prep.salary_research),
        tips=_safe_list(prep.tips),
        questions_to_ask=_safe_list(prep.questions_to_ask),
        study_plan=_safe_dict(prep.study_plan),
        prep_score=prep.prep_score,
        status=prep.status,
        created_at=str(prep.created_at) if prep.created_at else None,
    )


# ── Background generation ──────────────────────────────────────────────────────────

async def _save_prep(prep_id: str, prep_data: dict, status: str = "completed") -> None:
    async with AsyncSessionLocal() as db:
        result = await db.execute(select(InterviewPrep).where(InterviewPrep.id == prep_id))
        prep = result.scalar_one_or_none()
        if prep:
            prep.company_research        = prep_data.get("company_research", {})
            prep.technical_questions     = prep_data.get("technical_questions", [])
            prep.behavioral_questions    = prep_data.get("behavioral_questions", [])
            prep.situational_questions   = prep_data.get("situational_questions", [])
            prep.cultural_questions      = prep_data.get("cultural_questions", [])
            prep.system_design_questions = prep_data.get("system_design_questions", [])
            prep.coding_challenges       = prep_data.get("coding_challenges", [])
            prep.salary_research         = prep_data.get("salary_research", {})
            prep.tips                    = prep_data.get("tips", [])
            prep.questions_to_ask        = prep_data.get("questions_to_ask", [])
            prep.study_plan              = prep_data.get("study_plan", {})
            prep.status                  = status
            await db.commit()


async def _mark_failed(prep_id: str) -> None:
    try:
        async with AsyncSessionLocal() as db:
            result = await db.execute(select(InterviewPrep).where(InterviewPrep.id == prep_id))
            prep = result.scalar_one_or_none()
            if prep and prep.status == "generating":
                prep.status = "failed"
                await db.commit()
    except Exception:
        pass


async def _generate_prep_background(
    prep_id: str, job_title: str, company: str, description: str,
    candidate_summary: str | None,
) -> None:
    """Background task: generate interview prep and persist to DB."""
    from .agent import generate_interview_prep

    try:
        tailored_cv_data = (
            {"candidate_summary": candidate_summary} if candidate_summary else None
        )
        # Each internal LLM call has its own 90s timeout; cap the whole job at 4 min.
        prep_data = await asyncio.wait_for(
            generate_interview_prep(job_title, company, description, tailored_cv_data),
            timeout=240.0,
        )
        await _save_prep(prep_id, prep_data, "completed")
        logger.info("interview_prep_saved", prep_id=prep_id)
    except asyncio.TimeoutError:
        await _mark_failed(prep_id)
        logger.error("interview_prep_timeout", prep_id=prep_id)
    except Exception as e:
        await _mark_failed(prep_id)
        logger.error("interview_prep_failed", prep_id=prep_id, error=str(e))


# ── Routes ─────────────────────────────────────────────────────────────────────────

@router.post("/prepare", response_model=PrepResponse, status_code=201)
async def create_interview_prep(
    body: PrepareRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    owner_id: str = Depends(get_owner_id),
):
    """Create a prep row and generate materials in the background.

    Context (role, company, JD, candidate summary) is fed in directly — there
    is no dependency on an external job record.
    """
    prep = InterviewPrep(
        owner_id=body.owner_id or owner_id,
        job_title=body.job_title,
        company=body.company,
        job_description=body.job_description or "",
        candidate_summary=body.candidate_summary,
        status="generating",
    )
    db.add(prep)
    await db.commit()
    await db.refresh(prep)

    background_tasks.add_task(
        _generate_prep_background,
        prep.id, body.job_title, body.company,
        body.job_description or "", body.candidate_summary,
    )
    return _to_response(prep)


@router.get("/list")
async def list_preps(
    db: AsyncSession = Depends(get_db),
    owner_id: str = Depends(get_owner_id),
):
    result = await db.execute(
        select(InterviewPrep)
        .where(InterviewPrep.owner_id == owner_id)
        .order_by(InterviewPrep.created_at.desc())
    )
    preps = result.scalars().all()
    return {"preps": [_to_response(p) for p in preps], "total": len(preps)}


@router.get("/{prep_id}", response_model=PrepResponse)
async def get_prep(
    prep_id: str,
    db: AsyncSession = Depends(get_db),
    owner_id: str = Depends(get_owner_id),
):
    result = await db.execute(
        select(InterviewPrep).where(InterviewPrep.id == prep_id)
    )
    prep = result.scalar_one_or_none()
    if not prep or (prep.owner_id and prep.owner_id != owner_id):
        raise HTTPException(status_code=404, detail="Interview prep not found")
    return _to_response(prep)


@router.post("/{prep_id}/chat")
async def chat_with_prep_coach(
    prep_id: str,
    body: InterviewChatRequest,
    db: AsyncSession = Depends(get_db),
    owner_id: str = Depends(get_owner_id),
):
    from .agent import chat_with_coach

    result = await db.execute(select(InterviewPrep).where(InterviewPrep.id == prep_id))
    prep = result.scalar_one_or_none()
    if not prep or (prep.owner_id and prep.owner_id != owner_id):
        raise HTTPException(status_code=404, detail="Interview prep not found")

    prep_data = {
        "company_research": prep.company_research or {},
        "technical_questions": prep.technical_questions or [],
        "behavioral_questions": prep.behavioral_questions or [],
    }
    response_text = await chat_with_coach(
        prep_data=prep_data,
        job_title=prep.job_title or "the role",
        company=prep.company or "the company",
        message=body.message,
        history=body.history,
    )
    return {"response": response_text}


@router.post("/{prep_id}/tavus-session")
async def create_tavus_session(
    prep_id: str,
    db: AsyncSession = Depends(get_db),
    owner_id: str = Depends(get_owner_id),
):
    result = await db.execute(select(InterviewPrep).where(InterviewPrep.id == prep_id))
    prep = result.scalar_one_or_none()
    if not prep or (prep.owner_id and prep.owner_id != owner_id):
        raise HTTPException(status_code=404, detail="Interview prep not found")
    return await tavus_service.create_conversation(prep)


@router.get("/tavus-status/{conversation_id}")
async def get_tavus_conversation_status(
    conversation_id: str,
    owner_id: str = Depends(get_owner_id),
):
    return await tavus_service.conversation_status(conversation_id)


class AnamSessionBody(BaseModel):
    """Optional avatar / voice overrides from the picker."""
    avatar_id: str | None = None
    voice_id: str | None = None


@router.post("/{prep_id}/anam-session")
async def create_anam_session(
    prep_id: str,
    body: AnamSessionBody | None = None,
    db: AsyncSession = Depends(get_db),
    owner_id: str = Depends(get_owner_id),
):
    """Mint an Anam session token (frontend opens the WebRTC stream via the SDK)."""
    result = await db.execute(select(InterviewPrep).where(InterviewPrep.id == prep_id))
    prep = result.scalar_one_or_none()
    if not prep or (prep.owner_id and prep.owner_id != owner_id):
        raise HTTPException(status_code=404, detail="Interview prep not found")
    return await anam_service.create_session(
        prep,
        avatar_id=body.avatar_id if body else None,
        voice_id=body.voice_id if body else None,
    )


@router.get("/anam/avatars")
async def list_anam_avatars(owner_id: str = Depends(get_owner_id)):
    """List available Anam avatars (for the picker). 503 if Anam isn't configured."""
    return {"avatars": await anam_service.list_avatars()}


@router.get("/anam/voices")
async def list_anam_voices(owner_id: str = Depends(get_owner_id)):
    """List available Anam voices (for the picker). 503 if Anam isn't configured."""
    return {"voices": await anam_service.list_voices()}
