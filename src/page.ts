import type { Look } from "./look.ts";

export interface Page {
  url: string;
  title: string;
  text: string;
  discussion?: string;
  /** A JPEG of the page, in base64. */
  picture?: string;
}

interface HackerNewsItem {
  title?: string;
  url?: string;
  text?: string;
  kids?: number[];
  dead?: boolean;
  deleted?: boolean;
}

const HACKER_NEWS = "https://hacker-news.firebaseio.com/v0/item";
const TIMEOUT_MS = 10_000;
const MAX_HTML_BYTES = 2_000_000;
const CHARSET_BYTES = 2048;
const MAX_TEXT = 100_000;
const MAX_COMMENTS = 5;
const MIN_BODY = 200;
const MIN_DESCRIPTION = 40;

const CLUTTER = "script, style, noscript, template, svg, nav, header, footer, aside, button, select, textarea";
const BLOCKS = "p, h1, h2, h3, h4, h5, h6, li, br, div, section, blockquote, pre, tr";
const HEADERS = {
  "user-agent": "Mozilla/5.0 (compatible; link-saver)",
  accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
  "accept-language": "en-US,en;q=0.8",
};
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–",
  hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·", copy: "©",
};

function decode(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) => {
    if (name) return NAMED_ENTITIES[name] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

const printable = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

function tidy(text: string): string {
  return printable(decode(text))
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_TEXT);
}

function upTo(limit: number): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0;
  return new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      seen += chunk.byteLength;
      if (seen >= limit) controller.terminate();
    },
  });
}

function whileInside(el: Element, enter: () => void, leave: () => void): void {
  try {
    el.onEndTag(leave);
  } catch {
    return; // Self-closing tags have no inside.
  }
  enter();
}

async function withCharset(response: Response): Promise<Response> {
  const type = response.headers.get("content-type") ?? "";
  if (!response.body || /charset=/i.test(type)) return response;
  const [peek, body] = response.body.tee();
  const reader = peek.getReader();
  const { value } = await reader.read();
  void reader.cancel();
  const start = new TextDecoder("latin1").decode(value?.subarray(0, CHARSET_BYTES));
  const charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(start)?.[1];
  return new Response(body, { headers: { "content-type": charset ? `text/html; charset=${charset}` : type } });
}

async function readHtml(response: Response): Promise<{ title: string; text: string }> {
  let heading = "";
  let ogTitle = "";
  let description = "";
  let body = "";
  let main = "";
  let clutter = 0;
  let inMain = 0;
  let inTitle = 0;
  const write = (text: string) => {
    if (clutter) return;
    if (inTitle) {
      heading += text;
      return;
    }
    body += text;
    if (inMain) main += text;
  };
  const source = await withCharset(response);

  await new HTMLRewriter()
    .on('meta[property="og:title"]', { element: (el) => void (ogTitle ||= el.getAttribute("content") ?? "") })
    .on('meta[name="description"], meta[property="og:description"]', {
      element: (el) => void (description ||= el.getAttribute("content") ?? ""),
    })
    .on(CLUTTER, { element: (el) => whileInside(el, () => clutter++, () => clutter--) })
    .on("main, article", { element: (el) => whileInside(el, () => inMain++, () => inMain--) })
    .on("title", { element: (el) => whileInside(el, () => inTitle++, () => inTitle--) })
    .on(BLOCKS, { element: () => write("\n") })
    .onDocument({ text: (chunk) => write(chunk.text) })
    .transform(new Response(source.body?.pipeThrough(upTo(MAX_HTML_BYTES)), { headers: source.headers }))
    .body?.pipeTo(new WritableStream());

  const article = [tidy(main), tidy(body)].find((text) => text.length >= MIN_BODY);
  const summary = tidy(description);
  return {
    title: tidy(ogTitle || heading).replaceAll("\n", " "),
    text: article ?? (summary.length >= MIN_DESCRIPTION ? summary : ""),
  };
}

export function nameFromUrl(url: string): string {
  const { hostname, pathname } = new URL(url);
  return hostname.replace(/^www\./, "") + pathname.replace(/\/$/, "");
}

function named(url: string, { title, text }: { title: string; text: string }): Page {
  const onlySiteName = !text && new URL(url).hostname.includes(title.toLowerCase());
  return { url, title: title && !onlySiteName ? title : nameFromUrl(url), text };
}

async function fetchArticle(url: string): Promise<Page> {
  const unread = named(url, { title: "", text: "" });
  try {
    const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const type = response.headers.get("content-type") ?? "";
    if (response.ok && type.includes("html")) return named(url, await readHtml(response));
    if (response.ok && type.startsWith("text/")) return { ...unread, text: printable(await response.text()).slice(0, MAX_TEXT) };
    await response.body?.cancel();
  } catch (error) {
    console.warn("page not read", { url, error: String(error) });
  }
  return unread;
}

async function readArticle(url: string, look?: Look): Promise<Page> {
  const [page, sight] = await Promise.all([fetchArticle(url), look?.(url)]);
  if (!sight) return page;
  if (page.text) return { ...page, picture: sight.picture };
  const rendered = new Response(sight.html, { headers: { "content-type": "text/html; charset=utf-8" } });
  const { title, text } = await readHtml(rendered);
  return { ...named(url, { title: title || page.title, text }), picture: sight.picture };
}

async function hackerNewsItem(id: string | number): Promise<HackerNewsItem | null> {
  try {
    const response = await fetch(`${HACKER_NEWS}/${id}.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    return response.ok ? await response.json() : null;
  } catch (error) {
    console.warn("thread not read", { id, error: String(error) });
    return null;
  }
}

const plain = (html = "") => tidy(html.replaceAll("<p>", "\n\n").replace(/<[^>]+>/g, ""));

async function readThread(url: string, id: string, look?: Look): Promise<Page> {
  const item = await hackerNewsItem(id);
  if (!item) return { url, title: nameFromUrl(url), text: "" };

  const [article, ...comments] = await Promise.all([
    item.url ? readArticle(item.url, look) : undefined,
    ...(item.kids ?? []).slice(0, MAX_COMMENTS).map(hackerNewsItem),
  ]);
  const replies = comments.flatMap((comment) => (comment?.text && !comment.dead && !comment.deleted ? [plain(comment.text)] : []));
  const text = [article?.text, plain(item.text), replies.length ? `## Discussion\n\n${replies.join("\n\n---\n\n")}` : ""]
    .filter(Boolean)
    .join("\n\n");
  const title = (article?.text && article.title) || item.title || nameFromUrl(url);
  return article ? { ...article, title, text, discussion: url } : { url, title, text };
}

export async function readPage(url: string, look?: Look): Promise<Page> {
  const { hostname, searchParams } = new URL(url);
  const id = searchParams.get("id");
  return hostname === "news.ycombinator.com" && id && /^\d+$/.test(id) ? readThread(url, id, look) : readArticle(url, look);
}
