"""Voice Interview WebSocket — Deepgram STT + Cartesia TTS + OpenAI LLM.

Ported from the source system. Changes for the standalone module:
  • Auth via the pluggable `authenticate_ws_token` (first WS frame = token).
  • LLM via the OpenAI adapter in `.llm`.
  • Reads job context (title/company/description) directly off the prep row —
    no join to an external `Job` table.

Protocol (text JSON unless noted):
  Browser → Backend
    [1] Raw auth token string         (auth — validated by authenticate_ws_token)
    [2] {"type":"start","audio_mime_type":"audio/webm;codecs=opus"}
    [3] <binary>                      (mic audio chunks while listening)
    [4] {"type":"stop"}               (end interview early)

  Backend → Browser
    {"type":"authenticated"}
    {"type":"ready", "total_questions":N, "duration":600, "job_title":"...", "company":"..."}
    {"type":"interviewer_message", "text":"...", "phase":"intro"}
    {"type":"question", "text":"...", "number":N, "total":M, "category":"...", ...}
    {"type":"listening", "timeout":25}
    {"type":"transcript", "text":"...", "is_final":false}   (live subtitles)
    {"type":"transcript", "text":"...", "is_final":true}    (answer captured)
    {"type":"evaluating", "question_number":N}
    <binary>                          (Cartesia TTS audio chunks — MP3)
    {"type":"server_audio_done"}      (all audio bytes sent, browser should play)
    {"type":"feedback", "text":"...", "score":N, "question_number":N}
    {"type":"timeout", "question_number":N, "message":"..."}
    {"type":"generating_report", "message":"..."}
    {"type":"interview_complete", "report":{...}}
    {"type":"error", "message":"..."}
"""

import asyncio
import json
import time
import urllib.parse

import httpx
import websockets

from fastapi import WebSocket, WebSocketDisconnect
from sqlalchemy import select

from .auth import authenticate_ws_token
from .llm import get_llm
from .config import settings
from .database import AsyncSessionLocal
from .models import InterviewPrep
from .log import get_logger

logger = get_logger()


class _EarlyStop(Exception):
    """Raised when the client sends {"type":"stop"} to end the interview early."""
    pass


# ── Constants ───────────────────────────────────────────────────────────────────

INTERVIEW_DURATION = 600    # 10 minutes total session
ANSWER_TIMEOUT     = 30     # seconds the candidate has to answer each question
MAX_QUESTIONS      = 12

CARTESIA_URL         = "https://api.cartesia.ai/tts/bytes"
CARTESIA_API_VERSION = "2024-06-10"

DEEPGRAM_WS_BASE = "wss://api.deepgram.com/v1/listen"

# Mapping from browser MediaRecorder mimeType → Deepgram encoding param
_MIME_TO_ENCODING: dict[str, str] = {
    "audio/webm":              "webm-opus",
    "audio/webm;codecs=opus":  "webm-opus",
    "audio/webm;codecs=pcm":   "linear16",
    "audio/ogg":               "ogg-opus",
    "audio/ogg;codecs=opus":   "ogg-opus",
}

# ── Voice command detection ──────────────────────────────────────────────────────
# Phrases that map to known commands. Checked against lowercase transcript.

_CMD_REPEAT  = ["repeat", "say that again", "say again", "once more",
                "can you repeat", "repeat that", "repeat the question",
                "please repeat", "could you repeat"]
_CMD_CLARIFY = ["clarify", "explain that", "explain the question", "what do you mean",
                "i don't understand", "i dont understand", "could you explain",
                "not sure what", "elaborate", "what does that mean",
                "more detail", "what exactly", "please clarify"]
_CMD_SKIP    = ["skip", "next question", "move on", "pass", "skip this",
                "i'll pass", "i will pass", "let's move", "move to next"]


def _detect_command(text: str) -> str | None:
    """Return 'repeat', 'clarify', 'skip', or None."""
    t = text.lower().strip()
    for phrase in _CMD_REPEAT:
        if phrase in t:
            return "repeat"
    for phrase in _CMD_SKIP:
        if phrase in t:
            return "skip"
    # Only flag clarify on short replies to avoid false-positives inside real answers
    if len(t) <= 80:
        for phrase in _CMD_CLARIFY:
            if phrase in t:
                return "clarify"
    return None


