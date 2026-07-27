import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type D2User = {
  id?: string;
  uid?: string;
  username?: string;
  firstName?: string;
  surname?: string;
};

export type D2TrackedEntityType = {
  id?: string;
  uid?: string;
  name?: string;
  displayName?: string;
};

export type D2ProgramStage = {
  id?: string;
  uid?: string;
  name?: string;
  displayName?: string;
};

export type D2Program = {
  id?: string;
  uid?: string;
  code?: string;
  name?: string;
  shortName?: string;
  displayName?: string;
  displayShortName?: string;
  programType?: string;
  createdBy?: D2User;
  lastUpdatedBy?: D2User;
  trackedEntityType?: D2TrackedEntityType;
  programStages?: D2ProgramStage[];
};

export type D2Pager = {
  page?: number;
  pageSize?: number;
  pageCount?: number;
  total?: number;
};

export function loadDotEnv(path = ".env"): void {
  const envPath = resolve(process.cwd(), path);
  if (!existsSync(envPath)) return;

  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const equalIndex = trimmed.indexOf("=");
    if (equalIndex === -1) continue;

    const key = trimmed.slice(0, equalIndex).trim();
    let value = trimmed.slice(equalIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function normalizeText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function uidOf(program: D2Program): string {
  return program.uid || program.id || "";
}

export function displayNameOf(program: D2Program): string {
  return program.displayName || program.name || program.shortName || uidOf(program);
}

export function isTrackerProgram(program: D2Program): boolean {
  const type = normalizeText(program.programType);
  return type.includes("with_registration") || type.includes("tracker");
}

export function formatUser(user: D2User | string | undefined): string {
  if (!user) return "";
  if (typeof user === "string") return user;

  const fullName = [user.firstName, user.surname].filter(Boolean).join(" ").trim();
  if (user.username && fullName) return `${user.username} (${fullName})`;
  return user.username || fullName || user.uid || user.id || "";
}

export function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} est requis dans .env.`);
  return value;
}

export function authHeader(): string | undefined {
  if (process.env.DHIS2_AUTH_HEADER) return process.env.DHIS2_AUTH_HEADER;
  if (process.env.DHIS2_PAT) return `ApiToken ${process.env.DHIS2_PAT}`;
  if (process.env.PERSONAL_TOKEN) return `ApiToken ${process.env.PERSONAL_TOKEN}`;
  if (process.env.DHIS2_BEARER_TOKEN) return `Bearer ${process.env.DHIS2_BEARER_TOKEN}`;

  const username = process.env.DHIS2_USERNAME;
  const password = process.env.DHIS2_PASSWORD;
  if (!username || !password) return undefined;

  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

export function dhis2Url(path: string, params: Record<string, string | undefined> = {}): string {
  const baseUrl = requiredEnv("DHIS2_BASE_URL").replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`${baseUrl}${normalizedPath}`);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      url.searchParams.set(key, value);
    }
  }

  return url.toString();
}

export async function getJson<T>(
  path: string,
  params: Record<string, string | undefined> = {},
): Promise<T> {
  const authorization = authHeader();
  if (!authorization) {
    throw new Error(
      "Configure DHIS2_AUTH_HEADER, DHIS2_PAT, PERSONAL_TOKEN, ou DHIS2_USERNAME/DHIS2_PASSWORD dans .env.",
    );
  }

  const response = await fetch(dhis2Url(path, params), {
    headers: {
      Accept: "application/json",
      Authorization: authorization,
    },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`DHIS2 a repondu ${response.status} ${response.statusText}: ${body.slice(0, 800)}`);
  }

  return (await response.json()) as T;
}
