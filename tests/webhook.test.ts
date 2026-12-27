import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { PARAGRAPH, PICTURE, browserFor, createWorld, linkFiles, serveArticle, serveHackerNews, servePage } from "./world.ts";
import type { World } from "./world.ts";

const WAVE = "https://example.com/wave";
const NOON = Date.UTC(2026, 11, 27, 12) / 1000;
let world: World;

async function deliver(update: object, secret = "hook-secret", settings: object = {}): Promise<number> {
  const ctx = createExecutionContext();
  const request = new Request<unknown, IncomingRequestCfProperties>("https://to.example/telegram", {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(update),
  });
  const response = await worker.fetch(request, { ...env, BROWSER: browserFor(world), ...settings }, ctx);
  await waitOnExecutionContext(ctx);
  return response.status;
}

function message(text: string, extra: object = {}) {
  const entities = [...text.matchAll(/https?:\/\/\S+/g)].map((m) => ({ type: "url", offset: m.index, length: m[0].length }));
  return { message: { message_id: 1, date: NOON, from: { id: 42 }, chat: { id: 42, type: "private" }, text, entities, ...extra } };
}

const lastReply = () => world.sent.at(-1)?.text ?? "";
const onlyLink = () => world.files.get(linkFiles(world)[0]!)!;
const botMessage = { message_id: 2, chat: { id: 42, type: "private" }, text: "kept. Wave", entities: [{ type: "text_link", offset: 6, length: 4, url: WAVE }] };

beforeEach(() => {
  world = createWorld();
  serveArticle(WAVE, "The Great Wave");
});

describe("who may talk to the bot", () => {
  it("turns away a request without the webhook secret", async () => {
    expect(await deliver(message(WAVE), "wrong")).toBe(403);
    expect(world.files.size).toBe(0);
  });

  it("lets nobody in when the webhook secret was never set", async () => {
    expect(await deliver(message(WAVE), "", { TELEGRAM_WEBHOOK_SECRET: undefined })).toBe(403);
  });

  it("ignores everyone but the owner", async () => {
    await deliver(message(WAVE, { from: { id: 7 } }));
    expect(world.files.size).toBe(0);
    expect(world.sent).toEqual([]);
  });
});

