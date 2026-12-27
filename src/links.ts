export interface Link {
  url: string;
  title: string;
  saved: string;
  discussion?: string;
  archive?: string;
  picture?: string;
  /** When the owner last said they still love this, or that they have moved on. */
  still?: string;
  over?: string;
  why?: string;
  guess?: string;
  text: string;
}

export interface Entry {
  path: string;
  title: string;
  url: string;
  mark?: "still" | "not anymore";
  note?: { kind: "why" | "guess"; text: string };
}

const FIELDS = ["url", "title", "saved", "discussion", "archive", "picture", "still", "over", "why", "guess"] as const;
const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i;
const TRACKING = /^(utm_.+|fbclid|gclid|igshid|mc_cid|mc_eid)$/;
const ENTRY = /^- \[(.*)\]\((links\/[^)]+)\) <([^>]+)>(?: \((still|not anymore)\))?(?: (why|guess): (.*))?$/;
const INDEX_HEADER = "# Links\n\nOldest first. `why` is the owner's own words. `guess` is only an AI's guess. `(not anymore)` marks what they have moved on from.\n\n";
const MAX_SLUG = 48;

const quoted = (value: string) => JSON.stringify(value.toWellFormed()).replaceAll("\u007f", "\\u007F");
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

export function cleanUrl(raw: string): string {
  const url = new URL(SCHEME.test(raw) ? raw : `https://${raw}`);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("only web links can be kept");
  for (const name of [...url.searchParams.keys()]) {
    if (TRACKING.test(name)) url.searchParams.delete(name);
  }
  return url.href;
}

export function frontMatter(file: string): { fields: Record<string, string>; body: string } {
  const [, head = "", body = ""] = /^\+\+\+\n([\s\S]*?)\n\+\+\+\n?([\s\S]*)$/.exec(file) ?? [];
  const fields: Record<string, string> = {};
  for (const line of head.split("\n")) {
    const [, key, value] = /^(\w+) = (".*")$/.exec(line) ?? [];
    if (key && value) fields[key] = JSON.parse(value);
  }
  return { fields, body };
}

export function renderLink(link: Link): string {
  const head = FIELDS.flatMap((field) => {
    const value = link[field];
    return value ? [`${field} = ${quoted(value)}`] : [];
  });
  return `+++\n${head.join("\n")}\n+++\n\n${link.text}\n`;
}

export function parseLink(file: string): Link {
  const { fields, body } = frontMatter(file);
  const { url, title, saved, ...rest } = fields;
  if (!url || !title || !saved) throw new Error("not a link file");
  return { url, title, saved, ...rest, text: body.trim() };
}

function entryLine(path: string, link: Link): string {
  const title = oneLine(link.title).replaceAll("[", "(").replaceAll("]", ")");
  const note = link.why ? ` why: ${oneLine(link.why)}` : link.guess ? ` guess: ${oneLine(link.guess)}` : "";
  const mark = link.over ? " (not anymore)" : link.still ? " (still)" : "";
  return `- [${title}](${path}) <${link.url}>${mark}${note}`;
}

function parseEntry(line: string): Entry | undefined {
  const [, title, path, url, mark, kind, text] = ENTRY.exec(line) ?? [];
  if (!title || !path || !url) return undefined;
  return { path, title, url, ...(mark && { mark: mark as Entry["mark"] }), ...(kind && text ? { note: { kind: kind as "why" | "guess", text } } : {}) };
}

export function entries(index: string): Entry[] {
  return index.split("\n").flatMap((line) => parseEntry(line) ?? []);
}

export function findEntry(index: string, url: string): Entry | undefined {
  return entries(index).find((entry) => entry.url === url);
}

export function addEntry(index: string, path: string, link: Link): string {
  return `${index ? `${index.trimEnd()}\n` : INDEX_HEADER}${entryLine(path, link)}\n`;
}

export function setEntry(index: string, path: string, link: Link): string {
  return index
    .split("\n")
    .map((line) => (parseEntry(line)?.path === path ? entryLine(path, link) : line))
    .join("\n");
}

export function removeEntry(index: string, path: string): string {
  return index
    .split("\n")
    .filter((line) => parseEntry(line)?.path !== path)
    .join("\n");
}

/** One save as the AI sees it: never with a guess, which would teach it its own taste. */
export const asEvidence = ({ title, path, note }: Entry) => `- [${title}](${path})${note?.kind === "why" ? ` why: ${note.text}` : ""}`;

/** Everything except what the owner has moved on from. */
export const currentEntries = (index: string) => entries(index).filter(({ mark }) => mark !== "not anymore");

export function pastSaves(index: string): string {
  return currentEntries(index)
    .map(asEvidence)
    .join("\n");
}

function slug(text: string): string {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-");
  return [...words].slice(0, MAX_SLUG).join("").replace(/^-+|-+$/g, "");
}

export function freePath(index: string, link: Link): string {
  const taken = new Set(entries(index).map((entry) => entry.path));
  const base = `links/${link.saved.slice(0, 10)}-${slug(link.title) || slug(new URL(link.url).hostname)}`;
  let path = `${base}.md`;
  for (let n = 2; taken.has(path); n++) path = `${base}-${n}.md`;
  return path;
}
