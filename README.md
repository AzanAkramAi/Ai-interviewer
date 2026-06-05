# AI Interview Module (self-contained)

A drop-in **AI interview** feature extracted to run inside *any* FastAPI app,
with **no coupling** to the original system's job/user tables, LangChain stack,
or auth. You feed it context (role, company, job description, optional candidate
summary); it does the rest.

## Three capabilities

| Mode | What it does | External services |
|------|--------------|-------------------|
| **Prep** | Generates a Q&A bank (technical, behavioral, situational, cultural, system-design, coding), salary/company research, a 7-day study plan, and an AI coach chat. | OpenAI |
| **Voice** | Real-time spoken mock interview over WebSocket: speaks questions, transcribes answers, scores each, produces a hire-probability report. | OpenAI + **Deepgram** (STT) + **Cartesia** (TTS) |
| **Video** | A photorealistic avatar ("Olivia") conducts the interview, seeded with the same questions. Choose a provider: **Tavus** (hosted iframe) or **Anam** (WebRTC SDK — cheaper per minute, with an in-UI avatar/voice picker). | **Tavus** *or* **Anam** |

Prep works with only an OpenAI key. Voice and Video are optional and degrade
gracefully if their keys are missing.

---

## What's inside (`backend/`)

```
__init__.py     register(app) + init_db()  ← integration entry point
config.py       env-driven settings (pydantic-settings)
database.py     self-contained async SQLAlchemy 2.0 engine + Base
models.py       ONE table: interview_preps (no external FKs)
schemas.py      Pydantic request/response models
llm.py          OpenAI SDK adapter (mimics the old .ainvoke interface)
agent.py        prep generation (4 parallel LLM calls) + coach chat
voice.py        voice interview WebSocket endpoint
tavus.py        Tavus video session helpers
anam.py         Anam video session token + avatar/voice catalogue proxy
routes.py       REST router (/interview/*)
auth.py         ← PLUGGABLE AUTH: replace 2 functions with your own
log.py          stdlib logging shim (structlog-compatible)
requirements.txt
.env.example
```

---

## Install

```bash
pip install -r backend/requirements.txt
```

Put `backend/` somewhere importable in your project, e.g. `app/interview_module/`.
Adjust the import path in the snippets below to match where you place it.

## Integrate (3 lines)

```python
from fastapi import FastAPI
from interview_module.backend import register, init_db

app = FastAPI()
register(app)                      # mounts REST routes + the voice WS route
# register(app, prefix="/api")     # optional: /api/interview/... etc.

# If you do NOT manage the schema with Alembic, create the table on startup:
@app.on_event("startup")
async def _startup():
    await init_db()
```

`register()` adds:
- the REST router under `/interview` (or `{prefix}/interview`)
- the WebSocket route `/ws/voice-interview/{prep_id}`

### Using Alembic instead of `init_db()`

The module ships its own `Base`. Point your Alembic `target_metadata` at it (or
add a migration that creates the `interview_preps` table). To share your app's
own `Base`/engine instead, replace the two objects in `database.py` with imports
from your app — nothing else changes.

---

## Auth — the only thing you must wire up

Open `backend/auth.py` and replace **two functions** with your app's auth. Both
must return a stable `owner_id` string identifying the user:

- `get_owner_id(...)` — FastAPI dependency used by every REST route.
- `authenticate_ws_token(token)` — validates the voice WebSocket's first frame.

The default implementation decodes an **HS256 JWT** and returns its `sub` claim,
so the module runs immediately for testing. While building a frontend you can
set `INTERVIEW_AUTH_DISABLED=true` to bypass auth entirely (everything resolves
to the `anonymous` owner).

---

## Environment variables

| Var | Required | Default | Notes |
|-----|----------|---------|-------|
| `OPENAI_API_KEY` | ✅ | – | Prep + voice scoring + coach |
| `INTERVIEW_LLM_MODEL` | – | `gpt-4o-mini` | Any OpenAI chat model |
| `INTERVIEW_DATABASE_URL` | – | local SQLite | Set to `postgresql+asyncpg://…` to share your DB |
| `DEEPGRAM_API_KEY` | voice | – | STT |
| `CARTESIA_API_KEY` | voice | – | TTS |
| `CARTESIA_VOICE_ID` | – | (a default voice) | Cartesia voice id |
| `TAVUS_API_KEY` | video (Tavus) | – | Tavus avatar |
| `TAVUS_REPLICA_ID` | – | (Olivia stock) | Tavus replica |
| `TAVUS_PERSONA_ID` | – | (interviewer) | Tavus persona |
| `ANAM_API_KEY` | video (Anam) | – | Anam real-time avatar (separate subscription from Tavus) |
| `ANAM_AVATAR_ID` / `ANAM_VOICE_ID` | – | stock "Cara" | Default avatar/voice (or pick in the UI) |
| `ANAM_LLM_ID` | – | GPT-4.1-mini | Anam built-in LLM that drives the interview (Option A) |
| `ANAM_AVATAR_MODEL` / `ANAM_NAME` | – | `cara-3` / `Olivia` | Avatar model + interviewer name |
| `INTERVIEW_AUTH_DISABLED` | – | `false` | Bypass auth (dev only) |
| `INTERVIEW_JWT_SECRET` / `INTERVIEW_JWT_ALGORITHM` | – | – | Only for the default JWT shim |

Redis and blob storage are **not** required — the module is stateless apart from
its one table.

---

## REST API contract

All routes are under `/interview` (auth header required unless disabled).

