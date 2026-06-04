/**
 * VoiceInterviewView — fullscreen AI mock interview with animated orb.
 *
 * Renders as a portal overlay so it doesn't disturb existing layout.
 * Voice I/O is handled by the backend (Deepgram STT + Cartesia TTS) over a
 * WebSocket managed by the useVoiceInterview hook.
 */
import { useEffect, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import {
    Mic, X, Clock, BarChart3, CheckCircle2,
    AlertTriangle, ChevronRight, Trophy, TrendingUp,
    TrendingDown, Target, Lightbulb, XCircle, Loader2,
} from "lucide-react";
import { useVoiceInterview, InterviewPhase, InterviewReport } from "./useVoiceInterview";

interface Props {
    prepId: string;
    onClose: () => void;
    onReady?: () => void;
}

// ── Orb color map ──────────────────────────────────────────────────────────────

const ORB_CONFIG: Record<InterviewPhase, {
    gradient: string;
    glow: string;
    ringColor: string;
    label: string;
}> = {
    idle:              { gradient: "from-slate-500 to-slate-600",    glow: "rgba(100,116,139,0.3)",  ringColor: "slate",   label: "Ready" },
    connecting:        { gradient: "from-blue-400 to-indigo-500",    glow: "rgba(99,102,241,0.3)",   ringColor: "indigo",  label: "Connecting…" },
    ready:             { gradient: "from-blue-500 to-indigo-600",    glow: "rgba(99,102,241,0.4)",   ringColor: "blue",    label: "Press Start" },
    intro:             { gradient: "from-emerald-400 to-teal-500",   glow: "rgba(20,184,166,0.4)",   ringColor: "teal",    label: "Interviewer Speaking" },
    asking:            { gradient: "from-emerald-400 to-teal-500",   glow: "rgba(20,184,166,0.5)",   ringColor: "emerald", label: "Question" },
    listening:         { gradient: "from-violet-500 to-purple-600",  glow: "rgba(139,92,246,0.5)",   ringColor: "violet",  label: "Your Turn — Speak Now" },
    evaluating:        { gradient: "from-amber-400 to-yellow-500",   glow: "rgba(245,158,11,0.4)",   ringColor: "amber",   label: "Evaluating…" },
    feedback:          { gradient: "from-sky-400 to-blue-500",       glow: "rgba(56,189,248,0.4)",   ringColor: "sky",     label: "Feedback" },
    timeout:           { gradient: "from-red-500 to-rose-600",       glow: "rgba(239,68,68,0.5)",    ringColor: "red",     label: "Time's Up!" },
    generating_report: { gradient: "from-amber-400 to-orange-500",   glow: "rgba(251,146,60,0.4)",   ringColor: "orange",  label: "Generating Report…" },
    complete:          { gradient: "from-emerald-400 to-green-500",  glow: "rgba(34,197,94,0.5)",    ringColor: "green",   label: "Complete!" },
    error:             { gradient: "from-red-500 to-red-700",        glow: "rgba(239,68,68,0.4)",    ringColor: "red",     label: "Error" },
};

// ── Animated Orb ───────────────────────────────────────────────────────────────

function AnimatedOrb({ phase, isSpeaking }: { phase: InterviewPhase; isSpeaking: boolean }) {
    const cfg = ORB_CONFIG[phase];
    const isActive = ["asking", "intro", "feedback", "listening"].includes(phase);
    const isPulseFast = phase === "listening";

    return (
        <div className="relative flex items-center justify-center">
            {/* Outer ring pulses */}
            {isActive && (
                <>
                    <motion.div
                        className={`absolute w-52 h-52 rounded-full bg-gradient-to-r ${cfg.gradient} opacity-10`}
                        animate={{ scale: [1, 1.3, 1], opacity: [0.1, 0.05, 0.1] }}
                        transition={{ duration: isPulseFast ? 1.5 : 2.5, repeat: Infinity, ease: "easeInOut" }}
                    />
                    <motion.div
                        className={`absolute w-60 h-60 rounded-full bg-gradient-to-r ${cfg.gradient} opacity-5`}
                        animate={{ scale: [1, 1.2, 1], opacity: [0.05, 0.02, 0.05] }}
                        transition={{ duration: isPulseFast ? 2 : 3.5, repeat: Infinity, ease: "easeInOut", delay: 0.3 }}
                    />
                </>
            )}

            {/* Main orb */}
            <motion.div
                className={`relative w-40 h-40 rounded-full bg-gradient-to-br ${cfg.gradient} shadow-2xl flex items-center justify-center`}
                style={{ boxShadow: `0 0 40px ${cfg.glow}, 0 0 80px ${cfg.glow}` }}
                animate={{
                    scale: isSpeaking
                        ? [1, 1.08, 1.02, 1.1, 1]
                        : isPulseFast
                            ? [1, 1.06, 1]
                            : [1, 1.03, 1],
                }}
                transition={{
                    duration: isSpeaking ? 0.8 : isPulseFast ? 1.2 : 3,
                    repeat: Infinity,
                    ease: "easeInOut",
                }}
            >
                {/* Inner glass highlight */}
                <div className="absolute inset-2 rounded-full bg-white/10 backdrop-blur-sm" />

                {/* Center icon */}
                {phase === "listening" ? (
                    <Mic size={36} className="text-white/90 relative z-10" />
                ) : phase === "complete" ? (
                    <Trophy size={36} className="text-white/90 relative z-10" />
                ) : phase === "error" ? (
                    <AlertTriangle size={36} className="text-white/90 relative z-10" />
                ) : (
                    <motion.div
                        className="w-4 h-4 rounded-full bg-white/60 relative z-10"
                        animate={{ scale: isSpeaking ? [1, 1.5, 1] : [1, 1.2, 1] }}
                        transition={{ duration: 1, repeat: Infinity }}
                    />
                )}
            </motion.div>
        </div>
    );
}

// ── Score Ring ──────────────────────────────────────────────────────────────────

function ScoreRing({ score, size = 120 }: { score: number; size?: number }) {
    const r = (size - 12) / 2;
    const circumference = 2 * Math.PI * r;
    const progress = (score / 100) * circumference;
    const color = score >= 70 ? "#22c55e" : score >= 45 ? "#f59e0b" : "#ef4444";

    return (
        <div className="relative" style={{ width: size, height: size }}>
            <svg width={size} height={size} className="-rotate-90">
                <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth={10} />
                <motion.circle
                    cx={size / 2} cy={size / 2} r={r} fill="none"
                    stroke={color} strokeWidth={10} strokeLinecap="round"
                    strokeDasharray={circumference}
                    initial={{ strokeDashoffset: circumference }}
                    animate={{ strokeDashoffset: circumference - progress }}
                    transition={{ duration: 1.5, ease: "easeOut" }}
                />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-3xl font-bold text-white">{score}</span>
                <span className="text-[10px] text-white/60 uppercase tracking-widest">Score</span>
            </div>
        </div>
    );
}

// ── Report View ────────────────────────────────────────────────────────────────

function ReportView({ report, onClose }: { report: InterviewReport; onClose: () => void }) {
    const verdictColor: Record<string, string> = {
        "Strong Hire": "text-green-400",
        "Hire": "text-emerald-400",
        "Lean Hire": "text-yellow-400",
        "Lean No Hire": "text-orange-400",
        "No Hire": "text-red-400",
    };

    return (
        <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex-1 overflow-y-auto px-6 py-8 max-w-2xl mx-auto w-full"
        >
            {/* Header */}
            <div className="text-center mb-8">
                <ScoreRing score={report.overall_score} size={140} />
                <h2 className={`text-2xl font-bold mt-4 ${verdictColor[report.verdict] || "text-white"}`}>
                    {report.verdict}
                </h2>
                <p className="text-white/60 text-sm mt-1">
                    Hire Probability: <span className="text-white font-semibold">{report.hire_probability}</span>
                </p>
            </div>

            {/* Summary */}
            <div className="bg-white/5 rounded-2xl p-5 mb-4 border border-white/10">
                <p className="text-white/80 text-sm leading-relaxed">{report.summary}</p>
            </div>

            {/* Stats row */}
            <div className="grid grid-cols-3 gap-3 mb-6">
                <div className="bg-white/5 rounded-xl p-3 text-center border border-white/10">
                    <p className="text-2xl font-bold text-white">{report.questions_answered}</p>
                    <p className="text-[10px] text-white/50 uppercase">Answered</p>
                </div>
                <div className="bg-white/5 rounded-xl p-3 text-center border border-white/10">
                    <p className="text-2xl font-bold text-white">{report.average_score}/10</p>
                    <p className="text-[10px] text-white/50 uppercase">Avg Score</p>
                </div>
                <div className="bg-white/5 rounded-xl p-3 text-center border border-white/10">
                    <p className="text-2xl font-bold text-red-400">{report.questions_timed_out}</p>
                    <p className="text-[10px] text-white/50 uppercase">Timed Out</p>
                </div>
            </div>

            {/* Strengths & Improvements */}
            <div className="grid grid-cols-2 gap-3 mb-6">
                <div className="bg-emerald-500/10 rounded-xl p-4 border border-emerald-500/20">
                    <div className="flex items-center gap-2 mb-2">
                        <TrendingUp size={14} className="text-emerald-400" />
                        <span className="text-xs font-bold text-emerald-400 uppercase">Strengths</span>
                    </div>
                    {(report.top_strengths || []).map((s, i) => (
                        <p key={i} className="text-xs text-white/70 mb-1 flex gap-1.5">
                            <CheckCircle2 size={12} className="text-emerald-400 flex-shrink-0 mt-0.5" />
                            {s}
                        </p>
                    ))}
                </div>
                <div className="bg-amber-500/10 rounded-xl p-4 border border-amber-500/20">
                    <div className="flex items-center gap-2 mb-2">
                        <TrendingDown size={14} className="text-amber-400" />
                        <span className="text-xs font-bold text-amber-400 uppercase">Improve</span>
                    </div>
                    {(report.areas_to_improve || []).map((s, i) => (
                        <p key={i} className="text-xs text-white/70 mb-1 flex gap-1.5">
                            <Target size={12} className="text-amber-400 flex-shrink-0 mt-0.5" />
                            {s}
                        </p>
                    ))}
                </div>
            </div>

            {/* Next steps */}
            {report.next_steps && (
                <div className="bg-blue-500/10 rounded-xl p-4 border border-blue-500/20 mb-6">
                    <div className="flex items-center gap-2 mb-1">
                        <Lightbulb size={14} className="text-blue-400" />
                        <span className="text-xs font-bold text-blue-400 uppercase">Next Steps</span>
                    </div>
                    <p className="text-xs text-white/70">{report.next_steps}</p>
                </div>
            )}

            {/* Per-question breakdown */}
            <div className="mb-6">
                <h3 className="text-xs font-bold text-white/50 uppercase tracking-widest mb-3">Question Breakdown</h3>
                <div className="space-y-2">
                    {(report.per_question || []).map((q, i) => (
                        <div key={i} className="bg-white/5 rounded-xl p-3 border border-white/10">
                            <div className="flex items-start justify-between gap-3">
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 mb-1">
                                        <span className="text-[10px] font-bold text-white/40">Q{i + 1}</span>
                                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/10 text-white/60">{q.category}</span>
                                        {q.timed_out && (
                                            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-500/20 text-red-400">Timed Out</span>
                                        )}
                                    </div>
                                    <p className="text-xs text-white/80 leading-relaxed">{q.question}</p>
                                    {q.feedback && !q.timed_out && (
                                        <p className="text-[11px] text-white/50 mt-1">{q.feedback}</p>
                                    )}
                                </div>
                                <div className={`flex-shrink-0 w-10 h-10 rounded-xl flex items-center justify-center text-sm font-bold ${
                                    q.timed_out ? "bg-red-500/20 text-red-400" :
                                    q.score >= 7 ? "bg-emerald-500/20 text-emerald-400" :
                                    q.score >= 4 ? "bg-amber-500/20 text-amber-400" :
                                    "bg-red-500/20 text-red-400"
                                }`}>
                                    {q.timed_out ? <XCircle size={16} /> : q.score}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </div>

            {/* Close button */}
            <button
                onClick={onClose}
                className="w-full h-12 bg-white/10 hover:bg-white/20 text-white font-semibold rounded-xl transition-all text-sm"
            >
                Close Interview
            </button>
        </motion.div>
    );
}

// ── Format time ────────────────────────────────────────────────────────────────

function formatTime(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
}

// ── Main Component ─────────────────────────────────────────────────────────────

export function VoiceInterviewView({ prepId, onClose, onReady }: Props) {
    const {
        phase, currentQuestion, totalQuestions, currentText, currentCategory,
        difficulty, hint, timeRemaining, answerCountdown, report, error,
        jobTitle, company, lastScore, isSpeaking,
        connect, start, stop, disconnect,
    } = useVoiceInterview(prepId);

    const [isStarting, setIsStarting] = useState(false);

    // Reset loading state once interview actually starts
    useEffect(() => {
        if (phase !== "ready") setIsStarting(false);
    }, [phase]);

    // Notify parent when connected and ready
    useEffect(() => {
        if (phase === "ready" && onReady) onReady();
    }, [phase, onReady]);

    const handleStart = useCallback(() => {
        setIsStarting(true);
        // start() is async — it requests mic permission then sends "start" to backend
        start().catch(() => setIsStarting(false));
    }, [start]);

    // Auto-connect on mount — mic permission is deferred to handleStart
    useEffect(() => {
        if (phase === "idle") {
            connect();
        }
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const handleClose = () => {
        disconnect();
        onClose();
    };

    const content = (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] bg-gradient-to-b from-slate-950 via-[#0f172a] to-slate-950 flex flex-col select-none"
        >
            {/* ── Header ──────────────────────────────────────────────────── */}
            <div className="flex items-center justify-between px-6 py-4 flex-shrink-0">
                <div>
                    <h1 className="text-white font-bold text-sm tracking-wide">Mock Interview</h1>
                    <p className="text-white/40 text-xs">
                        {jobTitle || "Loading…"} {company ? `at ${company}` : ""}
                    </p>
                </div>
                <div className="flex items-center gap-4">
                    {/* Timer */}
                    {phase !== "idle" && phase !== "connecting" && phase !== "ready" && phase !== "complete" && phase !== "error" && (
                        <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-mono font-bold ${
                            timeRemaining <= 60 ? "bg-red-500/20 text-red-400" : "bg-white/10 text-white/70"
                        }`}>
                            <Clock size={12} />
                            {formatTime(timeRemaining)}
                        </div>
                    )}

                    {/* Question progress */}
                    {currentQuestion > 0 && phase !== "complete" && (
                        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 text-white/70 text-xs font-semibold">
                            <BarChart3 size={12} />
                            {currentQuestion}/{totalQuestions}
                        </div>
                    )}

                    {/* Close */}
                    <button
                        onClick={handleClose}
                        className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/60 hover:text-white transition-all"
                    >
                        <X size={16} />
                    </button>
                </div>
            </div>

            {/* ── Report View ─────────────────────────────────────────────── */}
            {phase === "complete" && report ? (
                <ReportView report={report} onClose={handleClose} />
            ) : (
                <>
                    {/* ── Center — Orb ─────────────────────────────────── */}
                    <div className="flex-1 flex flex-col items-center justify-center gap-6 px-6">
                        <AnimatedOrb phase={phase} isSpeaking={isSpeaking} />

                        {/* Phase label */}
                        <div className="text-center">
                            <p className="text-white/50 text-xs font-semibold uppercase tracking-[0.15em]">
                                {ORB_CONFIG[phase].label}
                            </p>

                            {/* Category badge */}
                            {currentCategory && phase !== "complete" && (
                                <div className="flex items-center justify-center gap-2 mt-2">
                                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-white/60">
                                        {currentCategory}
                                    </span>
                                    {difficulty && (
                                        <span className={`text-[10px] px-2 py-0.5 rounded-full ${
                                            difficulty === "hard" ? "bg-red-500/20 text-red-400" :
                                            difficulty === "easy" ? "bg-green-500/20 text-green-400" :
                                            "bg-amber-500/20 text-amber-400"
                                        }`}>
                                            {difficulty}
                                        </span>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Answer countdown ring */}
                        <AnimatePresence>
                            {answerCountdown !== null && phase === "listening" && (
                                <motion.div
                                    initial={{ opacity: 0, scale: 0.8 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    exit={{ opacity: 0, scale: 0.8 }}
                                    className={`text-2xl font-bold font-mono ${
                                        answerCountdown <= 3 ? "text-red-400" : "text-white/60"
                                    }`}
                                >
                                    {answerCountdown}s
                                </motion.div>
                            )}
                        </AnimatePresence>

                        {/* Last score badge — visible during feedback speech AND while next question is being asked */}
                        <AnimatePresence>
                            {lastScore !== null && (phase === "feedback" || phase === "asking") && (
                                <motion.div
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0 }}
                                    className={`flex items-center gap-1.5 text-sm font-bold px-4 py-1.5 rounded-full ${
                                        lastScore >= 7 ? "bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/30" :
                                        lastScore >= 4 ? "bg-amber-500/20 text-amber-400 ring-1 ring-amber-500/30" :
                                        "bg-red-500/20 text-red-400 ring-1 ring-red-500/30"
                                    }`}
                                >
                                    <BarChart3 size={13} />
                                    Score: {lastScore}/10
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>

                    {/* ── Subtitle / Text area ────────────────────────── */}
                    <div className="px-8 pb-4 text-center min-h-[80px] flex items-center justify-center">
                        <AnimatePresence mode="wait">
                            <motion.p
                                key={currentText}
                                initial={{ opacity: 0, y: 5 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.2 }}
                                className="text-white/80 text-sm leading-relaxed max-w-xl"
                            >
                                {currentText}
                                {hint && phase === "listening" && (
                                    <span className="block text-white/30 text-xs mt-1">{hint}</span>
                                )}
                            </motion.p>
                        </AnimatePresence>
                    </div>

                    {/* ── Bottom controls ──────────────────────────────── */}
                    <div className="px-6 py-5 flex items-center justify-center gap-4 flex-shrink-0">
                            {/* Error state */}
                        {phase === "error" && (
                            <div className="text-center">
                                <p className="text-red-400 text-sm mb-3">{error}</p>
                                <button
                                    onClick={() => { disconnect(); connect(); }}
                                    className="px-6 h-10 bg-white/10 hover:bg-white/20 text-white rounded-xl text-sm font-semibold transition-all"
                                >
                                    Retry
                                </button>
                            </div>
                        )}

                        {/* Ready state — Start button with loading state */}
                        {phase === "ready" && (
                            <motion.button
                                onClick={handleStart}
                                disabled={isStarting}
                                whileHover={isStarting ? {} : { scale: 1.03 }}
                                whileTap={isStarting ? {} : { scale: 0.97 }}
                                className={`px-8 h-12 bg-gradient-to-r from-emerald-500 to-teal-500 text-white rounded-2xl text-sm font-bold shadow-lg shadow-emerald-500/30 flex items-center gap-2 transition-all ${isStarting ? "opacity-75 cursor-not-allowed" : ""}`}
                            >
                                {isStarting ? (
                                    <>
                                        <Loader2 size={16} className="animate-spin" />
                                        Starting…
                                    </>
                                ) : (
                                    <>
                                        Start Interview
                                        <ChevronRight size={16} />
                                    </>
                                )}
                            </motion.button>
                        )}

                        {/* During interview — End button */}
                        {["intro", "asking", "listening", "evaluating", "feedback", "timeout"].includes(phase) && (
                            <button
                                onClick={stop}
                                className="px-5 h-9 bg-white/10 hover:bg-red-500/20 hover:text-red-400 text-white/60 rounded-xl text-xs font-semibold transition-all"
                            >
                                End Interview
                            </button>
                        )}

                        {/* Generating report */}
                        {phase === "generating_report" && (
                            <div className="flex items-center gap-2 text-white/50 text-xs">
                                <motion.div
                                    animate={{ rotate: 360 }}
                                    transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
                                    className="w-4 h-4 border-2 border-white/30 border-t-white/80 rounded-full"
                                />
                                Analyzing your performance…
                            </div>
                        )}
                    </div>
                </>
            )}
        </motion.div>
    );

    return createPortal(content, document.body);
}

export default VoiceInterviewView;
