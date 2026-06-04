/**
 * Voice Interview hook — WebSocket + Deepgram STT (via backend proxy) +
 * Cartesia TTS (binary audio streamed from backend).
 *
 * Audio flow:
 *   Mic → MediaRecorder → binary frames → Backend WS → Deepgram (STT)
 *   Cartesia (TTS) → Backend → binary frames → Browser → MediaSource / Audio playback
 *
 * Ported for the standalone module: the auth token and WebSocket URL come from
 * the injectable `./api` config instead of an app-specific auth store.
 */
import { useState, useRef, useCallback, useEffect } from "react";
import { getInterviewToken, getInterviewWsUrl } from "./api";

// ── Types ──────────────────────────────────────────────────────────────────────

export type InterviewPhase =
    | "idle"
    | "connecting"
    | "ready"
    | "intro"
    | "asking"
    | "listening"
    | "evaluating"
    | "feedback"
    | "timeout"
    | "generating_report"
    | "complete"
    | "error";

export interface QuestionResult {
    question:    string;
    category:    string;
    answer:      string;
    timed_out:   boolean;
    score:       number;
    feedback:    string;
    strengths?:  string;
    improvement?: string;
}

export interface InterviewReport {
    overall_score:       number;
    hire_probability:    string;
    verdict:             string;
    summary:             string;
    top_strengths:       string[];
    areas_to_improve:    string[];
    next_steps:          string;
    average_score:       number;
    questions_answered:  number;
    questions_total:     number;
    questions_timed_out: number;
    per_question:        QuestionResult[];
}

// ── Detect best MediaRecorder mimeType ─────────────────────────────────────────

function getBestMimeType(): string {
    const candidates = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
        "audio/ogg",
    ];
    for (const mime of candidates) {
        if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime)) {
            return mime;
        }
    }
    return "audio/webm;codecs=opus";
}

// ── MediaSource support check ──────────────────────────────────────────────────

const MSE_MIME = "audio/mpeg";
const mseSupported =
    typeof MediaSource !== "undefined" && MediaSource.isTypeSupported(MSE_MIME);

// ── Hook ───────────────────────────────────────────────────────────────────────