# ── Helpers ──────────────────────────────────────────────────────────────────────

def _extract_json(raw: str) -> dict:
    """Parse JSON from LLM text, handling markdown fences + truncation."""
    text = raw.strip()
    if "```" in text:
        for part in text.split("```"):
            candidate = part.lstrip("json").lstrip("JSON").strip()
            if candidate.startswith("{"):
                text = candidate
                break
    brace = text.find("{")
    if brace > 0:
        text = text[brace:]
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    for end in range(len(text), max(0, len(text) - 2000), -50):
        chunk = text[:end].rstrip().rstrip(",")
        for suffix in ["}", "}}", "}}}"]:
            try:
                return json.loads(chunk + suffix)
            except json.JSONDecodeError:
                continue
    return {}


def _extract_json_array(raw: str) -> list:
    """Parse JSON array from LLM text, handling markdown fences."""
    text = raw.strip()
    if "```" in text:
        for part in text.split("```"):
            candidate = part.lstrip("json").lstrip("JSON").strip()
            if candidate.startswith("["):
                text = candidate
                break
    bracket = text.find("[")
    if bracket >= 0:
        text = text[bracket:]
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    return []


def _build_questions(prep: InterviewPrep) -> list[dict]:
    """Extract a balanced set of questions from the prep record."""
    questions = []
    for q in (prep.technical_questions or [])[:3]:
        questions.append({
            "category": "Technical",
            "question": q.get("question", ""),
            "expected": q.get("answer", ""),
            "difficulty": q.get("difficulty", "medium"),
            "hint": f"Topic: {q.get('topic', '')}",
        })
    for q in (prep.behavioral_questions or [])[:3]:
        questions.append({
            "category": "Behavioral",
            "question": q.get("question", ""),
            "expected": q.get("answer", ""),
            "difficulty": "medium",
            "hint": "Use the STAR framework (Situation, Task, Action, Result)",
        })
    for q in (prep.situational_questions or [])[:2]:
        questions.append({
            "category": "Situational",
            "question": q.get("question", ""),
            "expected": q.get("answer", ""),
            "difficulty": "medium",
            "hint": q.get("key_principle", ""),
        })
    for q in (prep.cultural_questions or [])[:2]:
        questions.append({
            "category": "Cultural Fit",
            "question": q.get("question", ""),
            "expected": q.get("what_they_want", q.get("sample_answer", "")),
            "difficulty": "easy",
            "hint": "",
        })
    for q in (prep.system_design_questions or [])[:1]:
        questions.append({
            "category": "System Design",
            "question": q.get("question", ""),
            "expected": q.get("approach", q.get("answer", "")),
            "difficulty": "hard",
            "hint": "Walk through your approach step by step",
        })
    return questions[:MAX_QUESTIONS]


async def _generate_dynamic_questions(
    llm, job_title: str, company: str, existing_topics: list[str],
    description: str = "",
) -> list[dict]:
    """Generate 3 JD-specific questions unique to this interview session."""
    avoid_hint = ""
    if existing_topics:
        topics_str = ", ".join(t for t in existing_topics if t)[:200]
        if topics_str:
            avoid_hint = f"\nDo NOT repeat these already-covered topics: {topics_str}"

    desc_hint = ""
    if description:
        desc_hint = f"\nJOB DESCRIPTION (make all questions specific to this):\n{description[:700]}"

    prompt = f"""Generate 3 fresh, role-specific interview questions for a {job_title} at {company}.{desc_hint}{avoid_hint}

Requirements:
- Question 1: A UNIQUE technical/skills deep-dive derived from the JD (not generic — reference actual tools, responsibilities, or requirements from the JD above)
- Question 2: A behavioral question referencing realistic scenarios for this specific role at {company}
- Question 3: A situational "what would you do if..." directly tied to challenges described in the JD

Return ONLY a valid JSON array (no markdown, no explanation):
[
  {{"category": "Technical", "question": "...", "expected": "...", "difficulty": "hard", "hint": "Think about..."}},
  {{"category": "Behavioral", "question": "...", "expected": "...", "difficulty": "medium", "hint": "Use STAR framework"}},
  {{"category": "Situational", "question": "...", "expected": "...", "difficulty": "medium", "hint": "Consider the impact..."}}
]"""
    try:
        resp = await asyncio.wait_for(llm.ainvoke(prompt), timeout=12)
        content = resp.content if hasattr(resp, "content") else str(resp)
        items = _extract_json_array(content)
        return [
            q for q in items
            if isinstance(q, dict) and q.get("question") and q.get("category")
        ][:3]
    except Exception as e:
        logger.warning("dynamic_questions_failed", error=str(e))
        return []


