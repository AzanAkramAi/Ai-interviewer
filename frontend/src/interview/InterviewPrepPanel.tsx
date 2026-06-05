/**
 * InterviewPrepPanel — a lean, self-contained reference UI that wires the whole
 * module together: feed context → generate → render → launch voice/video.
 *
 * It deliberately avoids any design-system dependency (no shadcn) so it drops
 * into any React app. Tailwind classes are used for styling but it renders fine
 * without Tailwind (just unstyled). Restyle freely — the logic is the value.
 *
 * Usage:
 *   import { configureInterviewApi } from "./interview/api";
 *   import { InterviewPrepPanel } from "./interview/InterviewPrepPanel";
 *   configureInterviewApi({ baseUrl: "/api", getToken: () => token });
 *   <InterviewPrepPanel />                 // shows the create form
 *   <InterviewPrepPanel prepId="..." />    // loads an existing prep
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
    createInterviewPrep,
    getInterviewPrep,
    type InterviewPrep,
} from "./api";
import { VoiceInterviewView } from "./VoiceInterviewView";
import { TavusInterviewView } from "./TavusInterviewView";
import { AnamInterviewView } from "./AnamInterviewView";
import { AnamSetupDialog } from "./AnamSetupDialog";

interface Props {
    /** Load an existing prep instead of showing the create form. */
    prepId?: string;
}

type View = "form" | "loading" | "ready" | "error";

const TABS = [
    ["technical_questions", "Technical"],
    ["behavioral_questions", "Behavioral"],
    ["situational_questions", "Situational"],
    ["cultural_questions", "Cultural"],
    ["system_design_questions", "System Design"],
    ["coding_challenges", "Coding"],
    ["questions_to_ask", "Ask Them"],
    ["tips", "Tips"],
] as const;

