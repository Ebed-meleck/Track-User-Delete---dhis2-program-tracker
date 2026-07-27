import { spawn } from "node:child_process";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, normalize, relative, resolve } from "node:path";
import { loadDotEnv } from "./dhis2.ts";

loadDotEnv();

const rootDir = process.cwd();
const distDir = resolve(rootDir, "dist");
const port = Number(process.env.WEB_PORT || 8787);
const host = process.env.WEB_HOST || "127.0.0.1";

type ReportFile = {
  id: string;
  label: string;
  path: string;
  contentType: string;
};

type ReportFileInfo = ReportFile & {
  exists: boolean;
  size: number;
  updatedAt: string;
  downloadUrl: string;
};

const reportFiles: ReportFile[] = [
  {
    id: "docx",
    label: "Rapport Word DOCX",
    path: "reports/rapport-investigation-mve.docx",
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  {
    id: "doc",
    label: "Rapport Word source",
    path: "reports/rapport-investigation-mve.doc",
    contentType: "application/msword",
  },
  {
    id: "md",
    label: "Rapport Markdown",
    path: "reports/rapport-investigation-mve.md",
    contentType: "text/markdown; charset=utf-8",
  },
  {
    id: "csv",
    label: "CSV enrichi",
    path: "reports/mve-deleted-tracker-objects-enriched.csv",
    contentType: "text/csv; charset=utf-8",
  },
  {
    id: "source-csv",
    label: "CSV source",
    path: "reports/mve-deleted-tracker-objects.csv",
    contentType: "text/csv; charset=utf-8",
  },
];

let generationRunning = false;

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload, null, 2));
}

function sendText(response: ServerResponse, statusCode: number, text: string): void {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
  });
  response.end(text);
}

function fileInfo(file: ReportFile): ReportFileInfo {
  const absolutePath = resolve(rootDir, file.path);
  if (!existsSync(absolutePath)) {
    return {
      ...file,
      exists: false,
      size: 0,
      updatedAt: "",
      downloadUrl: `/api/report/download/${file.id}`,
    };
  }

  const stats = statSync(absolutePath);
  return {
    ...file,
    exists: true,
    size: stats.size,
    updatedAt: stats.mtime.toISOString(),
    downloadUrl: `/api/report/download/${file.id}`,
  };
}

function parseReportMeta(): { reportDate: string; total: string; program: string } {
  const markdownPath = resolve(rootDir, "reports/rapport-investigation-mve.md");
  if (!existsSync(markdownPath)) return { reportDate: "", total: "", program: "" };

  const content = readFileSync(markdownPath, "utf8");
  const reportDate = /^Date du rapport:\s*(.+)$/m.exec(content)?.[1]?.trim() ?? "";
  const program = /^Programme:\s*(.+)$/m.exec(content)?.[1]?.trim() ?? "";
  const total = /^\|\s*Total\s*\|\s*(\d+)\s*\|$/m.exec(content)?.[1]?.trim() ?? "";

  return { reportDate, total, program };
}

function reportStatus() {
  const files = reportFiles.map(fileInfo);
  const generatedFiles = files.filter((file) => file.id !== "source-csv" && file.updatedAt);
  const lastGeneratedAt = generatedFiles
    .map((file) => file.updatedAt)
    .sort()
    .at(-1) ?? "";
  const checkedAt = new Date().toISOString();

  return {
    running: generationRunning,
    checkedAt,
    generatedAt: lastGeneratedAt || checkedAt,
    lastGeneratedAt,
    meta: parseReportMeta(),
    files,
    config: {
      programUid: process.env.EBOLA_PROGRAM_UID || "",
      stageUid: process.env.EBOLA_PROGRAM_STAGE_UID || "",
      sourceCsv: "reports/mve-deleted-tracker-objects.csv",
      timezone: process.env.REPORT_TIME_ZONE || "Africa/Kinshasa",
    },
  };
}

function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("error", rejectBody);
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolveBody({});

      try {
        resolveBody(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        rejectBody(new Error("JSON invalide."));
      }
    });
  });
}