def _merge_questions(base: list[dict], dynamic: list[dict]) -> list[dict]:
    """Interleave dynamic questions into base set, deduplicating by question text."""
    if not dynamic:
        return base
    seen = {q["question"].lower()[:60] for q in base}
    fresh = [q for q in dynamic if q.get("question", "").lower()[:60] not in seen]
    if not fresh:
        return base
    result = list(base)
    insert_positions = [2, 5]
    for idx, pos in enumerate(insert_positions):
        if idx < len(fresh):
            result.insert(min(pos + idx, len(result)), fresh[idx])
    return result[:MAX_QUESTIONS]


async def _evaluate_answer(llm, question: dict, answer: str,
                           job_title: str, company: str) -> dict:
    """Score a single answer via LLM (≤15s timeout)."""
    prompt = f"""You are an expert interview evaluator for {job_title} at {company}.

QUESTION ({question['category']}): {question['question']}
IDEAL ANSWER DIRECTION: {question.get('expected', 'N/A')[:600]}
CANDIDATE SAID: {answer}

Return ONLY valid JSON:
{{
  "score": <1-10 integer>,
  "feedback": "<1 sentence constructive feedback>",
  "strengths": "<brief strength if any>",
  "improvement": "<one specific tip>"
}}"""
    try:
        resp = await asyncio.wait_for(llm.ainvoke(prompt), timeout=15)
        content = resp.content if hasattr(resp, "content") else str(resp)
        return _extract_json(content) or {"score": 5, "feedback": "Noted."}
    except Exception as e:
        logger.error("voice_eval_error", error=str(e))
        return {"score": 5, "feedback": "Answer recorded.", "strengths": "", "improvement": ""}


async def _generate_report(llm, results: list[dict],
                           job_title: str, company: str) -> dict:
    """Final interview report with hire probability."""
    scores = [r["score"] for r in results if r.get("score")]
    avg = sum(scores) / len(scores) if scores else 0
    timed_out = sum(1 for r in results if r.get("timed_out"))
    answered = len(results) - timed_out

    summary_lines = "\n".join(
        f"Q{i+1} ({r['category']}): {r.get('score', 0)}/10 — "
        f"{'TIMED OUT' if r.get('timed_out') else r.get('feedback', '')}"
        for i, r in enumerate(results)
    )

    prompt = f"""You are a senior interview coach. Based on this mock interview for {job_title} at {company}:

{summary_lines}

Avg Score: {avg:.1f}/10 | Answered: {answered}/{len(results)} | Timed Out: {timed_out}

Return ONLY valid JSON:
{{
  "overall_score": <1-100>,
  "hire_probability": "<e.g. 72%>",
  "verdict": "<Strong Hire | Hire | Lean Hire | Lean No Hire | No Hire>",
  "summary": "<2-3 sentence assessment>",
  "top_strengths": ["<1>", "<2>"],
  "areas_to_improve": ["<1>", "<2>"],
  "next_steps": "<1-2 sentence advice>"
}}"""
    try:
        resp = await asyncio.wait_for(llm.ainvoke(prompt), timeout=20)
        content = resp.content if hasattr(resp, "content") else str(resp)
        report = _extract_json(content)
    except Exception as e:
        logger.error("voice_report_error", error=str(e))
        report = {}

    report.setdefault("overall_score", int(avg * 10))
    report.setdefault("hire_probability", f"{int(avg * 10)}%")
    report.setdefault("verdict", "Assessment Unavailable")
    report.setdefault("summary", "Interview completed.")
    report["average_score"]       = round(avg, 1)
    report["questions_answered"]  = answered
    report["questions_total"]     = len(results)
    report["questions_timed_out"] = timed_out
    report["per_question"]        = results
    return report


