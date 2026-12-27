import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addEntry, cleanUrl, freePath, frontMatter, renderLink } from "../src/links.ts";
import type { Link } from "../src/links.ts";
import { nameFromUrl } from "../src/page.ts";

interface OldFile {
  path: string;
  text: string;
}

const THREAD = /https:\/\/news\.ycombinator\.com\/item\?id=\d+/;

function whysIn(body: string): string[] {
  const section = body.split("\n## why?\n")[1]?.split("\n## highlights\n")[0] ?? "";
  return section
    .replace(/^> ?/gm, "")
    .split(/^_\d{4}-\d\d-\d\dT[^_]+_$/m)
    .map((why) => why.trim())
    .filter(Boolean);
}

function toLink(files: OldFile[], page: string | undefined): Link {
  const parsed = files.map(({ path, text }) => ({ path, ...frontMatter(text) }));
  const titled = parsed.find(({ fields }) => fields.title);
  const neverRead = !page && parsed.some(({ fields }) => !fields.title);
  const source = neverRead ? undefined : titled;

  const { url: rawUrl, captured_at: saved } = parsed[0]!.fields;
  const url = cleanUrl(rawUrl!);
  const thread = parsed.map(({ body }) => THREAD.exec(body.split("\n## why?\n")[0]!)?.[0]).find(Boolean);
  return {
    url,
    title: source?.fields.title ?? nameFromUrl(url),
    saved: saved!,
    ...(thread && thread !== url && { discussion: thread }),
    ...(source && { archive: source.path }),
    why: [...new Set(parsed.flatMap(({ body }) => whysIn(body)))].join("\n\n"),
    text: page ?? "",
  };
}

export function convert(files: OldFile[], pages: Map<number, string>): Record<string, string> {
  const byId = new Map<number, OldFile[]>();
  for (const file of files) {
    const id = Number(/^id = (\d+)$/m.exec(file.text)?.[1]);
    if (id && frontMatter(file.text).fields.kind === "url") byId.set(id, [...(byId.get(id) ?? []), file]);
  }

  const byUrl = new Map<string, Link>();
  const links = [...byId].map(([id, group]) => toLink(group, pages.get(id))).sort((a, b) => a.saved.localeCompare(b.saved));
  for (const link of links) {
    const first = byUrl.get(link.url);
    if (first) first.why = [first.why, link.why].filter(Boolean).join("\n\n");
    else byUrl.set(link.url, link);
  }

  const written: Record<string, string> = { "index.md": "" };
  for (const link of byUrl.values()) {
    const path = freePath(written["index.md"]!, link);
    written[path] = renderLink(link);
    written["index.md"] = addEntry(written["index.md"]!, path, link);
  }
  return written;
}

async function pagesFrom(database: string): Promise<Map<number, string>> {
  const { DatabaseSync } = await import("node:sqlite");
  const rows = new DatabaseSync(database, { readOnly: true }).prepare("SELECT id, payload FROM captures WHERE kind = 'url' AND payload IS NOT NULL").all();
  return new Map(
    rows.flatMap(({ id, payload }): [number, string][] => {
      const { scrape } = JSON.parse(String(payload));
      const comments: { text?: string }[] = scrape?.comments ?? [];
      const text = [scrape?.text ?? scrape?.story?.text, ...comments.map((comment) => comment.text)].filter(Boolean).join("\n\n");
      return text ? [[Number(id), text]] : [];
    }),
  );
}

async function main([collection, database]: string[]): Promise<void> {
  if (!collection) throw new Error("usage: npm run migrate -- <path to your collection> [path to the old to.db]");
  if (existsSync(join(collection, "index.md"))) throw new Error("this collection already has an index.md, so it has already been moved");

  const files = globSync("[0-9][0-9][0-9][0-9]-w[0-9][0-9]/*.md", { cwd: collection })
    .sort()
    .map((path) => ({ path, text: readFileSync(join(collection, path), "utf8") }));
  const pages = database ? await pagesFrom(database) : new Map<number, string>();
  const written = convert(files, pages);

  mkdirSync(join(collection, "links"), { recursive: true });
  for (const [path, text] of Object.entries(written)) writeFileSync(join(collection, path), text);
  const count = Object.keys(written).length - 1;
  console.log(`moved ${count} links into links/ and index.md. your week folders are unchanged. look it over, then commit.`);
}

if (import.meta.main) await main(process.argv.slice(2));