### `POST /interview/prepare` → `201`
Create a prep and generate it in the background. **This is where context is fed in.**
```jsonc
// request
{
  "job_title": "Senior Backend Engineer",
  "company": "Acme",
  "job_description": "We need...",      // optional but recommended
  "candidate_summary": "8y Python..."   // optional; personalises answers
}
// response (status begins as "generating")
{ "id": "uuid", "status": "generating", "job_title": "...", ... }
```
Generation takes ~10–60s. **Poll `GET /interview/{id}`** until `status` is
`completed` (or `failed`).

### `GET /interview/{prep_id}` → `200`
Returns the full prep object once ready:
```jsonc
{
  "id": "uuid", "status": "completed",
  "company_research": {...}, "salary_research": {...}, "study_plan": {...},
  "technical_questions": [...], "behavioral_questions": [...],
  "situational_questions": [...], "cultural_questions": [...],
  "system_design_questions": [...], "coding_challenges": [...],
  "tips": [...], "questions_to_ask": [...]
}
```

### `GET /interview/list` → `200`
`{ "preps": [ {prep}, ... ], "total": N }` for the current owner.

### `POST /interview/{prep_id}/chat` → `200`
```jsonc
// request
{ "message": "Practice my answer: ...", "history": [{"role":"user","content":"..."}] }
// response
{ "response": "coach reply text" }
```

### `POST /interview/{prep_id}/tavus-session` → `200`
Starts a Tavus video conversation seeded with this prep's questions:
```jsonc
{ "conversation_url": "https://...", "conversation_id": "...",
  "job_title": "...", "company": "...", "total_questions": 8 }
```
Embed `conversation_url` in an iframe. `503` if Tavus isn't configured.

### `GET /interview/tavus-status/{conversation_id}` → `200`
`{ "ended": true|false, "status": "active|ended|..." }` — poll to detect end.

### `POST /interview/{prep_id}/anam-session` → `200`
Mints a short-lived **Anam** session token seeded with this prep's questions.
Optional body `{ "avatar_id": "...", "voice_id": "..." }` overrides the defaults
(used by the picker).
```jsonc
{ "session_token": "ey…", "expires_in": 3600,
  "job_title": "...", "company": "...", "total_questions": 8 }
```
The frontend hands `session_token` to `@anam-ai/js-sdk` (`createClient` →
`streamToVideoElement`). Anam's built-in LLM runs the conversation; detect the
end via the `INTERVIEW_COMPLETE` transcript marker or the SDK's
`CONNECTION_CLOSED` event. `503` if Anam isn't configured.

### `GET /interview/anam/avatars` · `GET /interview/anam/voices` → `200`
Proxy Anam's catalogue for the picker (keeps the API key server-side):
- avatars → `{ "avatars": [{ "id", "displayName", "imageUrl" }] }`
- voices  → `{ "voices": [{ "id", "displayName", "gender", "country" }] }`

`503` if Anam isn't configured.

---

## WebSocket contract — voice interview

Connect to `ws[s]://<host>/ws/voice-interview/{prep_id}` with
`binaryType = "arraybuffer"`. The `prep_id` must reference a `completed` prep.

**Handshake & loop**

1. On open, send the **auth token as the first text frame** (raw string).
   → server replies `{"type":"authenticated"}` then
   `{"type":"ready","total_questions":N,"duration":600,"job_title":...,"company":...}`
2. Send `{"type":"start","audio_mime_type":"audio/webm;codecs=opus"}`.
3. Server speaks (binary MP3 frames) then `{"type":"server_audio_done"}`.
   After playback, reply `{"type":"tts_done"}`.
4. On `{"type":"listening","timeout":30}`, stream mic audio as **binary frames**
   (e.g. `MediaRecorder` chunks). Server sends live `{"type":"transcript",...}`.
5. Server sends `{"type":"evaluating"}` → `{"type":"feedback","text":...,"score":N}`.
6. Repeat per question, then `{"type":"generating_report"}` →
   `{"type":"interview_complete","report":{...}}`.

| Client → Server | Server → Client |
|-----------------|-----------------|
| `<token>` (first frame) | `authenticated`, `ready` |
| `{"type":"start","audio_mime_type":...}` | `interviewer_message`, `question` |
| `<binary mic audio>` | `transcript` (is_final false→true) |
| `{"type":"tts_done"}` | `<binary MP3>`, `server_audio_done` |
| `{"type":"stop"}` (end early) | `evaluating`, `feedback`, `timeout` |
| | `generating_report`, `interview_complete`, `error` |

The candidate can also **speak commands**: "repeat", "clarify", "skip".

> **Cookie/session auth note:** browsers can't attach httpOnly cookies to a
> WebSocket. If your app uses session cookies, expose a tiny endpoint that mints
> a short-lived token, and send *that* as the first WS frame (have
> `authenticate_ws_token` validate it). With bearer-JWT auth, send the JWT directly.

---

## Database

One table, `interview_preps`, with the job context denormalized onto the row
(`job_title`, `company`, `job_description`, `candidate_summary`) plus JSON columns
for each generated section, an opaque nullable `owner_id`, `status`, and
`created_at`. No foreign keys to anything in your app.

---

## Frontend

The React UI (prep dashboard, voice overlay, Tavus + Anam video overlays, and
the Anam avatar/voice picker) lives in `frontend/` — see `frontend/README.md`.
Because the API + WebSocket contracts above are fully documented, you can also
build your own UI in any framework — the backend is framework-agnostic.

> **Video provider choice:** Tavus needs only a backend key (the frontend just
> embeds an iframe URL). Anam additionally needs the `@anam-ai/js-sdk` peer
> dependency on the frontend (it streams over WebRTC into a `<video>` you own).