describe("sending a link", () => {
  it("keeps the page, its place in the index and a labeled guess in one commit", async () => {
    world.claude = () => "the patience in it.";
    await deliver(message(WAVE));
    expect(linkFiles(world)).toEqual(["links/2026-12-27-the-great-wave.md"]);
    expect(onlyLink()).toContain('guess = "the patience in it."');
    expect(onlyLink()).toContain("carved from cherry wood");
    expect(world.files.get("index.md")).toContain(`- [The Great Wave](links/2026-12-27-the-great-wave.md) <${WAVE}> guess: the patience in it.`);
    expect(world.commits).toHaveLength(1);
    expect(lastReply()).toContain("my guess: the patience in it.");
  });

  it("keeps words sent with the link as the owner's why, without asking the AI", async () => {
    await deliver(message(`could be a pilgrim card ${WAVE}`));
    expect(onlyLink()).toContain('why = "could be a pilgrim card"');
    expect(world.asked).toEqual([]);
  });

  it.each(["The Great Wave", "The Great Wave - Example Museum"])(
    "does not mistake a title added by a share button for the owner's words: %s",
    async (shared) => {
      await deliver(message(`${shared} ${WAVE}`));
      expect(onlyLink()).not.toContain("why =");
    },
  );

  it.each(["wave", "🔥"])("keeps even one word from the owner: %s", async (word) => {
    await deliver(message(`${word} ${WAVE}`));
    expect(onlyLink()).toContain(`why = "${word}"`);
  });

  it("does not mistake forwarded text for the owner's words", async () => {
    await deliver(message(`someone else's take ${WAVE}`, { forward_origin: { type: "user" } }));
    expect(onlyLink()).not.toContain("why =");
  });

  it("keeps every link in a message", async () => {
    serveArticle("https://example.com/fuji", "Fuji");
    await deliver(message(`${WAVE} https://example.com/fuji`));
    expect(linkFiles(world)).toHaveLength(2);
  });

  it("keeps the other links in a message when one fails", async () => {
    const entities = [
      { type: "url", offset: 0, length: "ftp://example.com/x".length },
      { type: "url", offset: 20, length: WAVE.length },
    ];
    await deliver(message(`ftp://example.com/x ${WAVE}`, { entities }));
    expect(world.sent.map(({ text }) => text)).toEqual([expect.stringContaining("that didn't work"), expect.stringContaining("kept.")]);
  });

  it("skips links that do not lead to a web page", async () => {
    const entities = [{ type: "text_link", offset: 0, length: 2, url: "tg://user?id=1" }, { type: "url", offset: 3, length: WAVE.length }];
    await deliver(message(`me ${WAVE}`, { entities }));
    expect(world.sent).toHaveLength(1);
    expect(linkFiles(world)).toHaveLength(1);
  });

  it("keeps three links from one message and says when there were more", async () => {
    const urls = [1, 2, 3, 4].map((n) => `https://example.com/${n}`);
    urls.forEach((url, n) => serveArticle(url, `Page ${n}`));
    await deliver(message(urls.join(" ")));
    expect(linkFiles(world)).toHaveLength(3);
    expect(lastReply()).toContain("send the rest");
  });

  it("makes no guess about a page it could not read", async () => {
    servePage(WAVE, "", { status: 403 });
    await deliver(message(WAVE));
    expect(linkFiles(world)).toHaveLength(1);
    expect(onlyLink()).not.toContain("guess =");
    expect(world.asked).toEqual([]);
    expect(lastReply()).toContain("couldn't read the page");
  });

  it("still keeps the link when the AI is down", async () => {
    world.claude = () => {
      throw new Error("down");
    };
    await deliver(message(WAVE));
    expect(linkFiles(world)).toHaveLength(1);
    expect(lastReply()).toContain("no guess this time");
  });

  it("keeps a link once, however often it arrives", async () => {
    await deliver(message(WAVE));
    await deliver(message(`${WAVE}?utm_source=x`));
    expect(linkFiles(world)).toHaveLength(1);
    expect(lastReply()).toContain("already kept on 2026-12-27");
  });

  it("knows a Hacker News thread for an article it already has", async () => {
    serveHackerNews({ 1: { title: "Wave", url: WAVE } });
    await deliver(message(WAVE));
    await deliver(message("https://news.ycombinator.com/item?id=1"));
    expect(linkFiles(world)).toHaveLength(1);
    expect(world.asked).toHaveLength(1);
  });

  it("loses nothing when something else is pushed at the same moment", async () => {
    world.beforeCommit = () => {
      world.commits.push("someone else");
      world.files.set("index.md", "# Links\n\n- [Other](links/other.md) <https://example.com/other>\n");
    };
    await deliver(message(WAVE));
    expect(world.files.get("index.md")).toContain("links/other.md");
    expect(world.files.get("index.md")).toContain(WAVE);
  });

  it("shows the AI the owner's past words but never its own past guesses", async () => {
    world.files.set(
      "index.md",
      "# Links\n\n- [Jerry's Map](links/map.md) <https://example.com/map> why: a world drawn by hand\n- [Fuji](links/fuji.md) <https://example.com/fuji> guess: loves mountains\n",
    );
    world.files.set("taste.md", "Loves maps.");
    await deliver(message(WAVE));
    const seen = JSON.stringify(world.asked[0]);
    expect(seen).toContain("a world drawn by hand");
    expect(seen).toContain("Loves maps.");
    expect(seen).not.toContain("loves mountains");
  });
});