async function generateReport(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (generationRunning) {
    sendJson(response, 409, { ok: false, message: "Une generation est deja en cours." });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readBody(request);
  } catch (error) {
    sendJson(response, 400, { ok: false, message: error instanceof Error ? error.message : String(error) });
    return;
  }

  const reportDate = typeof body.reportDate === "string" ? body.reportDate.trim() : "";
  const npmArgs = ["run", "report:mve"];
  if (reportDate) npmArgs.push("--", `--report-date=${reportDate}`);

  generationRunning = true;
  const startedAt = new Date().toISOString();
  const child = spawn("npm", npmArgs, {
    cwd: rootDir,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";

  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  child.on("error", (error) => {
    generationRunning = false;
    sendJson(response, 500, {
      ok: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      message: error.message,
      stdout,
      stderr,
      status: reportStatus(),
    });
  });

  child.on("close", (code) => {
    generationRunning = false;
    sendJson(response, code === 0 ? 200 : 500, {
      ok: code === 0,
      exitCode: code,
      startedAt,
      finishedAt: new Date().toISOString(),
      stdout,
      stderr,
      status: reportStatus(),
    });
  });
}

function serveDownload(response: ServerResponse, id: string): void {
  const file = reportFiles.find((item) => item.id === id);
  if (!file) {
    sendJson(response, 404, { ok: false, message: "Fichier inconnu." });
    return;
  }

  const absolutePath = resolve(rootDir, file.path);
  if (!existsSync(absolutePath)) {
    sendJson(response, 404, { ok: false, message: "Fichier non genere." });
    return;
  }

  const stats = statSync(absolutePath);
  response.writeHead(200, {
    "Content-Type": file.contentType,
    "Content-Length": stats.size,
    "Content-Disposition": `attachment; filename="${file.path.split("/").at(-1)}"`,
  });
  createReadStream(absolutePath).pipe(response);
}

function contentType(path: string): string {
  const extension = extname(path).toLowerCase();
  if (extension === ".html") return "text/html; charset=utf-8";
  if (extension === ".js") return "text/javascript; charset=utf-8";
  if (extension === ".css") return "text/css; charset=utf-8";
  if (extension === ".svg") return "image/svg+xml";
  if (extension === ".png") return "image/png";
  if (extension === ".ico") return "image/x-icon";
  return "application/octet-stream";
}

function safeStaticPath(pathname: string): string {
  const decoded = decodeURIComponent(pathname);
  const requestedPath = decoded === "/" ? "/index.html" : decoded;
  const normalized = normalize(requestedPath).replace(/^(\.\.[/\\])+/, "");
  const absolutePath = resolve(distDir, `.${normalized}`);
  const relativePath = relative(distDir, absolutePath);

  if (relativePath.startsWith("..")) return resolve(distDir, "index.html");
  return absolutePath;
}

function serveStatic(request: IncomingMessage, response: ServerResponse, pathname: string): void {
  if (!existsSync(distDir)) {
    sendText(response, 404, "Frontend non construit. Lance: npm run web:build");
    return;
  }

  let absolutePath = safeStaticPath(pathname);
  if (!existsSync(absolutePath)) absolutePath = resolve(distDir, "index.html");

  const cacheControl = absolutePath.includes(`${distDir}/assets/`)
    ? "public, max-age=31536000, immutable"
    : "no-cache";

  response.writeHead(200, {
    "Cache-Control": cacheControl,
    "Content-Type": contentType(absolutePath),
  });
  createReadStream(absolutePath).pipe(response);
}

const server = createServer((request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || `127.0.0.1:${port}`}`);
  const pathname = url.pathname;

  if (request.method === "OPTIONS") {
    sendJson(response, 204, {});
    return;
  }

  if (request.method === "GET" && pathname === "/api/health") {
    sendJson(response, 200, { ok: true, timestamp: new Date().toISOString() });
    return;
  }

  if (request.method === "GET" && pathname === "/api/report/status") {
    sendJson(response, 200, reportStatus());
    return;
  }

  if (request.method === "POST" && pathname === "/api/report/generate") {
    void generateReport(request, response);
    return;
  }

  if (request.method === "GET" && pathname.startsWith("/api/report/download/")) {
    serveDownload(response, pathname.split("/").at(-1) || "");
    return;
  }

  if (pathname.startsWith("/api/")) {
    sendJson(response, 404, { ok: false, message: "Endpoint API introuvable." });
    return;
  }

  serveStatic(request, response, pathname);
});

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port deja utilise: ${host}:${port}. Change WEB_PORT ou arrete l'ancien serveur.`);
    process.exitCode = 1;
    return;
  }

  if (error.code === "EACCES" || error.code === "EPERM") {
    console.error(`Impossible d'ecouter sur ${host}:${port}. Verifie les permissions ou change WEB_PORT.`);
    process.exitCode = 1;
    return;
  }

  console.error(error);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log(`Interface web: http://${host}:${port}`);
});