# ── Voice service helpers ────────────────────────────────────────────────────────

async def _speak_cartesia(ws: WebSocket, text: str, client: httpx.AsyncClient) -> None:
    """Stream TTS audio from Cartesia to the browser as binary MP3 frames.

    Uses the provided session-level httpx.AsyncClient (reuses TCP connection).
    Falls back silently (sends server_audio_done immediately) on any error.
    """
    if not settings.CARTESIA_API_KEY:
        await ws.send_json({"type": "server_audio_done"})
        await _wait_for(ws, "tts_done", timeout=5)
        return

    speak_text = text[:600] if len(text) > 600 else text

    try:
        async with client.stream(
            "POST",
            CARTESIA_URL,
            headers={
                "X-API-Key":          settings.CARTESIA_API_KEY,
                "Cartesia-Version":   CARTESIA_API_VERSION,
                "Content-Type":       "application/json",
            },
            json={
                "model_id":      "sonic-2",
                "transcript":    speak_text,
                "voice": {
                    "mode": "id",
                    "id":   settings.CARTESIA_VOICE_ID,
                },
                "output_format": {
                    "container":   "mp3",
                    "encoding":    "mp3",
                    "sample_rate": 22050,   # lower rate = faster generation + smaller payload
                },
                "language": "en",
            },
        ) as response:
            if response.status_code != 200:
                err = await response.aread()
                logger.error("cartesia_tts_error",
                             status=response.status_code,
                             body=err[:200].decode("utf-8", errors="replace"))
                await ws.send_json({"type": "server_audio_done"})
                await _wait_for(ws, "tts_done", timeout=5)
                return

            async for chunk in response.aiter_bytes(chunk_size=4096):
                await ws.send_bytes(chunk)

    except Exception as e:
        logger.error("cartesia_stream_error", error=str(e))
        await ws.send_json({"type": "server_audio_done"})
        await _wait_for(ws, "tts_done", timeout=5)
        return

    # All audio sent — signal browser to play
    await ws.send_json({"type": "server_audio_done"})
    try:
        await _wait_for(ws, "tts_done", timeout=60)
    except asyncio.TimeoutError:
        pass


def _build_deepgram_url() -> str:
    """Build Deepgram streaming WebSocket URL.

    DO NOT include 'encoding' — for container formats (WebM, OGG) Deepgram
    auto-detects the codec from the stream headers.  Explicitly setting
    encoding= causes HTTP 400 when the value doesn't match the exact MediaRecorder
    output variant, which differs across browser versions.

    endpointing=4000 → 4 s of silence before the turn ends.
    """
    params = urllib.parse.urlencode({
        "model":           "nova-2",
        "language":        "en-US",
        "smart_format":    "true",
        "endpointing":     "4000",
        "interim_results": "true",
    })
    return f"{DEEPGRAM_WS_BASE}?{params}"


