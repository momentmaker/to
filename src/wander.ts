import { describeTaste, wanderFrom } from "./claude.ts";
import type { Find, Notebook } from "./claude.ts";
import { edit, openRepo } from "./github.ts";
import { INDEX, TASTE } from "./keep.ts";
import { cleanUrl, entries, findEntry, pastSaves } from "./links.ts";
import { readPage } from "./page.ts";
import { escapeHtml, linkHtml, say } from "./telegram.ts";

const ME = "me.md";
const NAH = "nah.md";
const NAH_HEADER = "# Nah\n\nFinds the owner turned down.\n\n";
const MIN_LINKS = 5;
const SEEDS = 3;
const TRIES = 2;

const isTurnedDown = (nah: string | null, url: string) => nah?.includes(`<${url}>`) ?? false;

async function fingerprint(notebook: Notebook): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(notebook)));
  return Buffer.from(digest).toString("hex").slice(0, 12);
}

function someOf<T>(items: T[], count: number): T[] {
  const pool = [...items];
  return Array.from({ length: Math.min(count, pool.length) }, () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0]!);
}

export async function refreshTaste(env: Env): Promise<void> {
  const read = await openRepo(env);
  const [index, me, nah, current] = await Promise.all([read(INDEX), read(ME), read(NAH), read(TASTE)]);
  const saves = entries(index ?? "");
  if (saves.length < MIN_LINKS) return;

  const notebook = { me, saves: pastSaves(index ?? ""), nah };
  const stamp = `<!-- written from ${await fingerprint(notebook)} -->`;
  if (current?.trimEnd().endsWith(stamp)) return;

  const taste = await describeTaste(env, notebook);
  const known = new Set(saves.map(({ path }) => path));
  const cited = [...taste.matchAll(/\]\((links\/[^)]+)\)/g)].map(([, path]) => path!);
  const invented = cited.filter((path) => !known.has(path));
  if (!cited.length || invented.length) throw new Error(`taste.md cited saves that do not exist: ${invented.join(", ") || "none given"}`);

  await edit(env, async () => ({
    result: undefined,
    commit: { message: TASTE, write: { [TASTE]: `# Taste\n\n${taste}\n\n${stamp}\n` } },
  }));
}

async function postcardFrom(find: Find, index: string, nah: string | null): Promise<string | undefined> {
  const because = entries(index).filter(({ path }) => find.because.includes(path));
  if (!because.length || !URL.canParse(find.url)) return undefined;
  const page = await readPage(cleanUrl(find.url));
  const url = cleanUrl(page.url);
  if (!page.text || findEntry(index, url) || isTurnedDown(nah, url)) return undefined;
  return `${linkHtml({ url, title: page.title })}\n${escapeHtml(find.line)}\n\nbecause you saved ${because.map(linkHtml).join(" and ")}`;
}

export async function sendPostcard(env: Env): Promise<void> {
  const read = await openRepo(env);
  const [index, me, nah, taste] = await Promise.all([read(INDEX), read(ME), read(NAH), read(TASTE)]);
  const saves = entries(index ?? "");
  if (!index || saves.length < MIN_LINKS) return;

  for (let attempt = 0; attempt < TRIES; attempt++) {
    const seeds = someOf(saves, SEEDS).map(({ title, path }) => `- [${title}](${path})`);
    const find = await wanderFrom(env, seeds, taste, { me, saves: pastSaves(index), nah });
    const postcard = await postcardFrom(find, index, nah);
    if (postcard) return say(env, postcard, { keep: "keep", nah: "nah" });
    console.warn("find not used", find);
  }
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
