import { guessWhy } from "./claude.ts";
import { edit, openRepo } from "./github.ts";
import type { Edit, Read } from "./github.ts";
import { addEntry, cleanUrl, entries, findEntry, freePath, parseLink, pastSaves, removeEntry, renderLink, setEntry } from "./links.ts";
import type { Entry, Link } from "./links.ts";
import { readPage } from "./page.ts";
import type { Page } from "./page.ts";
import { escapeHtml, linkHtml } from "./telegram.ts";
import { HELP } from "./voice.ts";

export const INDEX = "index.md";
export const TASTE = "taste.md";

const SAME_BREATH_MS = 60 * 60 * 1000;
const DONT_HAVE = "i don't have that one.";

const readIndex = async (read: Read) => (await read(INDEX)) ?? "";

async function readEntry(read: Read, entry: Entry): Promise<Link> {
  const file = await read(entry.path);
  if (!file) throw new Error(`${entry.path} is in the index but missing`);
  return parseLink(file);
}

function isPageTitle(words: string, title: string): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return plain(title).includes(plain(words));
}

async function guess(env: Env, page: Page, read: Read, index: string): Promise<{ guess?: string; note: string }> {
  if (!page.text) return { note: "i couldn't read the page, so no guess." };
  try {
    const why = await guessWhy(env, page, await read(TASTE), pastSaves(index));
    return { guess: why, note: `my guess: ${escapeHtml(why)}` };
  } catch (error) {
    console.error("no guess", { url: page.url, error: String(error) });
    return { note: "no guess this time." };
  }
}

async function addThought(read: Read, index: string, entry: Entry, words: string): Promise<Edit<string>> {
  const link = await readEntry(read, entry);
  const thoughts = link.why?.split("\n\n") ?? [];
  const result = `added to ${linkHtml(entry)}.`;
  if (thoughts.includes(words)) return { result };
  link.why = [...thoughts, words].join("\n\n");
  return {
    result,
    commit: {
      message: `why: ${link.title}`,
      write: { [entry.path]: renderLink(link), [INDEX]: setEntry(index, entry.path, link) },
    },
  };
}

function alreadyKept(entry: Entry): Edit<string> {
  const date = entry.path.slice("links/".length, "links/2026-12-27".length);
  return { result: `already kept on ${date}. ${linkHtml(entry)}` };
}

export async function keep(env: Env, rawUrl: string, words: string, now: Date): Promise<string> {
  const url = cleanUrl(rawUrl);
  const read = await openRepo(env);
  const index = await readIndex(read);
  if (findEntry(index, url)) return addOrRecall(env, url, words);

  const page = await readPage(url);
  page.url = cleanUrl(page.url);
  if (findEntry(index, page.url)) return addOrRecall(env, page.url, words);

  const why = words && !isPageTitle(words, page.title) ? words.replace(/\n{2,}/g, "\n") : undefined;
  const guessed = why ? undefined : await guess(env, page, read, index);
  const link: Link = { ...page, saved: now.toISOString(), why, guess: guessed?.guess };

  return edit(env, async (read) => {
    const index = await readIndex(read);
    const known = findEntry(index, link.url);
    if (known) return alreadyKept(known);
    const path = freePath(index, link);
    return {
      result: [`kept. ${linkHtml(link)}`, guessed?.note].filter(Boolean).join("\n"),
      commit: { message: `keep: ${link.title}`, write: { [path]: renderLink(link), [INDEX]: addEntry(index, path, link) } },
    };
  });
}

function addOrRecall(env: Env, url: string, words: string): Promise<string> {
  return edit(env, async (read) => {
    const index = await readIndex(read);
    const entry = findEntry(index, url);
    if (!entry) return { result: DONT_HAVE };
    return words && !isPageTitle(words, entry.title) ? addThought(read, index, entry, words) : alreadyKept(entry);
  });
}

export function addToLatest(env: Env, words: string, now: Date): Promise<string> {
  return edit(env, async (read) => {
    const index = await readIndex(read);
    const entry = entries(index).at(-1);
    if (!entry) return { result: HELP };
    const { saved } = await readEntry(read, entry);
    const sameBreath = now.getTime() - Date.parse(saved) <= SAME_BREATH_MS;
    return sameBreath ? addThought(read, index, entry, words) : { result: HELP };
  });
}

export function forget(env: Env, which: { url: string } | "last"): Promise<string> {
  return edit(env, async (read) => {
    const index = await readIndex(read);
    const entry = which === "last" ? entries(index).at(-1) : findEntry(index, cleanUrl(which.url));
    if (!entry) return { result: DONT_HAVE };
    return {
      result: `forgotten: ${escapeHtml(entry.title)}`,
      commit: { message: "forget a link", write: { [INDEX]: removeEntry(index, entry.path) }, remove: [entry.path] },
    };
  });
}