async def _collect_answer_deepgram(
    ws: WebSocket,
    timeout: float,
    audio_encoding: str = "webm-opus",
    preconnected_dg_ws=None,   # ignored — kept only for call-site compatibility
) -> str:
    """Proxy browser mic audio → Deepgram streaming STT → return final transcript.

    Always opens a fresh Deepgram connection right here (pre-warming was removed
    because Deepgram closes idle connections during TTS playback, causing the very
    'times up before speaking' bug the pre-warm was meant to avoid).

    Deadline extension: whenever Deepgram returns an interim result (the user is
    actively speaking), the answer deadline is pushed forward so the user is never
    cut off mid-sentence.

    Falls back to {"type":"answer"} text protocol if DEEPGRAM_API_KEY is not set.
    """
    if not settings.DEEPGRAM_API_KEY:
        # Dev fallback: old text protocol
        deadline = time.time() + timeout
        while True:
            remaining = max(0.5, deadline - time.time())
            try:
                raw = await asyncio.wait_for(ws.receive(), timeout=remaining)
            except asyncio.TimeoutError:
                return ""
            if raw.get("type") == "websocket.disconnect":
                raise WebSocketDisconnect()
            if raw.get("bytes"):
                continue
            try:
                data = json.loads(raw.get("text") or "")
                if data.get("type") == "answer":
                    return data.get("text", "").strip()
                if data.get("type") == "stop":
                    raise _EarlyStop()
            except json.JSONDecodeError:
                pass
        return ""

    final_parts: list[str]       = []
    speech_final_event            = asyncio.Event()
    early_stop_flag: list[bool]  = [False]
    # Shared mutable: updated by _recv_deepgram, read by forward loop.
    last_speech_at: list[float]  = [0.0]   # epoch time of last interim transcript

    dg_url = _build_deepgram_url()

    try:
        async with websockets.connect(
            dg_url,
            additional_headers={"Authorization": f"Token {settings.DEEPGRAM_API_KEY}"},
            ping_interval=20,
            ping_timeout=10,
        ) as dg_ws:

            # ── Task A: receive Deepgram transcript events ─────────────────
            async def _recv_deepgram() -> None:
                async for raw_msg in dg_ws:
                    try:
                        evt = json.loads(raw_msg)
                    except json.JSONDecodeError:
                        continue

                    if evt.get("type") != "Results":
                        continue

                    alt          = (evt.get("channel") or {}).get("alternatives", [{}])[0]
                    text         = (alt.get("transcript") or "").strip()
                    is_final     = evt.get("is_final", False)
                    speech_final = evt.get("speech_final", False)

                    if text:
                        # Mark that the user is actively speaking → forward loop
                        # will extend the deadline so we never cut them off.
                        last_speech_at[0] = time.time()

                        if is_final:
                            final_parts.append(text)
                        combined = " ".join(
                            final_parts + ([text] if not is_final else [])
                        )
                        try:
                            await ws.send_json({
                                "type":     "transcript",
                                "text":     combined,
                                "is_final": False,
                            })
                        except Exception:
                            pass

                    # Only end the turn when speech_final fires WITH actual content.
                    # If speech_final fires with empty text (background noise),
                    # keep listening — don't cut the user off.
                    if speech_final and (final_parts or text):
                        speech_final_event.set()
                        return

            recv_task = asyncio.create_task(_recv_deepgram())

            # ── Task B: forward browser audio → Deepgram, watch for stop ──
            # deadline: absolute time after which we give up waiting for speech.
            # It is extended whenever the user is actively speaking so they are
            # never cut off mid-sentence regardless of how long they speak.
            deadline = time.time() + timeout
            try:
                while not speech_final_event.is_set():
                    remaining = deadline - time.time()

                    if remaining <= 0:
                        # Extend deadline if the user was speaking in the last 6 s
                        if time.time() - last_speech_at[0] < 6.0:
                            deadline = time.time() + 8.0   # give 8 more seconds
                            continue
                        break  # true silence timeout

                    # ── Local endpointing fallback ────────────────────────────
                    # If we have transcribed content AND the user has been silent
                    # for 5.5 s, don't wait for Deepgram speech_final — return
                    # what we have.  Deepgram's endpointing fires at 4 s so the
                    # normal path exits first; this is a safety net for the case
                    # where background noise prevents clean silence detection and
                    # speech_final never arrives, causing the full 30 s wait.
                    if (final_parts
                            and last_speech_at[0] > 0
                            and time.time() - last_speech_at[0] > 5.5):
                        break

                    try:
                        raw = await asyncio.wait_for(
                            ws.receive(), timeout=min(remaining, 0.5)
                        )
                    except asyncio.TimeoutError:
                        continue

                    if raw.get("type") == "websocket.disconnect":
                        raise WebSocketDisconnect()

                    if raw.get("bytes"):
                        try:
                            await dg_ws.send(raw["bytes"])
                        except Exception:
                            break  # Deepgram WS closed — exit cleanly
                    elif raw.get("text"):
                        try:
                            data = json.loads(raw["text"])
                            if data.get("type") == "stop":
                                early_stop_flag[0] = True
                                break
                        except json.JSONDecodeError:
                            pass

            finally:
                recv_task.cancel()
                try:
                    await asyncio.wait_for(recv_task, timeout=1.0)
                except (asyncio.CancelledError, asyncio.TimeoutError):
                    pass
                try:
                    await dg_ws.send(json.dumps({"type": "CloseStream"}))
                except Exception:
                    pass

    except websockets.exceptions.WebSocketException as e:
        logger.warning("deepgram_ws_error", error=str(e))
    except Exception as e:
        logger.error("deepgram_error", error=str(e))

    if early_stop_flag[0]:
        raise _EarlyStop()

    answer = " ".join(final_parts).strip()
    if answer:
        try:
            await ws.send_json({"type": "transcript", "text": answer, "is_final": True})
        except Exception:
            pass

    return answer


