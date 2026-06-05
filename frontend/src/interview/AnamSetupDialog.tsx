/**
 * AnamSetupDialog — lets the candidate pick the interviewer avatar + voice
 * before launching an Anam video interview. Lists the catalogue via the backend
 * proxy (GET /interview/anam/avatars · /anam/voices) so the API key stays
 * server-side. Falls back to a "start with default" path if listing fails
 * (e.g. ANAM_API_KEY not set yet).
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X, Loader2, AlertTriangle, Sparkles } from "lucide-react";
import {
    listAnamAvatars,
    listAnamVoices,
    type AnamAvatar,
    type AnamVoice,
} from "./api";

interface Props {
    /** Launch the interview. Omitted ids → backend uses its configured defaults. */
    onStart: (avatarId?: string, voiceId?: string) => void;
    onClose: () => void;
}

export function AnamSetupDialog({ onStart, onClose }: Props) {
    const [loading, setLoading] = useState(true);
    const [error, setError]     = useState<string | null>(null);
    const [avatars, setAvatars] = useState<AnamAvatar[]>([]);
    const [voices, setVoices]   = useState<AnamVoice[]>([]);
    const [avatarId, setAvatarId] = useState("");
    const [voiceId, setVoiceId]   = useState("");

    useEffect(() => {
        let cancelled = false;
        Promise.all([listAnamAvatars(), listAnamVoices()])
            .then(([a, v]) => {
                if (cancelled) return;
                setAvatars(a.avatars);
                setVoices(v.voices);
                if (a.avatars[0]) setAvatarId(a.avatars[0].id);
                if (v.voices[0]) setVoiceId(v.voices[0].id);
                setLoading(false);
            })
            .catch((e) => {
                if (cancelled) return;
                setError(e instanceof Error ? e.message : "Couldn't load avatars/voices");
                setLoading(false);
            });
        return () => { cancelled = true; };
    }, []);

    return createPortal(
        <div
            className="fixed inset-0 z-[190] bg-black/60 flex items-center justify-center p-4"
            onClick={onClose}
        >
            <div
                className="bg-white rounded-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden flex flex-col shadow-2xl"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between px-5 py-3 border-b">
                    <h3 className="font-bold flex items-center gap-2">
                        <Sparkles size={18} className="text-fuchsia-600" />
                        Choose your interviewer
                    </h3>
                    <button onClick={onClose}
                        className="w-8 h-8 rounded-full hover:bg-gray-100 flex items-center justify-center">
                        <X size={16} />
                    </button>
                </div>

                {/* Body */}
                <div className="p-5 overflow-y-auto">
                    {loading && (
                        <div className="flex flex-col items-center justify-center gap-2 py-12 text-gray-500">
                            <Loader2 className="animate-spin" /> Loading avatars…
                        </div>
                    )}

                    {error && !loading && (
                        <div className="flex flex-col items-center gap-3 py-8 text-center">
                            <AlertTriangle className="text-amber-500" />
                            <p className="text-sm text-gray-600">{error}</p>
                            <p className="text-xs text-gray-400 max-w-sm">
                                Set <code>ANAM_API_KEY</code> on the backend to list avatars,
                                or start with the configured default avatar.
                            </p>
                            <button onClick={() => onStart()}
                                className="px-4 py-2 rounded-xl bg-fuchsia-600 text-white font-semibold hover:bg-fuchsia-700">
                                Start with default
                            </button>
                        </div>
                    )}

                    {!loading && !error && (
                        <>
                            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Avatar</p>
                            <div className="grid grid-cols-3 sm:grid-cols-4 gap-3 mb-5">
                                {avatars.map((a) => (
                                    <button key={a.id} onClick={() => setAvatarId(a.id)}
                                        className={`rounded-xl border-2 overflow-hidden text-left transition ${
                                            avatarId === a.id
                                                ? "border-fuchsia-600 ring-2 ring-fuchsia-200"
                                                : "border-transparent hover:border-gray-200"
                                        }`}>
                                        {a.imageUrl
                                            ? <img src={a.imageUrl} alt={a.displayName} className="w-full h-24 object-cover bg-gray-100" />
                                            : <div className="w-full h-24 bg-gradient-to-br from-fuchsia-200 to-violet-200" />}
                                        <p className="text-xs font-medium px-2 py-1 truncate">{a.displayName}</p>
                                    </button>
                                ))}
                                {avatars.length === 0 && (
                                    <p className="text-sm text-gray-400 col-span-full">No avatars returned.</p>
                                )}
                            </div>

                            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Voice</p>
                            <select value={voiceId} onChange={(e) => setVoiceId(e.target.value)}
                                className="w-full border rounded-lg px-3 py-2">
                                {voices.map((v) => (
                                    <option key={v.id} value={v.id}>
                                        {v.displayName}
                                        {v.gender ? ` · ${v.gender}` : ""}
                                        {v.country ? ` · ${v.country}` : ""}
                                    </option>
                                ))}
                            </select>
                        </>
                    )}
                </div>

                {/* Footer */}
                {!loading && !error && (
                    <div className="px-5 py-3 border-t flex justify-end gap-2">
                        <button onClick={onClose}
                            className="px-4 py-2 rounded-xl bg-gray-100 font-semibold hover:bg-gray-200">
                            Cancel
                        </button>
                        <button onClick={() => onStart(avatarId || undefined, voiceId || undefined)}
                            className="px-5 py-2 rounded-xl bg-fuchsia-600 text-white font-semibold hover:bg-fuchsia-700">
                            Start interview
                        </button>
                    </div>
                )}
            </div>
        </div>,
        document.body
    );
}

export default AnamSetupDialog;
