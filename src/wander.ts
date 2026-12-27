import { pickOldFriend, wanderFrom } from "./claude.ts";
import type { Find } from "./claude.ts";
import { edit, openRepo } from "./github.ts";
import { INDEX, TASTE } from "./keep.ts";
import { asEvidence, cleanUrl, currentEntries, entries, findEntry, pastSaves } from "./links.ts";
import type { Entry } from "./links.ts";
import { readPage } from "./page.ts";
import { escapeHtml, linkHtml, say } from "./telegram.ts";

const ME = "me.md";
const NAH = "nah.md";
const FRUIT = "fruit.md";
const NAH_HEADER = "# Nah\n\nFinds the owner turned down.\n\n";
const MIN_LINKS = 5;
const SEEDS = 3;
const TRIES = 2;
const THURSDAY = 4;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const OLD_AFTER_MS = 60 * 24 * 60 * 60 * 1000;
const MIN_WEEKS_APART = 8;
const QUOTE_LENGTH = 300;
const OLD_SHOWN = 40;
const RECENT_SHOWN = 10;

interface Shelf {
  index: string;
  me: string | null;
  taste: string | null;
  nah: string | null;
  fruit: string | null;
}

const shorten = (text: string) => (text.length > QUOTE_LENGTH ? `${text.slice(0, QUOTE_LENGTH).trimEnd()}…` : text);
const savedOn = ({ path }: Entry) => path.slice("links/".length, "links/2026-12-27".length);

const isTurnedDown = (nah: string | null, url: string) => nah?.includes(`<${url}>`) ?? false;

function someOf<T>(items: T[], count: number): T[] {
  const pool = [...items];
  return Array.from({ length: Math.min(count, pool.length) }, () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0]!);
}

async function postcardFrom(find: Find, index: string, nah: string | null): Promise<string | undefined> {
  const because = currentEntries(index).filter(({ path }) => find.because.includes(path));
  if (!because.length || !URL.canParse(find.url)) return undefined;
  const page = await readPage(cleanUrl(find.url));
  const url = cleanUrl(page.url);
  if (!page.text || findEntry(index, url) || isTurnedDown(nah, url)) return undefined;
  return `${linkHtml({ url, title: page.title })}\n${escapeHtml(find.line)}\n\nbecause you saved ${because.map(linkHtml).join(" and ")}`;
}

async function sendNewFind(env: Env, { index, taste, ...notes }: Shelf): Promise<void> {
  const movedOn = entries(index).filter(({ mark }) => mark === "not anymore").map(asEvidence);
  const nah = [notes.nah, movedOn.length && `Moved on from:\n${movedOn.join("\n")}`].filter(Boolean).join("\n\n") || null;
  const notebook = { ...notes, nah, saves: pastSaves(index) };
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const seeds = someOf(currentEntries(index), SEEDS).map(asEvidence);
    const find = await wanderFrom(env, seeds, taste, notebook);
    const postcard = await postcardFrom(find, index, notes.nah);
    if (postcard) return say(env, postcard, { keep: "keep", nah: "nah" });
    console.warn("find not used", find);
  }
}

/** A different share of the old saves each week, so one left unanswered does not come straight back. */
function thisWeeks(old: Entry[], now: Date): Entry[] {
  const weeks = Math.max(Math.ceil(old.length / OLD_SHOWN), Math.min(old.length, MIN_WEEKS_APART));
  const week = Math.floor(now.getTime() / WEEK_MS) % weeks;
  return old.filter((_, position) => position % weeks === week);
}

async function sendOldFriend(env: Env, { index, me }: Shelf, shown: Entry[]): Promise<void> {
  const recent = currentEntries(index).slice(-RECENT_SHOWN);
  const { path, line } = await pickOldFriend(env, me, shown.map(asEvidence).join("\n"), recent.map(asEvidence).join("\n"));
  const friend = shown.find((entry) => entry.path === path);
  if (!friend) return console.warn("old friend not used", { path });
  const saidThen = friend.note?.kind === "why" ? `\nyou said: ${escapeHtml(shorten(friend.note.text))}` : "";
  await say(env, `an old friend: ${linkHtml(friend)}\n${escapeHtml(line)}\n\nyou saved it on ${savedOn(friend)}.${saidThen}`, {
    still: "still",
    over: "not anymore",
  });
}

export async function sendPostcard(env: Env, now: Date): Promise<void> {
  const read = await openRepo(env);
  const [index, me, taste, nah, fruit] = await Promise.all([INDEX, ME, TASTE, NAH, FRUIT].map(read));
  const saves = entries(index ?? "");
  if (!index || saves.length < MIN_LINKS) return;
  const shelf = { index, me: me ?? null, taste: taste ?? null, nah: nah ?? null, fruit: fruit ?? null };

  const longAgo = new Date(now.getTime() - OLD_AFTER_MS).toISOString().slice(0, 10);
  const old = saves.filter((entry) => !entry.mark && savedOn(entry) < longAgo);
  if (now.getUTCDay() === THURSDAY && old.length) return sendOldFriend(env, shelf, thisWeeks(old, now));
  return sendNewFind(env, shelf);
}

export function turnDown(env: Env, url: string, postcard: string, now: Date): Promise<void> {
  const [title = "", line = ""] = postcard.split("\n");
  return edit(env, async (read) => {
    const nah = await read(NAH);
    if (isTurnedDown(nah, url)) return { result: undefined };
    const entry = `- ${now.toISOString().slice(0, 10)} [${title.replaceAll("[", "(").replaceAll("]", ")")}](<${url}>) ${line}\n`;
    return { result: undefined, commit: { message: `nah: ${title}`, write: { [NAH]: (nah ?? NAH_HEADER) + entry } } };
  });
}