export function useVoiceInterview(prepId: string) {
    const [phase, setPhase]                     = useState<InterviewPhase>("idle");
    const [currentQuestion, setCurrentQuestion] = useState(0);
    const [totalQuestions, setTotalQuestions]   = useState(0);
    const [currentText, setCurrentText]         = useState("");
    const [currentCategory, setCurrentCategory] = useState("");
    const [difficulty, setDifficulty]           = useState("");
    const [hint, setHint]                       = useState("");
    const [timeRemaining, setTimeRemaining]     = useState(600);
    const [answerCountdown, setAnswerCountdown] = useState<number | null>(null);
    const [report, setReport]                   = useState<InterviewReport | null>(null);
    const [error, setError]                     = useState<string | null>(null);
    const [jobTitle, setJobTitle]               = useState("");
    const [company, setCompany]                 = useState("");
    const [lastScore, setLastScore]             = useState<number | null>(null);
    const [isSpeaking, setIsSpeaking]           = useState(false);

    // WebSocket + media refs
    const wsRef             = useRef<WebSocket | null>(null);
    const streamRef         = useRef<MediaStream | null>(null);
    const mediaRecorderRef  = useRef<MediaRecorder | null>(null);

    // Audio playback refs
    const audioRef          = useRef<HTMLAudioElement | null>(null);
    const audioChunksRef    = useRef<Uint8Array[]>([]);       // buffered fallback
    const mediaSourceRef    = useRef<MediaSource | null>(null);
    const sourceBufferRef   = useRef<SourceBuffer | null>(null);
    const pendingChunksRef  = useRef<ArrayBuffer[]>([]);      // MSE: chunks before SB ready
    const audioStreamDoneRef = useRef(false);                 // MSE: server_audio_done received
    const usingMSERef       = useRef(false);                  // which mode we're in

    // Timer refs
    const timerRef          = useRef<ReturnType<typeof setInterval> | null>(null);
    const countdownRef      = useRef<ReturnType<typeof setInterval> | null>(null);
    const interviewStartRef = useRef<number>(0);
    const sessionDurationRef = useRef<number>(600);

    // Phase ref (avoids stale closure in onclose)
    const phaseRef          = useRef<InterviewPhase>("idle");
    const stoppingRef       = useRef(false);

    // Serial message queue
    const msgQueueRef    = useRef<MessageEvent[]>([]);
    const processingRef  = useRef(false);
    const handleMessageRef = useRef<(e: MessageEvent) => Promise<void>>(async () => {});

    useEffect(() => { phaseRef.current = phase; }, [phase]);

    const token = getInterviewToken();

    // ── Send JSON to WS ────────────────────────────────────────────────────
    const wsSend = useCallback((data: Record<string, unknown>) => {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify(data));
        }
    }, []);

    // ── MediaRecorder helpers ──────────────────────────────────────────────

    const startMediaRecorder = useCallback(() => {
        if (!streamRef.current) return;
        if (mediaRecorderRef.current?.state === "recording") return;

        const mimeType = getBestMimeType();
        let recorder: MediaRecorder;
        try {
            recorder = new MediaRecorder(streamRef.current, { mimeType });
        } catch {
            recorder = new MediaRecorder(streamRef.current);
        }

        recorder.ondataavailable = (e) => {
            if (e.data.size > 0 && wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(e.data);
            }
        };

        recorder.onerror = () => {
            recorder.stop();
            mediaRecorderRef.current = null;
        };

        recorder.start(250);
        mediaRecorderRef.current = recorder;
    }, []);

    const stopMediaRecorder = useCallback(() => {
        const rec = mediaRecorderRef.current;
        mediaRecorderRef.current = null;
        if (rec && rec.state !== "inactive") {
            try { rec.stop(); } catch { /* already stopped */ }
        }
    }, []);

    // ── Audio cleanup helper ───────────────────────────────────────────────

    const stopCurrentAudio = useCallback(() => {
        if (audioRef.current) {
            audioRef.current.pause();
            audioRef.current.onended = null;
            audioRef.current.onerror = null;
            try {
                if (audioRef.current.src.startsWith("blob:")) {
                    URL.revokeObjectURL(audioRef.current.src);
                }
            } catch { /* ok */ }
            audioRef.current = null;
        }
        if (mediaSourceRef.current) {
            try {
                if (mediaSourceRef.current.readyState === "open") {
                    mediaSourceRef.current.endOfStream();
                }
            } catch { /* ok */ }
            mediaSourceRef.current = null;
        }
        sourceBufferRef.current  = null;
        pendingChunksRef.current = [];
        audioStreamDoneRef.current = false;
    }, []);

    // ── MSE: initialize a streaming audio source for incoming TTS ─────────
    // Called when we know audio chunks are about to arrive (on question/feedback/etc.)

    const initAudioStream = useCallback(() => {
        stopCurrentAudio();
        audioChunksRef.current = [];
        usingMSERef.current    = false;

        if (!mseSupported) return;

        usingMSERef.current = true;
        audioStreamDoneRef.current = false;
        pendingChunksRef.current = [];

        const ms  = new MediaSource();
        mediaSourceRef.current = ms;
        const url = URL.createObjectURL(ms);

        const audio = new Audio(url);
        audioRef.current = audio;
        setIsSpeaking(true);

        const onDone = () => {
            setIsSpeaking(false);
            try { URL.revokeObjectURL(url); } catch { /* ok */ }
            wsSend({ type: "tts_done" });
        };
        audio.onended = onDone;
        audio.onerror = onDone;

        ms.addEventListener("sourceopen", () => {
            let sb: SourceBuffer;
            try {
                sb = ms.addSourceBuffer(MSE_MIME);
                sourceBufferRef.current = sb;
            } catch {
                // MSE setup failed — fall back to buffered mode for this clip
                usingMSERef.current = false;
                return;
            }

            const appendNext = () => {
                if (sb.updating) return;
                if (pendingChunksRef.current.length > 0) {
                    const chunk = pendingChunksRef.current.shift()!;
                    try { sb.appendBuffer(chunk); } catch { /* ignore */ }
                } else if (audioStreamDoneRef.current) {
                    try {
                        if (ms.readyState === "open") ms.endOfStream();
                    } catch { /* ignore */ }
                }
            };

            sb.addEventListener("updateend", appendNext);

            // Flush any chunks that arrived before sourceopen
            appendNext();
        }, { once: true });

        // Start playback — browser will buffer until enough data arrives
        audio.play().catch(() => {
            // Autoplay blocked or other error — send tts_done so interview continues
            onDone();
        });
    }, [wsSend, stopCurrentAudio]);

    // ── Route an incoming binary chunk to the active audio sink ───────────

    const appendChunk = useCallback((data: ArrayBuffer) => {
        if (usingMSERef.current) {
            const sb = sourceBufferRef.current;
            if (sb && !sb.updating) {
                try { sb.appendBuffer(data); } catch { /* ignore */ }
            } else {
                pendingChunksRef.current.push(data);
            }
        } else {
            audioChunksRef.current.push(new Uint8Array(data));
        }
    }, []);

    // ── Finish the audio stream (called on server_audio_done) ─────────────

    const finishAudioStream = useCallback(() => {
        if (usingMSERef.current) {
            audioStreamDoneRef.current = true;
            const sb = sourceBufferRef.current;
            const ms = mediaSourceRef.current;
            if (sb && !sb.updating && ms?.readyState === "open") {
                try { ms.endOfStream(); } catch { /* ignore */ }
            }
            // tts_done will be sent by audio.onended
        } else {
            // Buffered fallback — play all accumulated chunks at once
            const chunks = audioChunksRef.current.splice(0);
            if (!chunks.length) {
                wsSend({ type: "tts_done" });
                return;
            }
            const totalLen = chunks.reduce((n, c) => n + c.length, 0);
            const merged   = new Uint8Array(totalLen);
            let offset = 0;
            for (const c of chunks) { merged.set(c, offset); offset += c.length; }

            const blob = new Blob([merged], { type: "audio/mpeg" });
            const url  = URL.createObjectURL(blob);

            stopCurrentAudio();
            const audio = new Audio(url);
            audioRef.current = audio;
            setIsSpeaking(true);

            const done = () => {
                setIsSpeaking(false);
                try { URL.revokeObjectURL(url); } catch { /* ok */ }
                wsSend({ type: "tts_done" });
            };
            audio.onended = done;
            audio.onerror = done;
            audio.play().catch(() => done());
        }
    }, [wsSend, stopCurrentAudio]);

    // ── Timer management ───────────────────────────────────────────────────

    const startGlobalTimer = useCallback((duration: number) => {
        sessionDurationRef.current = duration;
        interviewStartRef.current  = Date.now();
        timerRef.current = setInterval(() => {
            const elapsed = (Date.now() - interviewStartRef.current) / 1000;
            setTimeRemaining(Math.max(0, sessionDurationRef.current - Math.floor(elapsed)));
        }, 1000);
    }, []);

    const startAnswerCountdown = useCallback((seconds: number) => {
        setAnswerCountdown(seconds);
        if (countdownRef.current) clearInterval(countdownRef.current);
        const start = Date.now();
        countdownRef.current = setInterval(() => {
            const left = seconds - Math.floor((Date.now() - start) / 1000);
            setAnswerCountdown(Math.max(0, left));
            if (left <= 0 && countdownRef.current) {
                clearInterval(countdownRef.current);
                countdownRef.current = null;
            }
        }, 250);
    }, []);

    const clearCountdown = useCallback(() => {
        if (countdownRef.current) clearInterval(countdownRef.current);
        countdownRef.current = null;
        setAnswerCountdown(null);
    }, []);

    // ── Main message handler ───────────────────────────────────────────────

    const ANSWER_TIMEOUT = 30;

    const handleMessage = useCallback(async (event: MessageEvent) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let msg: Record<string, any>;
        try { msg = JSON.parse(event.data as string); } catch { return; }

        switch (msg.type) {

            case "authenticated":
                break;

            case "ready":
                setTotalQuestions(msg.total_questions);
                setJobTitle(msg.job_title   || "");
                setCompany(msg.company      || "");
                setTimeRemaining(msg.duration || 600);
                setPhase("ready");
                break;

            case "interviewer_message":
                setCurrentText(msg.text || "");
                if (msg.phase === "intro") {
                    setPhase("intro");
                } else if (msg.phase === "asking") {
                    // Repeat/clarify response — AI is speaking, stop recording
                    stopMediaRecorder();
                    clearCountdown();
                    setPhase("asking");
                }
                initAudioStream(); // Always setup audio — TTS chunks are about to arrive
                break;

            case "question":
                setPhase("asking");
                setCurrentQuestion(msg.number);
                setTotalQuestions(msg.total);
                setCurrentCategory(msg.category || "");
                setDifficulty(msg.difficulty   || "");
                setHint(msg.hint               || "");
                setCurrentText(msg.text        || "");
                clearCountdown();
                setLastScore(null);
                initAudioStream(); // prepare for incoming TTS chunks
                break;

            case "server_audio_done":
                finishAudioStream();
                break;

            case "listening":
                setPhase("listening");
                setCurrentText("Listening… speak your answer");
                startAnswerCountdown(msg.timeout || ANSWER_TIMEOUT);
                startMediaRecorder();
                break;

            case "transcript":
                if (msg.text) setCurrentText(msg.text);
                if (msg.is_final) {
                    stopMediaRecorder();
                    clearCountdown();
                }
                break;

            case "evaluating":
                stopMediaRecorder();
                clearCountdown();
                setPhase("evaluating");
                setCurrentText("Evaluating your answer…");
                break;

            case "feedback":
                setPhase("feedback");
                setCurrentText(msg.text || "");
                setLastScore(msg.score  ?? null);
                initAudioStream(); // prepare for incoming TTS chunks
                break;

            case "timeout":
                stopMediaRecorder();
                clearCountdown();
                setPhase("timeout");
                setCurrentText(msg.message || "Time's up! Moving on…");
                initAudioStream(); // prepare for incoming TTS chunks
                break;

            case "generating_report":
                setPhase("generating_report");
                setCurrentText(msg.message || "Analyzing your performance…");
                break;

            case "interview_complete":
                setPhase("complete");
                setReport(msg.report || null);
                setCurrentText("");
                if (timerRef.current) clearInterval(timerRef.current);
                break;

            case "error":
                setPhase("error");
                setError(msg.message || "An error occurred.");
                break;

            default:
                break;
        }
    }, [initAudioStream, finishAudioStream, startMediaRecorder, stopMediaRecorder,
        startAnswerCountdown, clearCountdown]);

    // Keep ref in sync
    useEffect(() => { handleMessageRef.current = handleMessage; }, [handleMessage]);

    // Serial queue processor
    const processQueue = useCallback(async () => {
        if (processingRef.current) return;
        processingRef.current = true;
        while (msgQueueRef.current.length > 0) {
            const event = msgQueueRef.current.shift()!;
            await handleMessageRef.current(event);
        }
        processingRef.current = false;
    }, []);

    // ── Connect ────────────────────────────────────────────────────────────
    // Mic permission is NOT requested here — it's requested in start() when
    // the user explicitly clicks "Start Interview". This keeps the "connecting"
    // phase short (<1s) and shows the Start button immediately.

    const connect = useCallback(() => {
        if (!token || !prepId) return;

        setPhase("connecting");
        setError(null);
        setReport(null);
        setCurrentQuestion(0);
        setLastScore(null);
        audioChunksRef.current   = [];
        msgQueueRef.current      = [];
        processingRef.current    = false;
        stoppingRef.current      = false;
        usingMSERef.current      = false;
        pendingChunksRef.current = [];

        const ws = new WebSocket(getInterviewWsUrl(prepId));
        ws.binaryType = "arraybuffer";
        wsRef.current = ws;

        ws.onopen = () => {
            ws.send(token);
        };

        ws.onmessage = (event: MessageEvent) => {
            if (event.data instanceof ArrayBuffer) {
                appendChunk(event.data);
                return;
            }
            msgQueueRef.current.push(event);
            processQueue();
        };

        ws.onerror = () => {
            setPhase("error");
            setError("Connection failed. Please check your internet and try again.");
        };

        ws.onclose = () => {
            const p = phaseRef.current;
            if (p === "complete" || p === "error" || p === "idle") return;
            if (stoppingRef.current) return;
            setPhase("error");
            setError("Connection lost.");
        };
    }, [token, prepId, processQueue, appendChunk]);

    // ── Start interview ────────────────────────────────────────────────────
    // Requests mic permission here (in response to user gesture) so the browser
    // allows it without an extra prompt.

    const start = useCallback(async () => {
        // Request mic access if not already granted
        if (!streamRef.current) {
            try {
                const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                streamRef.current = stream;
            } catch {
                setPhase("error");
                setError("Microphone access denied. Please allow mic access and try again.");
                return;
            }
        }
        const mime = getBestMimeType();
        wsSend({ type: "start", audio_mime_type: mime });
        startGlobalTimer(sessionDurationRef.current);
    }, [wsSend, startGlobalTimer]);

    // ── Stop / disconnect ──────────────────────────────────────────────────

    const stop = useCallback(() => {
        stoppingRef.current = true;
        stopMediaRecorder();
        stopCurrentAudio();
        audioChunksRef.current = [];
        clearCountdown();
        if (timerRef.current) clearInterval(timerRef.current);
        setPhase("generating_report");
        setCurrentText("Generating your interview report…");
        wsSend({ type: "stop" });
    }, [wsSend, stopMediaRecorder, stopCurrentAudio, clearCountdown]);

    const disconnect = useCallback(() => {
        stoppingRef.current = true;
        stopMediaRecorder();
        stopCurrentAudio();
        clearCountdown();
        if (timerRef.current) clearInterval(timerRef.current);

        wsRef.current?.close();
        wsRef.current = null;

        streamRef.current?.getTracks().forEach(t => t.stop());
        streamRef.current = null;

        setPhase("idle");
    }, [stopMediaRecorder, stopCurrentAudio, clearCountdown]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            wsRef.current?.close();
            streamRef.current?.getTracks().forEach(t => t.stop());
            if (timerRef.current)     clearInterval(timerRef.current);
            if (countdownRef.current) clearInterval(countdownRef.current);
            try { mediaRecorderRef.current?.stop(); } catch { /* cleanup */ }
            try {
                if (audioRef.current) audioRef.current.pause();
                if (mediaSourceRef.current?.readyState === "open") {
                    mediaSourceRef.current.endOfStream();
                }
            } catch { /* cleanup */ }
        };
    }, []);

    return {
        phase,
        currentQuestion,
        totalQuestions,
        currentText,
        currentCategory,
        difficulty,
        hint,
        timeRemaining,
        answerCountdown,
        report,
        error,
        jobTitle,
        company,
        lastScore,
        isSpeaking,
        connect,
        start,
        stop,
        disconnect,
    };
}
