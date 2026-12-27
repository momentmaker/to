import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { createWorld, serveArticle, serveHackerNews, servePage } from "./world.ts";
import type { World } from "./world.ts";

const FIND = "https://example.org/tide-clock";
const INDEX = `# Links\n\n${[1, 2, 3, 4, 5].map((n) => `- [Map ${n}](links/map-${n}.md) <https://example.com/${n}> why: drawn by hand`).join("\n")}\n`;
const TASTE = "## What they are drawn to\n\n- Maps made by hand. [Map 1](links/map-1.md) [Map 2](links/map-2.md)";

let world: World;
let find: object;
let taste: string;

async function runSchedule() {
  await worker.scheduled(createScheduledController(), env);
}

const postcards = () => world.sent.filter(({ reply_markup }) => reply_markup);

beforeEach(() => {
  world = createWorld({ "index.md": INDEX });
  find = { url: FIND, line: "a clock that only knows the sea.", because: ["links/map-1.md"] };
  taste = TASTE;
  world.claude = ({ tools }) => (tools ? JSON.stringify(find) : taste);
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
    world.claude = ({ tools }) => (!tools ? taste : tries++ ? good : JSON.stringify({ ...find, url: "" }));
    await runSchedule();
    expect(postcards()).toHaveLength(1);
  });

  it("are not blocked by a longer address that was turned down", async () => {
    world.files.set("nah.md", `- [Old](<${FIND}/old>) dull\n`);
    await runSchedule();
    expect(postcards()).toHaveLength(1);
  });

  it("wait until there are enough links to wander from", async () => {
    world.files.set("index.md", INDEX.split("\n").slice(0, 4).join("\n"));
    await runSchedule();
    expect(world.asked).toEqual([]);
  });
});

describe("taste.md", () => {
  const written = () => world.commits.filter((message) => message === "taste.md").length;

  it("is written from the owner's saves", async () => {
    await runSchedule();
    expect(world.files.get("taste.md")).toContain("Maps made by hand");
  });

  it("is left alone when nothing was saved or turned down since", async () => {
    await runSchedule();
    await runSchedule();
    expect(written()).toBe(1);
  });

  it("is rewritten after the owner turns something down", async () => {
    await runSchedule();
    world.files.set("nah.md", "- [Clock](<https://example.net/clock>)\n");
    await runSchedule();
    expect(written()).toBe(2);
  });

  it("is rewritten after the owner adds a why to an old link", async () => {
    await runSchedule();
    world.files.set("index.md", INDEX.replace("why: drawn by hand", "why: the ink bleeds"));
    await runSchedule();
    expect(written()).toBe(2);
  });

  it("follows what the owner says about themselves, and never edits it", async () => {
    const me = "# Me\n\n- meditation\n";
    await runSchedule();
    world.asked.length = 0;
    world.files.set("me.md", me);
    await runSchedule();
    expect(written()).toBe(2);
    expect(world.asked.map(({ messages }) => JSON.stringify(messages).includes("meditation"))).toEqual([true, true]);
    expect(world.files.get("me.md")).toBe(me);
  });

  it("is refused when it cites a save that does not exist, without costing the postcard", async () => {
    taste = "- Loves boats. [Boats](links/boats.md)";
    await runSchedule();
    expect(world.files.has("taste.md")).toBe(false);
    expect(postcards()).toHaveLength(1);
  });
});
