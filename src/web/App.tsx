import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Download,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Home,
  Loader2,
  Play,
  RefreshCw,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { NavLink, Route, Routes } from "react-router-dom";

type ReportFile = {
  id: string;
  label: string;
  path: string;
  contentType: string;
  exists: boolean;
  size: number;
  updatedAt: string;
  downloadUrl: string;
};

type ReportStatus = {
  running: boolean;
  currentJobId: string;
  generatedAt: string;
  checkedAt: string;
  lastGeneratedAt: string;
  meta: {
    reportDate: string;
    total: string;
    program: string;
  };
  files: ReportFile[];
  config: {
    programUid: string;
    stageUid: string;
    sourceCsv: string;
    timezone: string;
  };
};

type GenerateResponse = {
  ok: boolean;
  jobId?: string;
  httpStatus?: number;
  exitCode?: number;
  startedAt?: string;
  finishedAt?: string;
  stdout?: string;
  stderr?: string;
  status?: ReportStatus;
  message?: string;
};

type JobEventPayload = {
  timestamp?: string;
  step?: string;
  stream?: "stdout" | "stderr";
  text?: string;
  command?: string;
  message?: string;
  exitCode?: number | null;
  status?: ReportStatus;
};

const fileIcons: Record<string, typeof FileText> = {
  docx: FileArchive,
  doc: FileText,
  md: FileText,
  csv: FileSpreadsheet,
  "source-csv": FileSpreadsheet,
};

const monthsFr = [
  "janvier",
  "fevrier",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "aout",
  "septembre",
  "octobre",
  "novembre",
  "decembre",
];