describe("seeing the page", () => {
  const JPG = "links/2026-12-27-the-great-wave.jpg";

  it("keeps a picture beside the link, and shows it to the AI", async () => {
    world.sights[WAVE] = {};
    await deliver(message(WAVE));
    expect(world.files.get(JPG)).toBe(PICTURE);
    expect(onlyLink()).toContain(`picture = "${JPG}"`);
    expect(world.commits).toHaveLength(1);
    expect(JSON.stringify(world.asked[0]?.messages)).toContain(PICTURE);
  });

  it("keeps the link when no picture can be taken", async () => {
    await deliver(message(WAVE));
    expect(linkFiles(world)).toHaveLength(1);
    expect(onlyLink()).not.toContain("picture =");
  });

  it("throws away the picture of a page that turned the browser away", async () => {
    world.sights[WAVE] = { status: 403, html: `<p>${PARAGRAPH.repeat(3)}</p>` };
    servePage(WAVE, "", { status: 403 });
    await deliver(message(WAVE));
    expect(world.files.has("links/2026-12-27-example-com-wave.jpg")).toBe(false);
    expect(lastReply()).toContain("couldn't read the page");
  });

  it("does not keep a picture of a page that never loaded", async () => {
    world.sights[WAVE] = { neverLoaded: true };
    await deliver(message(WAVE));
    expect(onlyLink()).not.toContain("picture =");
  });

  it("tries once more when the browser is busy", async () => {
    world.sights[WAVE] = { busyFirst: true };
    await deliver(message(WAVE));
    expect(world.files.get(JPG)).toBe(PICTURE);
  });

  it("keeps the page's own title when the rendered page has none", async () => {
    servePage(WAVE, "<title>Ridealong: live trains</title><div id=app></div>");
    world.sights[WAVE] = { html: `<p>${PARAGRAPH.repeat(3)}</p>` };
    await deliver(message(WAVE));
    expect(onlyLink()).toContain('title = "Ridealong: live trains"');
  });

  it("reads pages that only appear once their JavaScript runs", async () => {
    servePage(WAVE, "<title>Wave</title><div id=app></div>");
    world.sights[WAVE] = { html: `<title>Wave</title><p>${PARAGRAPH.repeat(3)}</p>` };
    await deliver(message(WAVE));
    expect(onlyLink()).toContain("carved from cherry wood");
  });

  it("can guess from the picture alone", async () => {
    servePage(WAVE, "<title>Wave</title><canvas></canvas>");
    world.sights[WAVE] = { html: "<title>Wave</title><canvas></canvas>" };
    await deliver(message(WAVE));
    expect(onlyLink()).toContain("guess =");
  });

  it.each(["https://news.ycombinator.com/item?id=1", "https://old.reddit.com/r/japan", "https://x.com/a/status/1", "https://github.com/a/b", "https://www.youtube.com/watch?v=1"])(
    "does not photograph sites that all look the same: %s",
    async (url) => {
      serveHackerNews({ 1: { title: "Ask HN: Why waves?", text: "I keep drawing them." } });
      serveArticle(url.split("?")[0]!, "A page");
      await deliver(message(url));
      expect(linkFiles(world)).toHaveLength(1);
      expect(world.looked).toEqual([]);
    },
  );

  it("photographs the article behind a Hacker News link", async () => {
    serveHackerNews({ 1: { title: "Wave", url: WAVE } });
    world.sights[WAVE] = {};
    await deliver(message("https://news.ycombinator.com/item?id=1"));
    expect(world.looked).toEqual([WAVE]);
    expect(world.files.get(JPG)).toBe(PICTURE);
  });

  it("forgets the picture with the link", async () => {
    world.sights[WAVE] = {};
    await deliver(message(WAVE));
    await deliver(message("/forget last"));
    expect(world.files.has(JPG)).toBe(false);
  });

  it.each([
    ["the picture was already deleted by hand", () => world.files.delete(JPG)],
    ["the link file was broken by hand", () => world.files.set(linkFiles(world)[0]!, "oops")],
  ])("still forgets when %s", async (_reason, damage) => {
    world.sights[WAVE] = {};
    await deliver(message(WAVE));
    damage();
    await deliver(message("/forget last"));
    expect(linkFiles(world)).toEqual([]);
  });
});

describe("adding a thought later", () => {
  beforeEach(() => deliver(message(WAVE)));

  it("takes a reply to the bot's message as the why", async () => {
    await deliver(message("the claws of the foam", { reply_to_message: botMessage }));
    expect(onlyLink()).toContain('why = "the claws of the foam"');
    expect(world.files.get("index.md")).toContain("why: the claws of the foam");
  });

  it("does not repeat a thought Telegram delivers twice", async () => {
    const reply = message("the claws\n\nof the foam", { reply_to_message: botMessage });
    await deliver(reply);
    await deliver(reply);
    expect(onlyLink().match(/claws/g)).toHaveLength(1);
  });

  it("takes a reply at its word even when it repeats the title", async () => {
    await deliver(message("The Great Wave", { reply_to_message: botMessage }));
    expect(onlyLink()).toContain('why = "The Great Wave"');
  });

  it("does not pin a reply about something else on the latest link", async () => {
    const other = { message_id: 3, date: NOON, chat: { id: 42, type: "private" }, text: "a message with no link" };
    await deliver(message("love the icons", { reply_to_message: other }));
    expect(onlyLink()).not.toContain("love the icons");
  });

  it("takes plain words within the hour as about the latest link", async () => {
    await deliver(message("the claws of the foam", { date: NOON + 600 }));
    expect(onlyLink()).toContain('why = "the claws of the foam"');
  });

  it("does not guess which link old words belong to", async () => {
    await deliver(message("the claws of the foam", { date: NOON + 7200 }));
    expect(onlyLink()).not.toContain("claws");
    expect(lastReply()).toContain("send me a link");
  });
});

