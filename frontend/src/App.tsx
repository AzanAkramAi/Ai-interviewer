/**
 * Demo shell for the interview module.
 *
 * This file (plus main.tsx, index.html, and the config files) is just a runnable
 * harness so the module can be tried end-to-end. To embed the module in a real
 * app, copy `src/interview/` and call configureInterviewApi() with your own
 * baseUrl + token — you do NOT need this file.
 */
import { useState } from "react";
import { configureInterviewApi } from "./interview/api";
import { InterviewPrepPanel } from "./interview/InterviewPrepPanel";

// Configure the module's API client once. The token is read live from
// localStorage so it updates immediately after the demo login.
configureInterviewApi({
  baseUrl: "/api", // proxied to the standalone backend (see vite.config.ts)
  getToken: () => localStorage.getItem("interview_token"),
});

export default function App() {
  const [token, setToken] = useState<string | null>(
    () => localStorage.getItem("interview_token"),
  );
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // DEMO ONLY — asks the standalone backend to mint a dev JWT.
  const login = async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch("/api/dev/login", { method: "POST" });
      if (!res.ok) throw new Error(`Login failed (${res.status})`);
      const data = await res.json();
      localStorage.setItem("interview_token", data.token);
      setToken(data.token);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Login failed — is the backend running on :8090?");
    } finally {
      setLoading(false);
    }
  };

  const logout = () => {
    localStorage.removeItem("interview_token");
    setToken(null);
  };

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <header className="flex items-center justify-between px-6 py-3 border-b bg-white sticky top-0 z-10">
        <h1 className="font-bold">AI Interview Module — Demo</h1>
        {token ? (
          <button onClick={logout} className="text-sm px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200">
            Sign out
          </button>
        ) : (
          <button
            onClick={login}
            disabled={loading}
            className="text-sm px-3 py-1.5 rounded-lg bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-60"
          >
            {loading ? "Signing in…" : "Get demo token"}
          </button>
        )}
      </header>

      {err && <p className="text-red-500 text-sm px-6 py-2">{err}</p>}

      {token ? (
        <InterviewPrepPanel />
      ) : (
        <div className="p-16 text-center text-gray-500">
          Click <span className="font-semibold">"Get demo token"</span> to start.
          <br />
          The standalone backend mints a dev JWT so you can try the full flow.
        </div>
      )}
    </div>
  );
}
