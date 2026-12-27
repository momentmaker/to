import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { createWorld, linkFiles, serveArticle, serveHackerNews, servePage } from "./world.ts";
import type { World } from "./world.ts";

const WAVE = "https://example.com/wave";
const NOON = Date.UTC(2026, 11, 27, 12) / 1000;
let world: World;

async function deliver(update: object, secret = "hook-secret"): Promise<number> {
  const ctx = createExecutionContext();
  const request = new Request<unknown, IncomingRequestCfProperties>("https://to.example/telegram", {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(update),
  });
  const response = await worker.fetch(request, env, ctx);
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

  it("does not mistake a page title added by a share button for the owner's words", async () => {
    await deliver(message(`The Great Wave ${WAVE}`));
    expect(onlyLink()).not.toContain("why =");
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

  it("reports each link in a batch even when a later one fails", async () => {
    await deliver(message(`${WAVE} https://not a link`, { entities: [{ type: "url", offset: 0, length: WAVE.length }, { type: "text_link", offset: 0, length: 1, url: "tg://user?id=1" }] }));
    expect(world.sent.map(({ text }) => text)).toEqual([expect.stringContaining("kept."), expect.stringContaining("that didn't work")]);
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

describe("adding a thought later", () => {
  beforeEach(() => deliver(message(WAVE)));

  it("takes a reply to the bot's message as the why", async () => {
    await deliver(message("the claws of the foam", { reply_to_message: botMessage }));
    expect(onlyLink()).toContain('why = "the claws of the foam"');
    expect(world.files.get("index.md")).toContain("why: the claws of the foam");
  });

  it("does not repeat a thought Telegram delivers twice", async () => {
    const reply = message("the claws of the foam", { reply_to_message: botMessage });
    await deliver(reply);
    await deliver(reply);
    expect(onlyLink().match(/claws/g)).toHaveLength(1);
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
  expect(lastReply()).not.toContain("github-token");
});