describe("forgetting", () => {
  beforeEach(() => deliver(message(WAVE)));

  it("removes the link that /forget replies to", async () => {
    await deliver(message("/forget", { reply_to_message: botMessage }));
    expect(linkFiles(world)).toEqual([]);
    expect(world.files.get("index.md")).not.toContain(WAVE);
  });

  it("removes the latest link with /forget last", async () => {
    await deliver(message("/forget last"));
    expect(linkFiles(world)).toEqual([]);
  });

  it("removes one link even when GitHub reports a failure after doing it", async () => {
    serveArticle("https://example.com/fuji", "Fuji");
    await deliver(message("https://example.com/fuji"));
    world.failAfterCommit = true;
    await deliver(message("/forget last"));
    expect(linkFiles(world)).toEqual(["links/2026-12-27-the-great-wave.md"]);
  });

  it("does not ask Telegram to send /forget again when the reply cannot be sent", async () => {
    world.telegramDown = true;
    expect(await deliver(message("/forget last"))).toBe(200);
  });

  it("removes nothing when it is not clear which link is meant", async () => {
    await deliver(message("/forget"));
    expect(linkFiles(world)).toHaveLength(1);
  });
});

describe("answering a postcard", () => {
  const POSTCARD = { message_id: 9, chat: { id: 42, type: "private" }, text: "The Great Wave\nfoam with fingers.", entities: [{ type: "text_link", offset: 0, length: 14, url: WAVE }] };
  const tap = (data: string) => ({ callback_query: { id: "q1", from: { id: 42 }, data, message: POSTCARD } });

  it("keeps the find on keep", async () => {
    await deliver(tap("keep"));
    expect(linkFiles(world)).toHaveLength(1);
    expect(world.sent.map(({ method }) => method)).toContain("editMessageReplyMarkup");
  });

  it("remembers the find on nah, and only once", async () => {
    await deliver(tap("nah"));
    await deliver(tap("nah"));
    expect(linkFiles(world)).toEqual([]);
    expect(world.files.get("nah.md")?.match(/foam with fingers/g)).toHaveLength(1);
    expect(world.files.get("nah.md")).toContain(WAVE);
  });

  it("leaves the buttons in place when the answer could not be saved", async () => {
    world.beforeCommit = () => {
      throw new Error("GitHub is down");
    };
    await deliver(tap("nah"));
    expect(world.sent.map(({ method }) => method)).not.toContain("editMessageReplyMarkup");
  });

  it("tells a turned-down page from a longer address", async () => {
    world.files.set("nah.md", `- [Old](<${WAVE}/old>) dull\n`);
    await deliver(tap("nah"));
    expect(world.files.get("nah.md")).toContain(`<${WAVE}>`);
  });

  it.each([
    ["still", "still = \"20", "(still)"],
    ["over", "over = \"20", "(not anymore)"],
  ])("remembers what the owner says about an old friend: %s", async (data, inFile, inIndex) => {
    await deliver(message(WAVE));
    await deliver(tap(data));
    expect(onlyLink()).toContain(inFile);
    expect(world.files.get("index.md")).toContain(inIndex);
    expect(world.sent.map(({ method }) => method)).toContain("editMessageReplyMarkup");
  });

  it("says so when it no longer has the old friend", async () => {
    await deliver(tap("still"));
    expect(world.sent.map(({ text }) => text)).toContain("i don't have that one.");
  });

  it("ignores taps from anyone else", async () => {
    await deliver({ callback_query: { ...tap("keep").callback_query, from: { id: 7 } } });
    expect(world.files.size).toBe(0);
  });

  it("keeps the find with the owner's words when they reply instead", async () => {
    await deliver(message("the claws of the foam", { reply_to_message: POSTCARD }));
    expect(onlyLink()).toContain('why = "the claws of the foam"');
  });
});

it("tells the owner when a save fails", async () => {
  world.beforeCommit = () => {
    throw new Error("GitHub is down");
  };
  expect(await deliver(message(WAVE))).toBe(200);
  expect(lastReply()).toContain("that didn't work");
  expect(lastReply()).toContain(WAVE);
  expect(lastReply()).not.toContain("github-token");
});
