/**
 * Standalone, framework-neutral API client for the interview module.
 *
 * Configure ONCE at app startup (before rendering any interview component):
 *
 *   import { configureInterviewApi } from "./interview/api";
 *   configureInterviewApi({
 *     baseUrl: "/api",                       // where the FastAPI routes are mounted
 *     getToken: () => myAuthStore.getState().token,   // bearer token for auth
 *   });
 *
 * Works with Vite, Next.js, CRA, Remix — there is no framework-specific code.
 * The base URL and token are injected, so this never imports your auth store.
 */

export interface InterviewApiConfig {
    /** REST base, e.g. "" (same origin), "/api", or "https://api.example.com". */
    baseUrl?: string;
    /** Optional explicit WebSocket base (scheme + host [+ prefix]). Derived from
     *  baseUrl when omitted. e.g. "wss://api.example.com/api". */
    wsUrl?: string;
    /** Returns the current auth token (or null). Sent as `Authorization: Bearer`. */
    getToken?: () => string | null | undefined;
}

let _config: Required<InterviewApiConfig> = {
    baseUrl: "",
    wsUrl: "",
    getToken: () => null,
};

export function configureInterviewApi(cfg: InterviewApiConfig): void {
    _config = { ..._config, ...cfg } as Required<InterviewApiConfig>;
}

export function getInterviewToken(): string {
    return _config.getToken?.() ?? "";
}

function authHeaders(): Record<string, string> {
    const t = getInterviewToken();
    return t ? { Authorization: `Bearer ${t}` } : {};
}

async function api<T>(
    path: string,
    opts: { method?: string; body?: unknown } = {},
): Promise<T> {
    const res = await fetch(`${_config.baseUrl}${path}`, {
        method: opts.method ?? "GET",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    if (!res.ok) {
        let detail = res.statusText;
        try {
            const j = await res.json();
            detail = (j && (j.detail || j.message)) || detail;
        } catch {
            /* non-JSON error body */
        }
        throw new Error(detail || `Request failed (${res.status})`);
    }
    return (await res.json()) as T;
}

/** Build the voice-interview WebSocket URL for a prep. */
export function getInterviewWsUrl(prepId: string): string {
    if (_config.wsUrl) {
        return `${_config.wsUrl.replace(/\/+$/, "")}/ws/voice-interview/${prepId}`;
    }
    const base = _config.baseUrl || "";
    if (/^https?:\/\//i.test(base)) {
        // Absolute base → swap http→ws / https→wss, keep host + any path prefix
        return `${base.replace(/^http/i, "ws").replace(/\/+$/, "")}/ws/voice-interview/${prepId}`;
    }
    // Relative base (e.g. "" or "/api") → derive from current location
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const path = base.replace(/\/+$/, "");
    return `${proto}://${window.location.host}${path}/ws/voice-interview/${prepId}`;
}

// ── Types ────────────────────────────────────────────────────────────────────────

export interface PrepareBody {
    job_title: string;
    company: string;
    job_description?: string;
    candidate_summary?: string;
    owner_id?: string;
}

export interface InterviewPrep {
    id: string;
    owner_id?: string | null;
    job_title?: string;
    company?: string;
    status: "generating" | "completed" | "failed";
    company_research: Record<string, unknown>;
    salary_research: Record<string, unknown>;
    study_plan: Record<string, unknown>;
    technical_questions: any[];
    behavioral_questions: any[];
    situational_questions: any[];
    cultural_questions: any[];
    system_design_questions: any[];
    coding_challenges: any[];
    tips: any[];
    questions_to_ask: any[];
    created_at?: string | null;
}

export interface TavusSession {
    conversation_url: string;
    conversation_id: string;
    job_title: string;
    company: string;
    total_questions: number;
}

export interface AnamSession {
    /** Short-lived token used to init the @anam-ai/js-sdk client. */
    session_token: string;
    expires_in?: number;
    job_title: string;
    company: string;
    total_questions: number;
}

export interface AnamAvatar {
    id: string;
    displayName: string;
    imageUrl?: string | null;
}

export interface AnamVoice {
    id: string;
    displayName: string;
    gender?: string | null;
    country?: string | null;
}

// ── Endpoints ──────────────────────────────────────────────────────────────────────

export function createInterviewPrep(body: PrepareBody) {
    return api<InterviewPrep>("/interview/prepare", { method: "POST", body });
}

export function getInterviewPrep(prepId: string) {
    return api<InterviewPrep>(`/interview/${prepId}`);
}

export function listInterviewPreps() {
    return api<{ preps: InterviewPrep[]; total: number }>("/interview/list");
}

export function chatWithInterviewCoach(
    prepId: string,
    message: string,
    history: { role: string; content: string }[] = [],
) {
    return api<{ response: string }>(`/interview/${prepId}/chat`, {
        method: "POST",
        body: { message, history },
    });
}

export function createTavusSession(prepId: string) {
    return api<TavusSession>(`/interview/${prepId}/tavus-session`, { method: "POST" });
}

export function getTavusConversationStatus(conversationId: string) {
    return api<{ ended: boolean; status?: string }>(
        `/interview/tavus-status/${conversationId}`,
    );
}

/** Mint an Anam session token; the frontend SDK opens the WebRTC stream.
 *  Optionally override the avatar/voice (from the picker). */
export function createAnamSession(
    prepId: string,
    opts?: { avatarId?: string; voiceId?: string },
) {
    return api<AnamSession>(`/interview/${prepId}/anam-session`, {
        method: "POST",
        body: { avatar_id: opts?.avatarId, voice_id: opts?.voiceId },
    });
}

/** List Anam avatars for the picker (proxied; 503 if Anam isn't configured). */
export function listAnamAvatars() {
    return api<{ avatars: AnamAvatar[] }>("/interview/anam/avatars");
}

/** List Anam voices for the picker (proxied; 503 if Anam isn't configured). */
export function listAnamVoices() {
    return api<{ voices: AnamVoice[] }>("/interview/anam/voices");
}
