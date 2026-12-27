import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { createWorld, serveArticle, serveHackerNews, servePage } from "./world.ts";
import type { World } from "./world.ts";

const FIND = "https://example.org/tide-clock";
const INDEX = `# Links\n\n${[1, 2, 3, 4, 5].map((n) => `- [Map ${n}](links/map-${n}.md) <https://example.com/${n}> why: drawn by hand`).join("\n")}\n`;

let world: World;
let find: object;

async function runSchedule() {
  await worker.scheduled(createScheduledController(), env);
}

const postcards = () => world.sent.filter(({ reply_markup }) => reply_markup);

beforeEach(() => {
  world = createWorld({ "index.md": INDEX });
  find = { url: FIND, line: "a clock that only knows the sea.", because: ["links/map-1.md"] };
  world.claude = () => JSON.stringify(find);
  serveArticle(FIND, "The Tide Clock");
});

describe("postcards", () => {
  it("bring one find, say which saves led there, and offer keep or nah", async () => {
    await runSchedule();
    expect(postcards()).toHaveLength(1);
    const { text, reply_markup } = postcards()[0]!;
    expect(text).toBe(
      `<a href="${FIND}">The Tide Clock</a>\na clock that only knows the sea.\n\nbecause you saved <a href="https://example.com/1">Map 1</a>`,
    );
    expect(reply_markup?.inline_keyboard[0]?.map(({ callback_data }) => callback_data)).toEqual(["keep", "nah"]);
  });

  it.each([
    ["is already kept", () => (find = { ...find, url: "https://example.com/1" })],
    ["was turned down before", () => world.files.set("nah.md", `- [Tide](<${FIND}>)\n`)],
    ["cannot be read", () => servePage(FIND, "", { status: 404 })],
    ["leads to an article already kept", () => {
      serveHackerNews({ 1: { title: "Map", url: "https://example.com/1" } });
      serveArticle("https://example.com/1", "Map 1");
      find = { ...find, url: "https://news.ycombinator.com/item?id=1" };
    }],
    ["names no real save", () => (find = { ...find, because: ["links/invented.md"] })],
  ])("are not sent when the find %s", async (_reason, arrange) => {
    arrange();
    await runSchedule();
    expect(postcards()).toEqual([]);
  });

  it("get a second try when the first find has no usable address", async () => {
    const good = JSON.stringify(find);
    let tries = 0;
    world.claude = () => (tries++ ? good : JSON.stringify({ ...find, url: "" }));
    await runSchedule();
    expect(postcards()).toHaveLength(1);
  });

  it("are not blocked by a longer address that was turned down", async () => {
    world.files.set("nah.md", `- [Old](<${FIND}/old>) dull\n`);
    await runSchedule();
    expect(postcards()).toHaveLength(1);
  });

  it("lean on what the owner says about themselves", async () => {
    world.files.set("me.md", "- meditation\n");
    await runSchedule();
    expect(JSON.stringify(world.asked[0]?.messages)).toContain("meditation");
  });

  it("are all the schedule does: one question, and nothing written", async () => {
    await runSchedule();
    expect(world.asked).toHaveLength(1);
    expect(world.commits).toEqual([]);
  });

  it("wait until there are enough links to wander from", async () => {
    world.files.set("index.md", INDEX.split("\n").slice(0, 4).join("\n"));
    await runSchedule();
    expect(world.asked).toEqual([]);
  });
});
