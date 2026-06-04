"""Pydantic v2 request/response models for the interview module."""

from typing import Optional

from pydantic import BaseModel


class PrepareRequest(BaseModel):
    """Context fed in to generate an interview prep. No `job_id` required."""

    job_title: str
    company: str
    job_description: str = ""
    candidate_summary: Optional[str] = None
    # Optional explicit owner; normally derived from auth. Ignored unless
    # INTERVIEW_AUTH_DISABLED is true.
    owner_id: Optional[str] = None


class PrepResponse(BaseModel):
    id: str
    owner_id: Optional[str] = None
    job_title: Optional[str] = None
    company: Optional[str] = None
    company_research: dict = {}
    technical_questions: list = []
    behavioral_questions: list = []
    situational_questions: list = []
    cultural_questions: list = []
    system_design_questions: list = []
    coding_challenges: list = []
    salary_research: dict = {}
    tips: list = []
    questions_to_ask: list = []
    study_plan: dict = {}
    prep_score: Optional[float] = None
    status: str = "generating"
    created_at: Optional[str] = None

    class Config:
        from_attributes = True


class InterviewChatRequest(BaseModel):
    message: str
    history: list[dict] = []