# ── _wait_for — handles binary frames ─────────────────────────────────────────────

async def _wait_for(ws: WebSocket, msg_type: str, timeout: float = 30):
    """Block until a specific JSON message type arrives.

    Binary frames (audio chunks) that arrive while waiting are silently discarded.
    A {"type":"stop"} message raises _EarlyStop.
    """
    while True:
        raw = await asyncio.wait_for(ws.receive(), timeout=timeout)
        if raw.get("type") == "websocket.disconnect":
            raise WebSocketDisconnect()
        if raw.get("bytes"):
            continue  # discard stray audio frames
        text = raw.get("text") or ""
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            continue
        if data.get("type") == msg_type:
            return data
        if data.get("type") == "stop":
            raise _EarlyStop()


# ── WebSocket endpoint ──────────────────────────────────────────────────────────

async def voice_interview_endpoint(websocket: WebSocket, prep_id: str):
    """Real-time voice mock interview.

    Uses Deepgram Nova-2 for STT and Cartesia Sonic-2 for TTS.
    LLM: OpenAI (gpt-4o-mini) via the .llm adapter.
    """
    await websocket.accept()
    owner_id: str | None = None

    try:
        # ── Guard: require both voice service keys ───────────────────────────
        if not settings.DEEPGRAM_API_KEY or not settings.CARTESIA_API_KEY:
            await websocket.send_json({
                "type":    "error",
                "message": (
                    "Voice interview requires DEEPGRAM_API_KEY and CARTESIA_API_KEY "
                    "to be configured. Please add them to your environment variables."
                ),
            })
            await websocket.close()
            return

        # ── 1. Authenticate ──────────────────────────────────────────────────
        auth_raw = await asyncio.wait_for(websocket.receive(), timeout=10)
        auth_text = auth_raw.get("text") or ""
        owner_id = authenticate_ws_token(auth_text)
        if not owner_id:
            await websocket.send_json({"type": "error", "message": "Invalid token"})
            await websocket.close()
            return

        await websocket.send_json({"type": "authenticated"})
        logger.info("voice_interview_auth", owner_id=owner_id, prep_id=prep_id)

        # ── 2. Init LLM ──────────────────────────────────────────────────────
        llm = get_llm(task="interview_prep")

        # ── 3. Load prep from DB (context lives on the prep row) ─────────────
        job_title      = "the position"
        company        = "the company"
        job_description = ""
        base_questions: list[dict] = []
        dynamic_task: asyncio.Task | None = None

        async with AsyncSessionLocal() as db:
            row = await db.execute(
                select(InterviewPrep).where(InterviewPrep.id == prep_id)
            )
            prep = row.scalar_one_or_none()
            if not prep:
                await websocket.send_json({
                    "type": "error", "message": "Interview prep not found"
                })
                await websocket.close()
                return

            # Ownership check (skipped when prep has no owner / auth disabled)
            if prep.owner_id and prep.owner_id != owner_id:
                await websocket.send_json({
                    "type": "error", "message": "Interview prep not found"
                })
                await websocket.close()
                return

            job_title       = prep.job_title       or job_title
            company         = prep.company          or company
            job_description = prep.job_description  or ""

            base_questions  = _build_questions(prep)
            existing_topics = [
                q.get("topic", "") for q in (prep.technical_questions or [])[:5]
            ]

        if not base_questions:
            await websocket.send_json({
                "type": "error", "message": "No questions available for this prep"
            })
            await websocket.close()
            return

        # Start dynamic question generation concurrently (pass JD for specificity)
        dynamic_task = asyncio.create_task(
            _generate_dynamic_questions(
                llm, job_title, company, existing_topics, job_description
            )
        )

        # ── 4. Send ready signal ─────────────────────────────────────────────
        await websocket.send_json({
            "type":            "ready",
            "total_questions": len(base_questions),
            "duration":        INTERVIEW_DURATION,
            "job_title":       job_title,
            "company":         company,
        })

        # ── 5. Wait for {"type":"start"} + capture audio encoding ────────────
        audio_encoding = "webm-opus"
        while True:
            raw = await asyncio.wait_for(websocket.receive(), timeout=120)
            if raw.get("type") == "websocket.disconnect":
                raise WebSocketDisconnect()
            if raw.get("bytes"):
                continue
            try:
                data = json.loads(raw.get("text") or "")
            except json.JSONDecodeError:
                continue
            if data.get("type") == "start":
                mime = data.get("audio_mime_type", "audio/webm;codecs=opus")
                audio_encoding = _MIME_TO_ENCODING.get(mime, "webm-opus")
                logger.info("voice_interview_start",
                            owner_id=owner_id, mime=mime, encoding=audio_encoding)
                break

        # Collect dynamic questions — wait up to 2s
        dynamic: list[dict] = []
        if dynamic_task.done():
            try:
                dynamic = dynamic_task.result()
            except Exception:
                dynamic = []
        else:
            try:
                dynamic = await asyncio.wait_for(asyncio.shield(dynamic_task), timeout=2.0)
            except (asyncio.TimeoutError, Exception):
                dynamic_task.cancel()

        questions = _merge_questions(base_questions, dynamic)

        # ── 6. Interview loop ─────────────────────────────────────────────────
        t0      = time.time()
        results: list[dict] = []

        # Single Cartesia client for the whole session — reuses TCP connection
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(30.0, connect=5.0),
            limits=httpx.Limits(max_keepalive_connections=1, keepalive_expiry=60),
        ) as cartesia_client:
            try:
                intro_text = (
                    f"Let's begin! I have {len(questions)} questions for your "
                    f"{job_title} interview at {company}. Take your time and speak clearly."
                )
                await websocket.send_json({
                    "type":  "interviewer_message",
                    "text":  intro_text,
                    "phase": "intro",
                })
                await _speak_cartesia(websocket, intro_text, cartesia_client)

                for i, q in enumerate(questions):
                    elapsed = time.time() - t0
                    if elapsed >= INTERVIEW_DURATION:
                        closing = "We've reached our time limit. Let me compile your results."
                        await websocket.send_json({
                            "type":  "interviewer_message",
                            "text":  closing,
                            "phase": "closing",
                        })
                        await _speak_cartesia(websocket, closing, cartesia_client)
                        break

                    prefix = ""
                    if q["category"] == "Behavioral":
                        prefix = "(Behavioral — use the STAR framework) "
                    elif q["category"] == "System Design":
                        prefix = "(System Design — walk through your approach) "

                    question_text = f"{prefix}{q['question']}"

                    await websocket.send_json({
                        "type":           "question",
                        "text":           question_text,
                        "number":         i + 1,
                        "total":          len(questions),
                        "category":       q["category"],
                        "difficulty":     q.get("difficulty", ""),
                        "hint":           q.get("hint", ""),
                        "time_remaining": max(0, int(INTERVIEW_DURATION - elapsed)),
                    })

                    # Speak the question
                    await _speak_cartesia(websocket, question_text, cartesia_client)

                    # ── Listen + handle voice commands (repeat/clarify/skip) ──
                    answer_text = ""
                    for _attempt in range(3):  # real answer + up to 2 command re-listens
                        await websocket.send_json({
                            "type":    "listening",
                            "timeout": ANSWER_TIMEOUT,
                        })

                        answer_text = await _collect_answer_deepgram(
                            websocket, ANSWER_TIMEOUT, audio_encoding,
                        )

                        if not answer_text:
                            break  # timed out — handled below

                        command = _detect_command(answer_text)
                        if command is None:
                            break  # real answer — proceed to evaluation

                        # ── Voice command detected ────────────────────────────
                        if command == "repeat":
                            reply = f"Of course! Here is the question again: {question_text}"
                            await websocket.send_json({
                                "type": "interviewer_message",
                                "text": reply,
                                "phase": "asking",
                            })
                            await _speak_cartesia(websocket, reply, cartesia_client)

                        elif command == "clarify":
                            hint_part = (
                                f" Here's a hint: {q['hint']}" if q.get("hint") else ""
                            )
                            reply = (
                                f"Sure, let me clarify.{hint_part} "
                                f"I'm asking: {question_text} "
                                f"Take your time and answer when you're ready."
                            )
                            await websocket.send_json({
                                "type": "interviewer_message",
                                "text": reply,
                                "phase": "asking",
                            })
                            await _speak_cartesia(websocket, reply, cartesia_client)

                        elif command == "skip":
                            answer_text = ""
                            break

                    # ── Timeout: no answer received ──────────────────────────
                    if not answer_text:
                        timeout_msg = (
                            "Time's up for this question. Let's move on to the next one."
                        )
                        await websocket.send_json({
                            "type":            "timeout",
                            "question_number": i + 1,
                            "message":         timeout_msg,
                        })
                        results.append({
                            "question":    q["question"],
                            "category":    q["category"],
                            "answer":      "",
                            "timed_out":   True,
                            "score":       0,
                            "feedback":    "No answer provided within the time limit.",
                            "strengths":   "",
                            "improvement": "Practice answering this type of question aloud.",
                        })
                        await _speak_cartesia(websocket, timeout_msg, cartesia_client)
                        continue

                    # ── Evaluate answer ──────────────────────────────────────
                    await websocket.send_json({
                        "type":            "evaluating",
                        "question_number": i + 1,
                    })
                    evaluation = await _evaluate_answer(llm, q, answer_text, job_title, company)

                    feedback_text = evaluation.get("feedback", "Noted.")
                    score         = evaluation.get("score", 5)

                    await websocket.send_json({
                        "type":            "feedback",
                        "text":            feedback_text,
                        "score":           score,
                        "question_number": i + 1,
                    })

                    results.append({
                        "question":  q["question"],
                        "category":  q["category"],
                        "answer":    answer_text,
                        "timed_out": False,
                        **evaluation,
                    })

                    await _speak_cartesia(websocket, feedback_text, cartesia_client)

            except _EarlyStop:
                logger.info("voice_interview_early_stop",
                            owner_id=owner_id, questions_done=len(results))

        # ── 7. Final report ───────────────────────────────────────────────────
        await websocket.send_json({
            "type":    "generating_report",
            "message": "Analyzing your performance…",
        })

        report = await _generate_report(llm, results, job_title, company)

        await websocket.send_json({
            "type":   "interview_complete",
            "report": report,
        })

        logger.info(
            "voice_interview_complete",
            owner_id=owner_id,
            prep_id=prep_id,
            score=report.get("overall_score"),
            questions=len(results),
        )

    except WebSocketDisconnect:
        logger.info("voice_interview_disconnect", owner_id=owner_id, prep_id=prep_id)
    except Exception as e:
        logger.error("voice_interview_error", owner_id=owner_id, error=str(e))
        try:
            await websocket.send_json({"type": "error", "message": str(e)})
            await websocket.close()
        except Exception:
            pass
