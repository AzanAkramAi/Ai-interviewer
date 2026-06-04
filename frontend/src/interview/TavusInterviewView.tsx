/**
 * TavusInterviewView — fullscreen AI video interview with real human avatar (Olivia).
 *
 * Features:
 * - Instant speech: persona greeting starts playing before LLM loads (~0s delay)
 * - Question tracking: parses "QUESTION N:" markers from Tavus postMessage transcript events
 * - Auto-end: detects conversation.ended postMessage + polls backend as fallback
 * - Progress bar: shows Q X / Y in header
 */
import { useEffect, useState, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { X, Loader2, AlertTriangle, Video, CheckCircle2 } from "lucide-react";
import { createTavusSession, getTavusConversationStatus } from "./api";

interface Props {
    prepId: string;
    onClose: () => void;
}

export function TavusInterviewView({ prepId, onClose }: Props) {
    const [phase, setPhase]           = useState<"loading" | "ready" | "ending" | "error">("loading");
    const [convUrl, setConvUrl]       = useState("");
    const [convId, setConvId]         = useState("");
    const [jobTitle, setJobTitle]     = useState("");
    const [company, setCompany]       = useState("");
    const [totalQ, setTotalQ]         = useState(0);
    const [currentQ, setCurrentQ]     = useState(0);
    const [error, setError]           = useState<string | null>(null);
    const iframeRef                   = useRef<HTMLIFrameElement>(null);
    const pollRef                     = useRef<ReturnType<typeof setInterval> | null>(null);
    const endedRef                    = useRef(false);

    const handleEnd = useCallback(() => {
        if (endedRef.current) return;
        endedRef.current = true;
        if (pollRef.current) clearInterval(pollRef.current);
        setPhase("ending");
        setTimeout(onClose, 2000);
    }, [onClose]);

    // ── Create Tavus conversation ───────────────────────────────────────────
    useEffect(() => {
        let cancelled = false;
        createTavusSession(prepId)
            .then(data => {
                if (cancelled) return;
                setConvUrl(data.conversation_url);
                setConvId(data.conversation_id);
                setJobTitle(data.job_title);
                setCompany(data.company);
                setTotalQ(data.total_questions || 0);
                setPhase("ready");
            })
            .catch(err => {
                if (cancelled) return;
                setError(err?.message || "Failed to start video interview");
                setPhase("error");
            });
        return () => { cancelled = true; };
    }, [prepId]);

    // ── Listen to Tavus / Daily.co postMessage events ───────────────────────
    // Tavus sends: { type: "conversation-event", event: "utterance", properties: { role, text } }
    //              { type: "conversation-event", event: "conversation.ended" }
    // Daily.co sends: { action: "left-meeting" } or { type: "left-meeting" }
    useEffect(() => {
        const handler = (e: MessageEvent) => {
            const d = e.data;
            if (!d || typeof d !== "object") return;

            // ── Auto-end detection ──────────────────────────────────────────
            const eventName: string = d.event || d.type || d.action || "";
            if (
                eventName === "conversation.ended" ||
                eventName === "left-meeting" ||
                eventName === "conversation-ended"
            ) {
                handleEnd();
                return;
            }

            // ── Transcript parsing for question progress ────────────────────
            // Olivia says "QUESTION N:" before each question per system prompt
            const text: string =
                d.properties?.text ||
                d.text ||
                d.transcript ||
                d.message ||
                "";

            if (text) {
                // Detect INTERVIEW_COMPLETE marker
                if (text.includes("INTERVIEW_COMPLETE")) {
                    handleEnd();
                    return;
                }

                // Detect "QUESTION N:" pattern (e.g. "QUESTION 3: Tell me about...")
                const match = text.match(/QUESTION\s+(\d+)/i);
                if (match) {
                    const n = parseInt(match[1], 10);
                    setCurrentQ(prev => Math.max(prev, n));
                }
            }
        };

        window.addEventListener("message", handler);
        return () => window.removeEventListener("message", handler);
    }, [handleEnd]);

    // ── Polling fallback: check Tavus API every 15s ─────────────────────────
    useEffect(() => {
        if (!convId || phase !== "ready") return;

        pollRef.current = setInterval(async () => {
            try {
                const { ended } = await getTavusConversationStatus(convId);
                if (ended) handleEnd();
            } catch { /* ignore poll errors */ }
        }, 15000);

        return () => {
            if (pollRef.current) clearInterval(pollRef.current);
        };
    }, [convId, phase, handleEnd]);

    // ── Close on Escape ─────────────────────────────────────────────────────
    useEffect(() => {
        const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
        window.addEventListener("keydown", h);
        return () => window.removeEventListener("keydown", h);
    }, [onClose]);

    // ── Progress bar width ──────────────────────────────────────────────────
    const progressPct = totalQ > 0 && currentQ > 0
        ? Math.min(100, (currentQ / totalQ) * 100)
        : 0;

    return createPortal(
        <AnimatePresence>
            <motion.div
                key="tavus-overlay"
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

                        {/* Question progress badge */}
                        {phase === "ready" && totalQ > 0 && (
                            <span className={`text-[11px] px-2.5 py-0.5 rounded-full font-semibold flex-shrink-0 transition-all ${
                                currentQ > 0
                                    ? "bg-violet-500 text-white"
                                    : "bg-white/10 text-white/50"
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

                {/* Progress bar (only shows after first question detected) */}
                {phase === "ready" && progressPct > 0 && (
                    <div className="h-0.5 bg-white/10 flex-shrink-0">
                        <motion.div
                            className="h-full bg-violet-500"
                            initial={{ width: 0 }}
                            animate={{ width: `${progressPct}%` }}
                            transition={{ duration: 0.5, ease: "easeOut" }}
                        />
                    </div>
                )}

                {/* ── Main content ───────────────────────────────────────── */}
                <div className="flex-1 relative overflow-hidden">
                    {phase === "loading" && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4">
                            <div className="w-20 h-20 rounded-full bg-gradient-to-br from-violet-500 to-purple-700 flex items-center justify-center shadow-lg shadow-violet-500/30">
                                <Video size={32} className="text-white" />
                            </div>
                            <Loader2 size={24} className="text-violet-400 animate-spin" />
                            <div className="text-center space-y-1">
                                <p className="text-white font-semibold text-lg">Connecting to Olivia…</p>
                                <p className="text-white/50 text-sm">Loading your interview questions</p>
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

                    {/* Iframe always mounted when ready/ending so video keeps playing */}
                    {(phase === "ready" || phase === "ending") && convUrl && (
                        <iframe
                            ref={iframeRef}
                            src={convUrl}
                            allow="camera; microphone; fullscreen; display-capture; autoplay"
                            className="w-full h-full border-0"
                            title="Tavus AI Video Interview"
                        />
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

export default TavusInterviewView;