export function InterviewPrepPanel({ prepId: initialPrepId }: Props) {
    const [view, setView] = useState<View>(initialPrepId ? "loading" : "form");
    const [prep, setPrep] = useState<InterviewPrep | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<string>("technical_questions");
    const [voiceOpen, setVoiceOpen] = useState(false);
    const [tavusOpen, setTavusOpen] = useState(false);
    const [anamOpen, setAnamOpen] = useState(false);
    const [anamPickerOpen, setAnamPickerOpen] = useState(false);
    const [anamSel, setAnamSel] = useState<{ avatarId?: string; voiceId?: string }>({});

    // Form fields
    const [jobTitle, setJobTitle] = useState("");
    const [company, setCompany] = useState("");
    const [jobDescription, setJobDescription] = useState("");
    const [candidateSummary, setCandidateSummary] = useState("");

    const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const stopPolling = useCallback(() => {
        if (pollRef.current) clearInterval(pollRef.current);
        pollRef.current = null;
    }, []);

    const poll = useCallback((id: string) => {
        stopPolling();
        let attempts = 0;
        pollRef.current = setInterval(async () => {
            attempts += 1;
            try {
                const p = await getInterviewPrep(id);
                if (p.status === "completed") {
                    stopPolling();
                    setPrep(p);
                    setView("ready");
                } else if (p.status === "failed" || attempts > 120) {
                    stopPolling();
                    setError("Generation failed or timed out. Please try again.");
                    setView("error");
                }
            } catch (e) {
                stopPolling();
                setError(e instanceof Error ? e.message : "Failed to load prep");
                setView("error");
            }
        }, 2500);
    }, [stopPolling]);

    // Load an existing prep on mount if a prepId was passed
    useEffect(() => {
        if (!initialPrepId) return;
        getInterviewPrep(initialPrepId)
            .then((p) => {
                setPrep(p);
                if (p.status === "completed") setView("ready");
                else if (p.status === "generating") poll(initialPrepId);
                else { setError("This prep failed to generate."); setView("error"); }
            })
            .catch((e) => {
                setError(e instanceof Error ? e.message : "Failed to load prep");
                setView("error");
            });
        return stopPolling;
    }, [initialPrepId, poll, stopPolling]);

    const handleCreate = useCallback(async () => {
        if (!jobTitle.trim() || !company.trim()) {
            setError("Job title and company are required.");
            return;
        }
        setError(null);
        setView("loading");
        try {
            const created = await createInterviewPrep({
                job_title: jobTitle.trim(),
                company: company.trim(),
                job_description: jobDescription.trim(),
                candidate_summary: candidateSummary.trim() || undefined,
            });
            setPrep(created);
            poll(created.id);
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to start generation");
            setView("error");
        }
    }, [jobTitle, company, jobDescription, candidateSummary, poll]);

    // ── Render: create form ────────────────────────────────────────────────
    if (view === "form") {
        return (
            <div className="max-w-xl mx-auto p-6 space-y-4">
                <h2 className="text-xl font-bold">Prepare for an interview</h2>
                <input className="w-full border rounded-lg px-3 py-2" placeholder="Job title *"
                    value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} />
                <input className="w-full border rounded-lg px-3 py-2" placeholder="Company *"
                    value={company} onChange={(e) => setCompany(e.target.value)} />
                <textarea className="w-full border rounded-lg px-3 py-2 h-28" placeholder="Job description (recommended)"
                    value={jobDescription} onChange={(e) => setJobDescription(e.target.value)} />
                <textarea className="w-full border rounded-lg px-3 py-2 h-20" placeholder="Your background / CV summary (optional — personalises answers)"
                    value={candidateSummary} onChange={(e) => setCandidateSummary(e.target.value)} />
                {error && <p className="text-red-500 text-sm">{error}</p>}
                <button onClick={handleCreate}
                    className="px-5 py-2.5 rounded-xl bg-violet-600 text-white font-semibold hover:bg-violet-700">
                    Generate interview prep
                </button>
            </div>
        );
    }

    // ── Render: generating ─────────────────────────────────────────────────
    if (view === "loading") {
        return (
            <div className="flex flex-col items-center justify-center gap-3 p-16 text-center">
                <div className="w-10 h-10 border-4 border-violet-300 border-t-violet-600 rounded-full animate-spin" />
                <p className="font-semibold">Generating your interview prep…</p>
                <p className="text-sm text-gray-500">This takes 10–60 seconds.</p>
            </div>
        );
    }

    // ── Render: error ──────────────────────────────────────────────────────
    if (view === "error") {
        return (
            <div className="max-w-xl mx-auto p-6 text-center space-y-3">
                <p className="text-red-500">{error}</p>
                <button onClick={() => { setError(null); setView("form"); }}
                    className="px-4 py-2 rounded-xl bg-gray-200 font-semibold">Back</button>
            </div>
        );
    }

    // ── Render: ready ──────────────────────────────────────────────────────
    if (!prep) return null;
    const list = (prep[activeTab as keyof InterviewPrep] as any[]) || [];

    return (
        <div className="max-w-3xl mx-auto p-6">
            {/* Header + launch buttons */}
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div>
                    <h2 className="text-xl font-bold">{prep.job_title} <span className="text-gray-400">at</span> {prep.company}</h2>
                    <p className="text-sm text-gray-500">Interview prep ready</p>
                </div>
                <div className="flex gap-2">
                    <button onClick={() => setVoiceOpen(true)}
                        className="px-4 py-2 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700">
                        🎙️ Voice interview
                    </button>
                    <button onClick={() => setTavusOpen(true)}
                        className="px-4 py-2 rounded-xl bg-violet-600 text-white font-semibold hover:bg-violet-700">
                        🎥 Video (Tavus)
                    </button>
                    <button onClick={() => setAnamPickerOpen(true)}
                        className="px-4 py-2 rounded-xl bg-fuchsia-600 text-white font-semibold hover:bg-fuchsia-700">
                        ✨ Video (Anam)
                    </button>
                </div>
            </div>

            {/* Tabs */}
            <div className="flex flex-wrap gap-1.5 mb-4 border-b pb-2">
                {TABS.map(([key, label]) => {
                    const count = ((prep[key as keyof InterviewPrep] as any[]) || []).length;
                    if (!count) return null;
                    return (
                        <button key={key} onClick={() => setActiveTab(key)}
                            className={`px-3 py-1.5 rounded-lg text-sm font-medium ${
                                activeTab === key ? "bg-violet-600 text-white" : "bg-gray-100 text-gray-700"
                            }`}>
                            {label} <span className="opacity-60">{count}</span>
                        </button>
                    );
                })}
            </div>

            {/* Active list (generic question renderer) */}
            <div className="space-y-3">
                {list.map((item, i) => (
                    <div key={i} className="border rounded-xl p-4">
                        <p className="font-semibold">{item.question || item.problem || item}</p>
                        {item.difficulty && (
                            <span className="inline-block text-xs px-2 py-0.5 rounded-full bg-gray-100 mt-1">{item.difficulty}</span>
                        )}
                        {(item.answer || item.approach || item.optimal_solution || item.what_they_want) && (
                            <p className="text-sm text-gray-600 mt-2 whitespace-pre-wrap">
                                {item.answer || item.approach || item.optimal_solution || item.what_they_want}
                            </p>
                        )}
                        {item.hint && <p className="text-xs text-gray-400 mt-1">Hint: {item.hint}</p>}
                    </div>
                ))}
                {list.length === 0 && <p className="text-gray-400 text-sm">Nothing in this section.</p>}
            </div>

            {/* Overlays */}
            {voiceOpen && <VoiceInterviewView prepId={prep.id} onClose={() => setVoiceOpen(false)} />}
            {tavusOpen && <TavusInterviewView prepId={prep.id} onClose={() => setTavusOpen(false)} />}
            {anamPickerOpen && (
                <AnamSetupDialog
                    onClose={() => setAnamPickerOpen(false)}
                    onStart={(avatarId, voiceId) => {
                        setAnamSel({ avatarId, voiceId });
                        setAnamPickerOpen(false);
                        setAnamOpen(true);
                    }}
                />
            )}
            {anamOpen && (
                <AnamInterviewView
                    prepId={prep.id}
                    avatarId={anamSel.avatarId}
                    voiceId={anamSel.voiceId}
                    onClose={() => setAnamOpen(false)}
                />
            )}
        </div>
    );
}

export default InterviewPrepPanel;
