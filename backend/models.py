"""Self-contained ORM model for the interview module.

Unlike the source system, this table has NO foreign keys to external `Job` or
`User` tables. The job context (title / company / description) is denormalized
onto the row, and ownership is a plain nullable `owner_id` string that you map
to whatever identifies a user in your system.
"""

import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import JSON, DateTime, Float, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .database import Base


def _uuid() -> str:
    return str(uuid.uuid4())


class InterviewPrep(Base):
    __tablename__ = "interview_preps"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)

    # Opaque owner reference (your user id / tenant id). No FK on purpose.
    owner_id: Mapped[Optional[str]] = mapped_column(String(128), index=True, nullable=True)

    # ── Context (fed in at creation — no external joins needed) ──────────────
    job_title: Mapped[str] = mapped_column(String(255), default="")
    company: Mapped[str] = mapped_column(String(255), default="")
    job_description: Mapped[str] = mapped_column(Text, default="")
    candidate_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    # ── Generated content ────────────────────────────────────────────────────
    company_research: Mapped[dict] = mapped_column(JSON, default=dict)
    salary_research: Mapped[dict] = mapped_column(JSON, default=dict)
    study_plan: Mapped[dict] = mapped_column(JSON, default=dict)
    technical_questions: Mapped[list] = mapped_column(JSON, default=list)
    behavioral_questions: Mapped[list] = mapped_column(JSON, default=list)
    situational_questions: Mapped[list] = mapped_column(JSON, default=list)
    cultural_questions: Mapped[list] = mapped_column(JSON, default=list)
    system_design_questions: Mapped[list] = mapped_column(JSON, default=list)
    coding_challenges: Mapped[list] = mapped_column(JSON, default=list)
    tips: Mapped[list] = mapped_column(JSON, default=list)
    questions_to_ask: Mapped[list] = mapped_column(JSON, default=list)

    prep_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    status: Mapped[str] = mapped_column(String(50), default="generating")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
