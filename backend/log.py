"""Tiny structlog-compatible logging shim.

The ported code calls `logger.info("event_name", key=value, ...)`. This shim
maps that onto the stdlib logging module so the module has no hard dependency
on structlog. Swap `get_logger` for `structlog.get_logger` if you prefer.
"""

import logging

logging.basicConfig(level=logging.INFO)


class _Logger:
    def __init__(self, name: str):
        self._l = logging.getLogger(name)

    @staticmethod
    def _fmt(event: str, **kw) -> str:
        if not kw:
            return event
        extra = " ".join(f"{k}={v}" for k, v in kw.items())
        return f"{event} {extra}"

    def debug(self, event: str, **kw):
        self._l.debug(self._fmt(event, **kw))

    def info(self, event: str, **kw):
        self._l.info(self._fmt(event, **kw))

    def warning(self, event: str, **kw):
        self._l.warning(self._fmt(event, **kw))

    def error(self, event: str, **kw):
        self._l.error(self._fmt(event, **kw))


def get_logger(name: str = "interview_module") -> _Logger:
    return _Logger(name)
