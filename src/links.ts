export interface Link {
  url: string;
  title: string;
  saved: string;
  discussion?: string;
  archive?: string;
  why?: string;
  guess?: string;
  text: string;
}

export interface Entry {
  path: string;
  title: string;
  url: string;
  note?: { kind: "why" | "guess"; text: string };
}

const FIELDS = ["url", "title", "saved", "discussion", "archive", "why", "guess"] as const;
const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i;
const TRACKING = /^(utm_.+|fbclid|gclid|igshid|mc_cid|mc_eid)$/;
const ENTRY = /^- \[(.*)\]\((links\/[^)]+)\) <([^>]+)>(?: (why|guess): (.*))?$/;
const INDEX_HEADER = "# Links\n\nOldest first. `why` is the owner's own words. `guess` is only an AI's guess.\n\n";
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
  return `- [${title}](${path}) <${link.url}>${note}`;
}

function parseEntry(line: string): Entry | undefined {
  const [, title, path, url, kind, text] = ENTRY.exec(line) ?? [];
  if (!title || !path || !url) return undefined;
  return { path, title, url, ...(kind && text ? { note: { kind: kind as "why" | "guess", text } } : {}) };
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

export function pastSaves(index: string): string {
  return entries(index)
    .map(({ path, title, note }) => `- [${title}](${path})${note?.kind === "why" ? ` why: ${note.text}` : ""}`)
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
