"""Self-contained async SQLAlchemy 2.0 setup for the interview module.

The module ships its own engine + session factory + declarative Base so it can
run standalone. To share your host application's database, either:
  (a) set INTERVIEW_DATABASE_URL to the same connection string, or
  (b) replace `Base`/`AsyncSessionLocal` here with imports from your app.
"""

from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from .config import settings


class Base(DeclarativeBase):
    """Declarative base for the module's models (just `InterviewPrep`)."""


engine = create_async_engine(settings.INTERVIEW_DATABASE_URL, future=True)

AsyncSessionLocal = async_sessionmaker(
    engine, class_=AsyncSession, expire_on_commit=False
)


async def get_db():
    """FastAPI dependency — yields an async session."""
    async with AsyncSessionLocal() as session:
        yield session


async def init_db() -> None:
    """Create the `interview_preps` table if it does not exist.

    Call once on startup if you are NOT managing the schema with Alembic.
    With Alembic, point your migration env at `Base.metadata` instead.
    """
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
