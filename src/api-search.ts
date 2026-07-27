import { authHeader, loadDotEnv } from "./dhis2.ts";

loadDotEnv();

const API_BASE_URL = "https://ezd.snisrdc.com/dhis";
const PROGRAM_UID = "wyLS271t8Id";
const ORG_UNIT_UID = "Q4cbnIAo10f";

const CONTACT_NAME_ATTRIBUTE_UID = "luaR4AtJPBC";
const CASE_NAME_ATTRIBUTE_UID = "GK0zoBqrpAx";
const LAST_CONTACT_DATE_ATTRIBUTE_UID = "rFE7EHPn5S8";

type SearchOptions = {
  contactName?: string;
  caseName?: string;
  referenceDate?: string;
  daysSinceLastContact?: number;
  matchMode?: "any" | "all";
  page?: number;
  pageSize?: number;
};

function argValue(name: string): string | undefined {
  const prefix = `${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match?.slice(prefix.length).trim();
}

function hasArg(name: string): boolean {
  return process.argv.includes(name);
}

function splitTerms(value: string | undefined): string[] {
  return String(value ?? "")
    .split(/\s+/)
    .map((term) => term.trim())
    .filter(Boolean);
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  if (!value) return fallback;

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseMatchMode(value: string | undefined): "any" | "all" {
  return value === "all" ? "all" : "any";
}

function dateFromYmd(value: string | undefined): Date {
  if (!value) return new Date();

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    throw new Error(`Date invalide: ${value}. Format attendu: YYYY-MM-DD.`);
  }

  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0);
}

function formatYmd(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function minusDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() - days);
  return next;
}

function addFilter(url: URL, uid: string, operator: string, value: string): void {
  url.searchParams.append("filter", `${uid}:${operator}:${value}`);
}

export function postmanUrl(url: string): string {
  return url.replace(/%3A/gi, ":");
}

export function buildSearchUrl(options: SearchOptions = {}): string {
  const daysSinceLastContact = options.daysSinceLastContact ?? 21;
  const referenceDate = dateFromYmd(options.referenceDate);
  const lastContactLimit = formatYmd(minusDays(referenceDate, daysSinceLastContact));

  const url = new URL(`${API_BASE_URL}/api/analytics/enrollments/query/${PROGRAM_UID}.json`);
  url.searchParams.append("dimension", `ou:${ORG_UNIT_UID}`);
  url.searchParams.append("dimension", CONTACT_NAME_ATTRIBUTE_UID);
  url.searchParams.append("dimension", CASE_NAME_ATTRIBUTE_UID);
  url.searchParams.append("dimension", LAST_CONTACT_DATE_ATTRIBUTE_UID);
  url.searchParams.set("outputType", "ENROLLMENT");

  if (options.page) url.searchParams.set("page", String(options.page));
  if (options.pageSize) url.searchParams.set("pageSize", String(options.pageSize));

  for (const term of splitTerms(options.contactName)) {
    addFilter(url, CONTACT_NAME_ATTRIBUTE_UID, "ILIKE", term);
  }

  for (const term of splitTerms(options.caseName)) {
    addFilter(url, CASE_NAME_ATTRIBUTE_UID, "ILIKE", term);
  }

  addFilter(url, LAST_CONTACT_DATE_ATTRIBUTE_UID, "LE", lastContactLimit);

  return url.toString();
}

export function buildSearchUrls(options: SearchOptions = {}): string[] {
  const contactNameTerms = splitTerms(options.contactName);
  const matchMode = options.matchMode ?? "any";

  if (matchMode === "all" || contactNameTerms.length <= 1) {
    return [buildSearchUrl(options)];
  }

  return contactNameTerms.map((term) => buildSearchUrl({ ...options, contactName: term }));
}

function optionsFromArgs(): SearchOptions {
  const contactNameParts = [
    argValue("--name-part-1"),
    argValue("--name-part-2"),
  ]
    .flatMap(splitTerms)
    .join(" ");
  const contactNameArg = contactNameParts || argValue("--name");

  return {
    contactName: hasArg("--no-name") ? undefined : contactNameArg ?? "KASIME ESPERANCE",
    caseName: argValue("--case-name"),
    referenceDate: argValue("--reference-date"),
    daysSinceLastContact: parsePositiveInteger(argValue("--days"), 21),
    matchMode: parseMatchMode(argValue("--match")),
    page: argValue("--page") ? parsePositiveInteger(argValue("--page"), 1) : undefined,
    pageSize: argValue("--page-size") ? parsePositiveInteger(argValue("--page-size"), 100) : undefined,
  };
}

type AnalyticsResponse = {
  headers?: Array<{ name?: string; column?: string }>;
  rows?: unknown[][];
};

async function fetchAnalytics(url: string): Promise<AnalyticsResponse | undefined> {
  const authorization = authHeader();
  if (!authorization) {
    throw new Error("Ajoute DHIS2_PAT, PERSONAL_TOKEN, DHIS2_AUTH_HEADER, ou DHIS2_USERNAME/DHIS2_PASSWORD dans .env.");
  }

  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      Authorization: authorization,
    },
  });

  const body = await response.text();
  console.log(`Status DHIS2: ${response.status} ${response.statusText}`);

  if (!response.ok) {
    console.log(body.slice(0, 800));
    return undefined;
  }

  return JSON.parse(body) as AnalyticsResponse;
}

function rowKey(headers: Array<{ name?: string; column?: string }>, row: unknown[]): string {
  const enrollmentIndex = headers.findIndex((header) => header.name === "pi" || header.column === "Enrollment");
  const teiIndex = headers.findIndex((header) => header.name === "tei" || header.column === "Tracked entity instance");

  if (enrollmentIndex >= 0 && row[enrollmentIndex]) return String(row[enrollmentIndex]);
  if (teiIndex >= 0 && row[teiIndex]) return String(row[teiIndex]);
  return JSON.stringify(row);
}

async function testApi(urls: string[]): Promise<void> {
  const mergedRows: unknown[][] = [];
  const seen = new Set<string>();
  let headers: Array<{ name?: string; column?: string }> = [];

  for (const [index, url] of urls.entries()) {
    if (urls.length > 1) console.log(`\nRecherche ${index + 1}/${urls.length}`);

    const json = await fetchAnalytics(url);
    const currentHeaders = Array.isArray(json?.headers) ? json.headers : [];
    const currentRows = Array.isArray(json?.rows) ? json.rows : [];

    if (!headers.length && currentHeaders.length) headers = currentHeaders;

    const keyHeaders = currentHeaders.length ? currentHeaders : headers;
    for (const row of currentRows) {
      const key = rowKey(keyHeaders, row);
      if (seen.has(key)) continue;
      seen.add(key);
      mergedRows.push(row);
    }

    console.log(`Lignes trouvees par cette recherche: ${currentRows.length}`);
  }

  const readableRows = mergedRows.slice(0, 5).map((row) =>
    Object.fromEntries(headers.map((header, index) => [header.column || header.name || `col_${index}`, row[index]])),
  );

  console.log(`\nLignes retournees apres fusion: ${mergedRows.length}`);
  console.log(JSON.stringify(readableRows, null, 2));
}

export const URL_SEARCHES = buildSearchUrls(optionsFromArgs());
export const URL_SEARCH = URL_SEARCHES[0];

if (URL_SEARCHES.length === 1) {
  console.log(hasArg("--encoded-url") ? URL_SEARCH : postmanUrl(URL_SEARCH));
} else {
  console.log("Liens Postman a executer pour une recherche OU:");
  for (const [index, url] of URL_SEARCHES.entries()) {
    console.log(`${index + 1}. ${hasArg("--encoded-url") ? url : postmanUrl(url)}`);
  }
}

if (hasArg("--run")) {
  await testApi(URL_SEARCHES);
}
