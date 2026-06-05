# Interview Module — Frontend

A **runnable React + Vite + TypeScript demo** of the interview module *and* the
reusable component library it wraps. Hand this whole folder to the other
developer: they can run it as-is to see the feature working, then copy
`src/interview/` into their real app.

## Quick start

Two terminals.

**1) Backend (standalone runner)** — from the repo root, with deps installed
(`pip install -r interview_module/backend/requirements.txt`) and at least
`OPENAI_API_KEY` set (see `interview_module/backend/.env.example`):

```bash
uvicorn interview_module.backend.main:app --reload --port 8090
```

**2) Frontend:**

```bash
cd interview_module/frontend
npm install
npm run dev          # → http://localhost:5174
```

Open the page, click **"Get demo token"** (the standalone backend mints a dev
JWT), fill in a role + company, generate the prep, then launch the **voice** or
**video** interview. Voice needs `DEEPGRAM_API_KEY` + `CARTESIA_API_KEY`. Video
has two providers: **Tavus** (`TAVUS_API_KEY`) or **Anam** (`ANAM_API_KEY`) — the
"✨ Video (Anam)" button opens an avatar/voice picker first. Text prep works with
just OpenAI. All keys are set on the backend.

The Vite dev server proxies `/api` (REST **and** WebSocket) to `:8090`, so there
are no CORS issues.

## Project structure

```
frontend/
  index.html · package.json · vite.config.ts · tsconfig*.json
  tailwind.config.js · postcss.config.js          ← demo harness (deletable)
  src/
    main.tsx · App.tsx · index.css                 ← demo harness (deletable)
    interview/                                      ← THE LIBRARY (copy this)
      api.ts                  configurable REST + WS client
      useVoiceInterview.ts    voice WebSocket + browser audio hook
      VoiceInterviewView.tsx  fullscreen voice overlay  { prepId, onClose, onReady? }
      TavusInterviewView.tsx  fullscreen video overlay (Tavus iframe)  { prepId, onClose }
      AnamInterviewView.tsx   fullscreen video overlay (Anam WebRTC SDK)  { prepId, onClose, avatarId?, voiceId? }
      AnamSetupDialog.tsx     avatar/voice picker dialog  { onStart, onClose }
      InterviewPrepPanel.tsx  create → poll → render → launch (reference UI)  { prepId? }
```

To embed in a real app, copy **`src/interview/`** and configure it once:

```ts
import { configureInterviewApi } from "@/interview/api";

configureInterviewApi({
  baseUrl: "/api",                                  // where the backend is mounted
  getToken: () => myAuthStore.getState().token,     // your bearer token
  // wsUrl: "wss://api.example.com/api",            // optional; derived from baseUrl otherwise
});
```

Then render `<InterviewPrepPanel />`, or wire the overlays into your own UI —
they only need a `prepId` from a `completed` prep.

## Peer dependencies (already in package.json)

`react`, `react-dom`, `framer-motion`, `lucide-react`, and **`@anam-ai/js-sdk`**
(only needed for the Anam video overlay). Styling uses **Tailwind**; without it
the components still render, just unstyled.

## Framework notes

- **Vite** — works as-is.
- **Next.js** — add `"use client";` to the top of each file in `src/interview/`
  (they use hooks, browser APIs, and `createPortal`); read env from
  `process.env.NEXT_PUBLIC_*`.
- **Other React (CRA, Remix)** — copy `src/interview/`, set `baseUrl`/`getToken`.
- **Cookie/session auth** — a browser WebSocket can't send httpOnly cookies. Have
  `getToken` return a short-lived token your backend mints and validate it in
  `authenticate_ws_token` (see the backend README).

## Notes

The overlays are copied verbatim from the source app (only import paths changed).
`InterviewPrepPanel.tsx` is a new, intentionally-lean dashboard built for the
self-contained model. The standalone backend's `/api/dev/login` and the demo
harness files are **for local testing only** — drop them when integrating.