function todayInputValue(): string {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function reportDateFromInput(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return "";

  const year = match[1];
  const month = Number(match[2]);
  const day = match[3];
  return `${day} ${monthsFr[month - 1] ?? ""} ${year}`.trim();
}

function formatBytes(value: number): string {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatDateTime(value: string): string {
  if (!value) return "-";
  return new Intl.DateTimeFormat("fr-CD", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

async function fetchStatus(): Promise<ReportStatus> {
  const response = await fetch("/api/report/status", { cache: "no-store" });
  if (!response.ok) throw new Error(`Status API ${response.status}`);
  return (await response.json()) as ReportStatus;
}

async function generateReport(reportDate: string): Promise<GenerateResponse> {
  const response = await fetch("/api/report/generate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ reportDate: reportDate.trim() || undefined }),
    cache: "no-store",
  });
  const payload = (await response.json()) as GenerateResponse;
  payload.httpStatus = response.status;
  if (!response.ok && !(response.status === 409 && payload.jobId)) {
    throw new Error(payload.message || payload.stderr || `Generation echouee (${response.status})`);
  }
  return payload;
}

function readJobEvent(event: MessageEvent): JobEventPayload {
  try {
    return JSON.parse(event.data) as JobEventPayload;
  } catch {
    return { text: event.data };
  }
}

function Shell() {
  return (
    <div className="min-h-screen bg-slate-100 text-slate-950">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="grid size-10 place-items-center rounded-md bg-emerald-600 text-white">
              <ShieldCheck size={22} aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-semibold uppercase tracking-wide text-emerald-700">DHIS2 Tracker</p>
              <h1 className="text-xl font-semibold text-slate-950">Report Hub MVE</h1>
            </div>
          </div>
          <nav className="flex items-center gap-2">
            <NavLink
              to="/"
              className={({ isActive }) =>
                `inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium ${
                  isActive ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100 hover:text-slate-950"
                }`
              }
            >
              <Home size={16} aria-hidden="true" />
              Rapport
            </NavLink>
            <NavLink
              to="/settings"
              className={({ isActive }) =>
                `inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium ${
                  isActive ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100 hover:text-slate-950"
                }`
              }
            >
              <Settings size={16} aria-hidden="true" />
              Configuration
            </NavLink>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-5 py-6">
        <Routes>
          <Route path="/" element={<ReportPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
      </main>
    </div>
  );
}

function ReportPage() {
  const [status, setStatus] = useState<ReportStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [useAutoDate, setUseAutoDate] = useState(true);
  const [selectedDate, setSelectedDate] = useState(todayInputValue());
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [logs, setLogs] = useState("");
  const logsRef = useRef<HTMLPreElement | null>(null);

  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      setStatus(await fetchStatus());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    if (!logsRef.current) return;
    logsRef.current.scrollTop = logsRef.current.scrollHeight;
  }, [logs]);

  const availableFiles = useMemo(() => status?.files.filter((file) => file.exists) ?? [], [status]);
  const busy = generating || Boolean(status?.running);

  const onGenerate = async () => {
    setGenerating(true);
    setError("");
    setMessage("");
    setLogs("");
    try {
      const effectiveReportDate = useAutoDate ? "" : reportDateFromInput(selectedDate);
      const result = await generateReport(effectiveReportDate);
      if (result.status) setStatus(result.status);

      if (result.jobId) {
        setMessage(result.httpStatus === 409 ? "Generation deja en cours, connexion au flux..." : "Generation demarree.");
        await streamGeneration(result.jobId);
        return;
      }

      const legacyLogs = [
        "Mode sans SSE: le serveur API local n'a pas retourne de jobId. Redemarre `npm run web:api` pour activer le flux en temps reel.",
        result.stdout,
        result.stderr,
      ]
        .filter(Boolean)
        .join("\n");

      setLogs(legacyLogs);
      setStatus(await fetchStatus());
      setMessage(result.message || "Rapport genere avec succes.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setGenerating(false);
    }
  };

  const streamGeneration = (jobId: string): Promise<void> =>
    new Promise((resolveStream, rejectStream) => {
      const source = new EventSource(`/api/report/events/${encodeURIComponent(jobId)}`);
      let completed = false;

      const appendLine = (line: string) => {
        setLogs((current) => `${current}${current && !current.endsWith("\n") ? "\n" : ""}${line}\n`);
      };

      source.addEventListener("start", (event) => {
        const data = readJobEvent(event as MessageEvent);
        appendLine(`== ${data.message || "Generation demarree."}`);
      });

      source.addEventListener("step", (event) => {
        const data = readJobEvent(event as MessageEvent);
        appendLine(`\n## ${data.message || data.step || "Etape en cours"}`);
      });

      source.addEventListener("command", (event) => {
        const data = readJobEvent(event as MessageEvent);
        appendLine(`$ ${data.command || ""}`);
      });

      source.addEventListener("command-close", (event) => {
        const data = readJobEvent(event as MessageEvent);
        appendLine(`-- ${data.step || "commande"} terminee avec code ${data.exitCode ?? "-"}`);
      });

      source.addEventListener("log", (event) => {
        const data = readJobEvent(event as MessageEvent);
        const text = data.text || "";
        setLogs((current) => `${current}${text}`);
      });

      source.addEventListener("done", (event) => {
        const data = readJobEvent(event as MessageEvent);
        completed = true;
        source.close();
        if (data.status) setStatus(data.status);
        setMessage(data.message || "Rapport genere avec succes.");
        appendLine(`\n== ${data.message || "Rapport genere avec succes."}`);
        resolveStream();
      });

      source.addEventListener("failed", (event) => {
        const data = readJobEvent(event as MessageEvent);
        if (data.message) {
          completed = true;
          source.close();
          if (data.status) setStatus(data.status);
          setError(data.message);
          appendLine(`\n!! ${data.message}`);
          rejectStream(new Error(data.message));
        }
      });

      source.onerror = () => {
        if (completed) return;
        source.close();
        rejectStream(new Error("Connexion SSE interrompue."));
      };
    });

  return (
    <div className="space-y-6">
      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Date du rapport"
          value={status?.meta.reportDate || "-"}
          icon={Clock3}
          tone="blue"
        />
        <MetricCard
          label="Derniere generation"
          value={formatDateTime(status?.lastGeneratedAt || "")}
          icon={RefreshCw}
          tone="slate"
        />
        <MetricCard
          label="Suppressions"
          value={status?.meta.total || "-"}
          icon={FileText}
          tone="emerald"
        />
        <MetricCard
          label="Fichiers disponibles"
          value={String(availableFiles.length)}
          icon={Download}
          tone="amber"
        />
      </section>

      <section className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(280px,360px)] lg:items-start">
        <div className="min-w-0 rounded-md border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-slate-950">Generation du rapport MVE</h2>
              <p className="mt-1 text-sm text-slate-600">
                Source: <span className="font-medium text-slate-900">{status?.config.sourceCsv || "-"}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              disabled={loading || busy}
            >
              <RefreshCw size={16} className={loading ? "animate-spin" : ""} aria-hidden="true" />
              Actualiser
            </button>
          </div>

          <div className="mt-5">
            <span className="text-sm font-medium text-slate-700">Date officielle</span>
            <div className="mt-2 grid items-center gap-3 md:grid-cols-[auto_minmax(190px,1fr)_auto]">
              <div className="inline-flex h-11 w-full rounded-md border border-slate-300 bg-white p-1 md:w-auto">
                <button
                  type="button"
                  onClick={() => setUseAutoDate(true)}
                  className={`min-w-20 flex-1 rounded px-3 text-sm font-semibold md:flex-none ${
                    useAutoDate ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  Auto
                </button>
                <button
                  type="button"
                  onClick={() => setUseAutoDate(false)}
                  className={`min-w-20 flex-1 rounded px-3 text-sm font-semibold md:flex-none ${
                    !useAutoDate ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  Choisir
                </button>
              </div>
              <input
                type="date"
                value={selectedDate}
                onChange={(event) => setSelectedDate(event.target.value)}
                disabled={useAutoDate}
                className="h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-950 outline-none ring-emerald-500 focus:ring-2 disabled:bg-slate-100 disabled:text-slate-500"
              />
              <button
                type="button"
                onClick={() => void onGenerate()}
                disabled={busy}
                className="inline-flex h-11 w-full min-w-44 items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-emerald-400 md:w-auto"
              >
                {busy ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
                {busy ? "Generation..." : "Generer le rapport"}
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              {useAutoDate ? "La date du jour sera appliquee par le serveur." : reportDateFromInput(selectedDate)}
            </p>
          </div>

          <StatusMessage message={message} error={error} />

          {logs ? (
            <div className="mt-5 min-w-0 overflow-hidden rounded-md border border-slate-800 bg-slate-950">
              <pre
                ref={logsRef}
                className="max-h-[min(46vh,420px)] min-h-36 w-full overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-5 text-slate-100"
              >
                {logs}
              </pre>
            </div>
          ) : null}
        </div>

        <div className="min-w-0 self-start rounded-md border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-950">Etat actuel</h2>
          <dl className="mt-4 space-y-3 text-sm">
            <InfoRow label="Programme" value={status?.meta.program || "-"} />
            <InfoRow label="Generation" value={formatDateTime(status?.lastGeneratedAt || "")} />
            <InfoRow label="Synchronisation" value={formatDateTime(status?.checkedAt || status?.generatedAt || "")} />
            <InfoRow label="Timezone" value={status?.config.timezone || "-"} />
          </dl>
        </div>
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-slate-950">Telechargements</h2>
          <span className="text-sm text-slate-500">{availableFiles.length} fichier(s)</span>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {(status?.files ?? []).map((file) => (
            <DownloadCard key={file.id} file={file} />
          ))}
        </div>
      </section>
    </div>
  );
}

function MetricCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  icon: typeof FileText;
  tone: "blue" | "emerald" | "amber" | "slate";
}) {
  const tones = {
    blue: "bg-sky-50 text-sky-700 border-sky-200",
    emerald: "bg-emerald-50 text-emerald-700 border-emerald-200",
    amber: "bg-amber-50 text-amber-700 border-amber-200",
    slate: "bg-slate-100 text-slate-700 border-slate-200",
  };

  return (
    <div className="rounded-md border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-slate-600">{label}</p>
        <div className={`grid size-9 place-items-center rounded-md border ${tones[tone]}`}>
          <Icon size={18} aria-hidden="true" />
        </div>
      </div>
      <p className="mt-3 truncate text-2xl font-semibold text-slate-950">{value}</p>
    </div>
  );
}

function StatusMessage({ message, error }: { message: string; error: string }) {
  if (!message && !error) return null;

  return (
    <div
      className={`mt-5 flex items-start gap-2 rounded-md border p-3 text-sm ${
        error ? "border-red-200 bg-red-50 text-red-800" : "border-emerald-200 bg-emerald-50 text-emerald-800"
      }`}
    >
      {error ? <AlertCircle size={18} aria-hidden="true" /> : <CheckCircle2 size={18} aria-hidden="true" />}
      <span>{error || message}</span>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[110px_1fr] gap-3 border-b border-slate-100 pb-3 last:border-b-0">
      <dt className="text-slate-500">{label}</dt>
      <dd className="break-words font-medium text-slate-900">{value}</dd>
    </div>
  );
}

function DownloadCard({ file }: { file: ReportFile }) {
  const Icon = fileIcons[file.id] ?? FileText;

  return (
    <div className={`rounded-md border bg-white p-4 shadow-sm ${file.exists ? "border-slate-200" : "border-slate-200 opacity-60"}`}>
      <div className="flex items-start gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-700">
          <Icon size={20} aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-slate-950">{file.label}</h3>
          <p className="mt-1 truncate text-xs text-slate-500">{file.path}</p>
          <p className="mt-2 text-xs text-slate-500">
            {file.exists ? `${formatBytes(file.size)} · ${formatDateTime(file.updatedAt)}` : "Non disponible"}
          </p>
        </div>
      </div>
      <a
        href={file.exists ? file.downloadUrl : undefined}
        aria-disabled={!file.exists}
        className={`mt-4 inline-flex h-9 w-full items-center justify-center gap-2 rounded-md text-sm font-semibold ${
          file.exists
            ? "bg-slate-900 text-white hover:bg-slate-800"
            : "pointer-events-none bg-slate-200 text-slate-500"
        }`}
      >
        <Download size={16} aria-hidden="true" />
        Telecharger
      </a>
    </div>
  );
}

function SettingsPage() {
  const [status, setStatus] = useState<ReportStatus | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchStatus()
      .then(setStatus)
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, []);

  return (
    <div className="space-y-5">
      <div className="rounded-md border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-950">Configuration runtime</h2>
        <dl className="mt-4 grid gap-3 text-sm md:grid-cols-2">
          <InfoRow label="Programme" value={status?.config.programUid || "-"} />
          <InfoRow label="Stage" value={status?.config.stageUid || "-"} />
          <InfoRow label="CSV source" value={status?.config.sourceCsv || "-"} />
          <InfoRow label="Timezone" value={status?.config.timezone || "-"} />
        </dl>
      </div>

      <div className="rounded-md border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-950">Fichiers suivis</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-4 font-medium">Fichier</th>
                <th className="py-2 pr-4 font-medium">Etat</th>
                <th className="py-2 pr-4 font-medium">Taille</th>
                <th className="py-2 pr-4 font-medium">Mise a jour</th>
              </tr>
            </thead>
            <tbody>
              {(status?.files ?? []).map((file) => (
                <tr key={file.id} className="border-b border-slate-100 last:border-b-0">
                  <td className="py-3 pr-4 font-medium text-slate-900">{file.path}</td>
                  <td className="py-3 pr-4">{file.exists ? "Disponible" : "Absent"}</td>
                  <td className="py-3 pr-4">{formatBytes(file.size)}</td>
                  <td className="py-3 pr-4">{formatDateTime(file.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <StatusMessage message="" error={error} />
      </div>
    </div>
  );
}

export default function App() {
  return <Shell />;
}
