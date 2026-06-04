"""Pluggable authentication seam.

╔══════════════════════════════════════════════════════════════════════════╗
║  REPLACE THE TWO FUNCTIONS BELOW WITH YOUR APPLICATION'S AUTH.             ║
║  Both must return a STABLE owner_id string that identifies the user.       ║
╚══════════════════════════════════════════════════════════════════════════╝

  • get_owner_id          → FastAPI dependency used by every REST route.
  • authenticate_ws_token → validates the first WebSocket message (the voice
                            interview sends its token as the first frame).

The default implementation decodes an HS256 JWT and returns its `sub` claim,
which is enough to test the module immediately. Swap it for your session /
Redis / API-key logic — nothing else in the module touches auth.

Set INTERVIEW_AUTH_DISABLED=true to bypass auth entirely (everything resolves
to the "anonymous" owner) while you wire up a frontend.
"""

from typing import Optional

import jwt  # PyJWT
from fastapi import Header, HTTPException, status

from .config import settings

ANONYMOUS_OWNER = "anonymous"


def _decode_jwt(token: str) -> Optional[str]:
    try:
        payload = jwt.decode(
            token,
            settings.INTERVIEW_JWT_SECRET,
            algorithms=[settings.INTERVIEW_JWT_ALGORITHM],
        )
        return payload.get("sub")
    except Exception:
        return None


async def get_owner_id(authorization: Optional[str] = Header(default=None)) -> str:
    """REST dependency → returns the caller's owner_id (or raises 401)."""
    if settings.INTERVIEW_AUTH_DISABLED:
        return ANONYMOUS_OWNER

    if not authorization:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")

    token = authorization.removeprefix("Bearer ").removeprefix("bearer ").strip()
    owner_id = _decode_jwt(token)
    if not owner_id:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token")
    return owner_id


def authenticate_ws_token(token: str) -> Optional[str]:
    """WebSocket auth → returns owner_id, or None to reject the connection."""
    if settings.INTERVIEW_AUTH_DISABLED:
        return ANONYMOUS_OWNER
    return _decode_jwt((token or "").strip())
