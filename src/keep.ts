import { guessWhy } from "./claude.ts";
import { edit, openRepo } from "./github.ts";
import type { Edit, Read } from "./github.ts";
import { addEntry, cleanUrl, entries, findEntry, freePath, frontMatter, parseLink, pastSaves, removeEntry, renderLink, setEntry } from "./links.ts";
import type { Entry, Link } from "./links.ts";
import { look } from "./look.ts";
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

export interface Sent {
  url: string;
  words: string;
  isReply: boolean;
  now: Date;
}

/** Share buttons put the page's title, often with the site's name after a dash, next to the link. */
function addedByShareButton(words: string, title: string): boolean {
  const name = (text: string) => (text.split(/\s+[-–—|·:]\s+/)[0] ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return name(words) !== "" && name(words) === name(title);
}

const ownThought = ({ words, isReply }: Sent, title: string) =>
  isReply || !addedByShareButton(words, title) ? words.replace(/\n\s*\n/g, "\n") : "";

async function guess(env: Env, page: Page, read: Read, index: string): Promise<{ guess?: string; note: string }> {
  if (!page.text && !page.picture) return { note: "i couldn't read the page, so no guess." };
  try {
    const why = await guessWhy(env, page, await read(TASTE), pastSaves(index));
    return { guess: why, note: `my guess: ${escapeHtml(why)}` };
  } catch (error) {
    console.error("no guess", { url: page.url, error: String(error) });
    return { note: "no guess this time." };
  }
}

async function addThought(read: Read, index: string, entry: Entry, thought: string): Promise<Edit<string>> {
  const link = await readEntry(read, entry);
  const thoughts = link.why?.split("\n\n") ?? [];
  const result = `added to ${linkHtml(entry)}.`;
  if (thoughts.includes(thought)) return { result };
  link.why = [...thoughts, thought].join("\n\n");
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

export async function keep(env: Env, sent: Sent): Promise<string> {
  const url = cleanUrl(sent.url);
  const read = await openRepo(env);
  const index = await readIndex(read);
  if (findEntry(index, url)) return addOrRecall(env, url, sent);

  const { picture, ...page } = await readPage(url, (address) => look(env, address));
  page.url = cleanUrl(page.url);
  if (findEntry(index, page.url)) return addOrRecall(env, page.url, sent);

  const why = ownThought(sent, page.title) || undefined;
  const guessed = why ? undefined : await guess(env, { ...page, picture }, read, index);
  const link: Link = { ...page, saved: sent.now.toISOString(), why, guess: guessed?.guess };

  return edit(env, async (read) => {
    const index = await readIndex(read);
    const known = findEntry(index, link.url);
    if (known) return alreadyKept(known);
    const path = freePath(index, link);
    const picturePath = path.replace(/\.md$/, ".jpg");
    const saved = picture ? { ...link, picture: picturePath } : link;
    return {
      result: [`kept. ${linkHtml(link)}`, guessed?.note].filter(Boolean).join("\n"),
      commit: { message: `keep: ${link.title}`, write: { [path]: renderLink(saved), [INDEX]: addEntry(index, path, saved) }, ...(picture && { pictures: { [picturePath]: picture } }) },
    };
  });
}

function addOrRecall(env: Env, url: string, sent: Sent): Promise<string> {
  return edit(env, async (read) => {
    const index = await readIndex(read);
    const entry = findEntry(index, url);
    if (!entry) return { result: DONT_HAVE };
    const thought = ownThought(sent, entry.title);
    return thought ? addThought(read, index, entry, thought) : alreadyKept(entry);
  });
}

export function addToLatest(env: Env, sent: Omit<Sent, "url">): Promise<string> {
  return edit(env, async (read) => {
    const index = await readIndex(read);
    const entry = entries(index).at(-1);
    if (!entry) return { result: HELP };
    const { saved } = await readEntry(read, entry);
    const sameBreath = sent.now.getTime() - Date.parse(saved) <= SAME_BREATH_MS;
    return sameBreath ? addThought(read, index, entry, ownThought({ ...sent, url: entry.url }, "")) : { result: HELP };
  });
}

export async function forget(env: Env, which: { url: string } | "last"): Promise<string> {
  const now = await readIndex(await openRepo(env));
  const entry = which === "last" ? entries(now).at(-1) : findEntry(now, cleanUrl(which.url));
  if (!entry) return DONT_HAVE;
  const result = `forgotten: ${escapeHtml(entry.title)}`;
  return edit(env, async (read) => {
    const index = await readIndex(read);
    if (!findEntry(index, entry.url)) return { result };
    const file = await read(entry.path);
    const { picture } = frontMatter(file ?? "").fields;
    const remove = [...(file === null ? [] : [entry.path]), ...(picture && (await read(picture)) !== null ? [picture] : [])];
    return {
      result,
      commit: { message: "forget a link", write: { [INDEX]: removeEntry(index, entry.path) }, remove },
    };
  });
}

export function answerOldFriend(env: Env, url: string, answer: "still" | "over", now: Date): Promise<string | undefined> {
  return edit(env, async (read) => {
    const index = await readIndex(read);
    const entry = findEntry(index, url);
    if (!entry) return { result: DONT_HAVE };
    const { still: _still, over: _over, ...rest } = await readEntry(read, entry);
    const link: Link = { ...rest, [answer]: now.toISOString().slice(0, 10) };
    return {
      result: undefined,
      commit: {
        message: `${answer === "still" ? "still" : "not anymore"}: ${link.title}`,
        write: { [entry.path]: renderLink(link), [INDEX]: setEntry(index, entry.path, link) },
      },
    };
  });
}
