import { describe, expect, it } from "vitest";
import { readPage } from "../src/page.ts";
import { PARAGRAPH, network, serveArticle, serveHackerNews, servePage } from "./world.ts";
import { http, HttpResponse } from "msw";

const URL_A = "https://example.com/a";

describe("reading an article", () => {
  it("keeps the words and drops the clutter", async () => {
    servePage(
      URL_A,
      `<html><head><title>Site | Wave</title><meta property="og:title" content="The Great Wave &amp; Fuji"></head>
       <body><nav>Home About</nav><script>track()</script>
       <main><h1>The Great Wave</h1><p>${PARAGRAPH.repeat(4)}</p><p>It&#8217;s <b>very</b> blue.</p></main>
       <footer>Cookie settings</footer></body></html>`,
    );
    const page = await readPage(URL_A);
    expect(page.title).toBe("The Great Wave & Fuji");
    expect(page.text).toContain("carved from cherry wood");
    expect(page.text).toContain("It’s very blue.");
    expect(page.text).not.toMatch(/Home About|track\(\)|Cookie settings/);
  });

  it("reads handmade pages that leave out the head and body tags", async () => {
    servePage(URL_A, `<!doctype html><title>My map</title><p>${PARAGRAPH.repeat(3)}`);
    const page = await readPage(URL_A);
    expect(page.title).toBe("My map");
    expect(page.text).toContain("carved from cherry wood");
    expect(page.text).not.toContain("My map");
  });

  it("reads past self-closing icons and forms wrapped around the page", async () => {
    servePage(URL_A, `<html><head><title>Wave</title></head><body><form><svg class="i" /><svg><title>icon</title><style/></svg><p>${PARAGRAPH.repeat(3)}</p></form></body></html>`);
    const page = await readPage(URL_A);
    expect(page.title).toBe("Wave");
    expect(page.text).toContain("carved from cherry wood");
  });

  it("reads pages that name their encoding only in the HTML", async () => {
    const hiragana = new Uint8Array([0x82, 0xa0]);
    const parts = ['<html><head><meta charset="shift_jis"><title>', hiragana, `</title></head><body><p>${PARAGRAPH.repeat(3)}</p></body></html>`];
    const html = await new Blob(parts).arrayBuffer();
    network.use(http.get(URL_A, () => new HttpResponse(html, { headers: { "content-type": "text/html" } })));
    expect((await readPage(URL_A)).title).toBe("あ");
  });

  it("drops characters that would make GitHub treat the file as binary", async () => {
    servePage(URL_A, `<html><head><title>Wa&#0;ve</title></head><body><p>\u0000${PARAGRAPH.repeat(3)}</p></body></html>`);
    const page = await readPage(URL_A);
    expect(page.title + page.text).not.toContain("\u0000");
  });

  it("uses the description when a page has little else", async () => {
    const description = "A map of every castle in the world, drawn by hand and free to explore.";
    servePage(URL_A, `<html><head><title>Castles</title><meta name="description" content="${description}"></head><body><div id="app"></div></body></html>`);
    expect((await readPage(URL_A)).text).toBe(description);
  });

  it("treats a page that only asks for JavaScript as unread", async () => {
    servePage(URL_A, "<html><head><title>App</title></head><body><p>Please enable JavaScript to view this website.</p></body></html>");
    expect(await readPage(URL_A)).toEqual({ url: URL_A, title: "App", text: "" });
  });

  it("names an unread page by its URL when its title is only the site's name", async () => {
    servePage(URL_A, "<html><head><title>Example</title></head><body></body></html>");
    expect((await readPage(URL_A)).title).toBe("example.com/a");
  });

  it("does not trust the title or text of an error page", async () => {
    servePage(URL_A, `<html><head><title>Just a moment...</title></head><body><p>${PARAGRAPH.repeat(4)}</p></body></html>`, { status: 403 });
    expect(await readPage(URL_A)).toEqual({ url: URL_A, title: "example.com/a", text: "" });
  });

  it("does not read files that are not text", async () => {
    network.use(http.get(URL_A, () => new HttpResponse("%PDF-1.7", { headers: { "content-type": "application/pdf" } })));
    expect((await readPage(URL_A)).text).toBe("");
  });

  it("survives a site that is down", async () => {
    network.use(http.get(URL_A, () => HttpResponse.error()));
    expect((await readPage(URL_A)).text).toBe("");
  });
});

describe("reading a Hacker News thread", () => {
  const THREAD = "https://news.ycombinator.com/item?id=1";

  it("keeps the article, with the thread as its discussion", async () => {
    serveHackerNews({ 1: { id: 1, title: "Wave", url: URL_A, kids: [2, 3] }, 2: { id: 2, text: "Lovely <i>foam</i>" }, 3: { id: 3, dead: true, text: "spam" } });
    serveArticle(URL_A, "The Great Wave");
    const page = await readPage(THREAD);
    expect(page).toMatchObject({ url: URL_A, title: "The Great Wave", discussion: THREAD });
    expect(page.text).toContain("carved from cherry wood");
    expect(page.text).toContain("Lovely foam");
    expect(page.text).not.toContain("spam");
  });

  it("falls back to the thread when the article cannot be read", async () => {
    serveHackerNews({ 1: { id: 1, title: "Wave", url: URL_A, kids: [2] }, 2: { id: 2, text: "Lovely foam" } });
    servePage(URL_A, "", { status: 403 });
    const page = await readPage(THREAD);
    expect(page.title).toBe("Wave");
    expect(page.text).toContain("Lovely foam");
  });

  it("keeps a question post as itself", async () => {
    serveHackerNews({ 1: { id: 1, title: "Ask HN: Why waves?", text: "I keep drawing them." } });
    const page = await readPage(THREAD);
    expect(page).toMatchObject({ url: THREAD, title: "Ask HN: Why waves?" });
    expect(page.text).toContain("I keep drawing them.");
    expect(page.discussion).toBeUndefined();
  });
});
