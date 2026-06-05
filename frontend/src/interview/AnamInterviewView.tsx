/**
 * AnamInterviewView — fullscreen real-time AI video interview powered by Anam.ai.
 *
 * Unlike the Tavus view (a hosted iframe), this opens a WebRTC stream with the
 * Anam JS SDK and renders the avatar into a <video> element we own. The backend
 * mints a short-lived session token seeded with the interviewer persona + the
 * prep questions; Anam's built-in LLM runs the conversation (Option A).
 *
 * - Q-progress: parses "QUESTION N:" markers from the avatar's transcript
 *   (AnamEvent.MESSAGE_HISTORY_UPDATED).
 * - Auto-end: "INTERVIEW_COMPLETE" marker, or the SDK's CONNECTION_CLOSED event.
 *
 * Requires the peer dependency `@anam-ai/js-sdk` (npm i @anam-ai/js-sdk).
 */
import { useEffect, useState, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { X, Loader2, AlertTriangle, Sparkles, CheckCircle2 } from "lucide-react";
import { createClient, AnamEvent } from "@anam-ai/js-sdk";
import type { AnamClient, Message } from "@anam-ai/js-sdk";
import { createAnamSession } from "./api";

const VIDEO_ID = "anam-avatar-video";

interface Props {
    prepId: string;
    onClose: () => void;
    /** Optional avatar/voice overrides chosen in the picker. */
    avatarId?: string;
    voiceId?: string;
}

export function AnamInterviewView({ prepId, onClose, avatarId, voiceId }: Props) {
    const [phase, setPhase]       = useState<"loading" | "connecting" | "ready" | "ending" | "error">("loading");
    const [jobTitle, setJobTitle] = useState("");
    const [company, setCompany]   = useState("");
    const [totalQ, setTotalQ]     = useState(0);
    const [currentQ, setCurrentQ] = useState(0);
    const [error, setError]       = useState<string | null>(null);
    const clientRef               = useRef<AnamClient | null>(null);
    const endedRef                = useRef(false);

    // Keep onClose current without re-running the session effect on every render.
    const onCloseRef = useRef(onClose);
    useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

    const handleEnd = useCallback(() => {
        if (endedRef.current) return;
        endedRef.current = true;
        try { clientRef.current?.stopStreaming(); } catch { /* ignore */ }
        setPhase("ending");
        setTimeout(() => onCloseRef.current?.(), 2000);
    }, []);

    // ── Parse avatar transcript for question progress + completion ──────────
    const handleMessages = useCallback((messages: Message[]) => {
        for (const m of messages) {
            const role = (m as any).role;
            if (role && role !== "assistant" && role !== "persona") continue;
            const text = (m as any).content;
            if (typeof text !== "string" || !text) continue;
            if (text.includes("INTERVIEW_COMPLETE")) { handleEnd(); return; }
            const match = text.match(/QUESTION\s+(\d+)/i);
            if (match) {
                const n = parseInt(match[1], 10);
                setCurrentQ((prev) => Math.max(prev, n));
            }
        }
    }, [handleEnd]);

    // ── Create session + start the WebRTC stream ────────────────────────────
    useEffect(() => {
        let cancelled = false;
        createAnamSession(prepId, { avatarId, voiceId })
            .then(async (data) => {
                if (cancelled) return;
                setJobTitle(data.job_title);
                setCompany(data.company);
                setTotalQ(data.total_questions || 0);
                setPhase("connecting");

                const client = createClient(data.session_token);
                clientRef.current = client;

                client.addListener(AnamEvent.CONNECTION_ESTABLISHED, () => {
                    if (!cancelled) setPhase("ready");
                });
                client.addListener(AnamEvent.MESSAGE_HISTORY_UPDATED, handleMessages);
                client.addListener(AnamEvent.CONNECTION_CLOSED, () => { handleEnd(); });

                // The <video id={VIDEO_ID}> is always mounted below, so it is
                // guaranteed to exist by the time this runs.
                await client.streamToVideoElement(VIDEO_ID);
            })
            .catch((err) => {
                if (cancelled) return;
                setError(err?.message || "Failed to start video interview");
                setPhase("error");
            });
        return () => {
            cancelled = true;
            try { clientRef.current?.stopStreaming(); } catch { /* ignore */ }
        };
    }, [prepId, avatarId, voiceId, handleMessages, handleEnd]);

    // ── Close on Escape ─────────────────────────────────────────────────────
    useEffect(() => {
        const h = (e: KeyboardEvent) => { if (e.key === "Escape") onCloseRef.current?.(); };
        window.addEventListener("keydown", h);
        return () => window.removeEventListener("keydown", h);
    }, []);

    const progressPct = totalQ > 0 && currentQ > 0
        ? Math.min(100, (currentQ / totalQ) * 100)
        : 0;
    const connecting = phase === "loading" || phase === "connecting";

    return createPortal(
        <AnimatePresence>
            <motion.div
                key="anam-overlay"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 z-[200] bg-black flex flex-col"
            >
                {/* ── Header ─────────────────────────────────────────────── */}
                <div className="flex items-center justify-between px-4 py-2.5 bg-black/90 border-b border-white/10 flex-shrink-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                        {phase === "ready" && (
                            <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse flex-shrink-0" />
                        )}
                        <span className="text-white text-sm font-semibold truncate">
                            {phase === "ready" || phase === "ending"
                                ? `${jobTitle} at ${company}`
                                : "AI Video Interview"}
                        </span>

                        {phase === "ready" && totalQ > 0 && (
                            <span className={`text-[11px] px-2.5 py-0.5 rounded-full font-semibold flex-shrink-0 transition-all ${
                                currentQ > 0 ? "bg-fuchsia-500 text-white" : "bg-white/10 text-white/50"
                            }`}>
                                {currentQ > 0 ? `Q ${currentQ} / ${totalQ}` : `${totalQ} questions`}
                            </span>
                        )}

                        {phase === "ending" && (
                            <span className="text-[11px] px-2.5 py-0.5 bg-green-500/20 rounded-full text-green-400 font-semibold flex-shrink-0 flex items-center gap-1">
                                <CheckCircle2 size={10} />
                                Interview Complete
                            </span>
                        )}
                    </div>

                    <button
                        onClick={onClose}
                        className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors flex-shrink-0 ml-2"
                    >
                        <X size={16} className="text-white" />
                    </button>
                </div>

                {/* Progress bar */}
                {phase === "ready" && progressPct > 0 && (
                    <div className="h-0.5 bg-white/10 flex-shrink-0">
                        <motion.div
                            className="h-full bg-fuchsia-500"
                            initial={{ width: 0 }}
                            animate={{ width: `${progressPct}%` }}
                            transition={{ duration: 0.5, ease: "easeOut" }}
                        />
                    </div>
                )}

                {/* ── Main content ───────────────────────────────────────── */}
                <div className="flex-1 relative overflow-hidden flex items-center justify-center bg-gradient-to-b from-zinc-900 via-black to-zinc-900">
                    {/* Avatar video — centered and capped to its native size so it
                        stays crisp (no fullscreen upscaling) and never distorts. */}
                    {phase !== "error" && (
                        <video
                            id={VIDEO_ID}
                            autoPlay
                            playsInline
                            className="max-h-[82vh] max-w-[94vw] rounded-3xl ring-1 ring-white/10 shadow-2xl shadow-black/60 bg-black object-contain"
                        />
                    )}

                    {connecting && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black">
                            <div className="w-20 h-20 rounded-full bg-gradient-to-br from-fuchsia-500 to-violet-700 flex items-center justify-center shadow-lg shadow-fuchsia-500/30">
                                <Sparkles size={32} className="text-white" />
                            </div>
                            <Loader2 size={24} className="text-fuchsia-400 animate-spin" />
                            <div className="text-center space-y-1">
                                <p className="text-white font-semibold text-lg">Connecting to Olivia…</p>
                                <p className="text-white/50 text-sm">Starting your real-time interview</p>
                            </div>
                        </div>
                    )}

                    {phase === "ending" && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 z-10 bg-black/60">
                            <motion.div
                                initial={{ scale: 0 }}
                                animate={{ scale: 1 }}
                                className="w-20 h-20 rounded-full bg-green-500/20 flex items-center justify-center"
                            >
                                <CheckCircle2 size={40} className="text-green-400" />
                            </motion.div>
                            <p className="text-white font-semibold text-lg">Interview Complete!</p>
                            <p className="text-white/50 text-sm">Closing in a moment…</p>
                        </div>
                    )}

                    {phase === "error" && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4">
                            <div className="w-16 h-16 rounded-full bg-red-500/20 flex items-center justify-center">
                                <AlertTriangle size={28} className="text-red-400" />
                            </div>
                            <div className="text-center">
                                <p className="text-white font-semibold">Failed to start interview</p>
                                <p className="text-red-400 text-sm mt-1">{error}</p>
                            </div>
                            <button
                                onClick={onClose}
                                className="px-4 py-2 bg-white/10 hover:bg-white/20 rounded-xl text-white text-sm font-semibold transition-colors"
                            >
                                Close
                            </button>
                        </div>
                    )}
                </div>

                {/* ── Footer ─────────────────────────────────────────────── */}
                {phase === "ready" && (
                    <div className="px-4 py-2 bg-black/90 border-t border-white/10 flex-shrink-0 flex items-center justify-center gap-4">
                        <span className="text-white/35 text-[11px]">
                            Say <span className="text-white/60 font-medium">"repeat"</span> to rehear ·
                            <span className="text-white/60 font-medium"> "clarify"</span> for hints ·
                            <span className="text-white/60 font-medium"> "skip"</span> to move on
                        </span>
                        <span className="text-white/20 text-[11px]">Esc to exit</span>
                    </div>
                )}
            </motion.div>
        </AnimatePresence>,
        document.body
    );
}

export default AnamInterviewView;
