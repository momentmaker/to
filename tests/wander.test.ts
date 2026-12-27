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

const MONDAY = new Date("2026-12-28T15:00:00Z");
const THURSDAY = new Date("2026-12-31T15:00:00Z");

async function runSchedule(scheduledTime = MONDAY) {
  await worker.scheduled(createScheduledController({ scheduledTime }), env);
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

  it("neither start from nor lead back to what the owner moved on from", async () => {
    const over = "- [Crypto](links/crypto.md) <https://example.com/crypto> (not anymore) why: old love";
    world.files.set("index.md", `${INDEX}${over}\n`.replace(/links\/map-[2-5]\.md\) <[^>]+>/g, "$& (not anymore)"));
    find = { ...find, because: ["links/crypto.md"] };
    await runSchedule();
    const asked = JSON.stringify(world.asked[0]?.messages);
    const part = (tag: string) => asked.split(`<${tag}>`)[1]?.split(`</${tag}>`)[0] ?? "";
    expect(part("seeds")).toContain("Map 1");
    expect(part("seeds")).not.toMatch(/Crypto|Map 2/);
    expect(part("turned_down")).toContain("Crypto");
    expect(postcards()).toEqual([]);
  });

  it("lean on what their links grew into", async () => {
    world.files.set("fruit.md", "- Densha grew from a train map");
    await runSchedule();
    expect(JSON.stringify(world.asked[0]?.messages)).toContain("Densha grew from a train map");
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

describe("old friends, on Thursdays", () => {
  const OLD = "links/2026-06-16-rabbit-hole.md";
  const entry = (path: string, n: number, rest = "") => `- [Page ${n}](${path}) <https://example.com/old/${n}>${rest}`;
  const recent = [1, 2, 3, 4, 5].map((n) => entry(`links/2026-12-2${n}-page.md`, n));

  beforeEach(() => {
    world.files.set("index.md", `# Links\n\n${[entry(OLD, 9, " why: totally forgot about this"), ...recent].join("\n")}\n`);
    world.claude = () => JSON.stringify({ path: OLD, line: "it kept your place." });
  });

  it("bring back an old save, with its date and the owner's own words", async () => {
    await runSchedule(THURSDAY);
    expect(postcards()[0]?.text).toBe(
      'an old friend: <a href="https://example.com/old/9">Page 9</a>\nit kept your place.\n\nyou saved it on 2026-06-16.\nyou said: totally forgot about this',
    );
    expect(postcards()[0]?.reply_markup?.inline_keyboard[0]?.map(({ callback_data }) => callback_data)).toEqual(["still", "over"]);
    expect(world.asked[0]?.tools).toBeUndefined();
  });

  it("do not offer the same save two weeks running", async () => {
    const olds = [1, 2, 3, 4].map((n) => entry(`links/2026-06-1${n}-old.md`, 10 + n));
    world.files.set("index.md", `# Links\n\n${[...olds, ...recent].join("\n")}\n`);
    const offered = async (when: Date): Promise<string[]> => {
      world.asked.length = 0;
      await runSchedule(when);
      const old = JSON.stringify(world.asked[0]?.messages).split("<old_saves>")[1]?.split("</old_saves>")[0] ?? "";
      return old.match(/links\/[\w-]+\.md/g) ?? [];
    };
    const first = await offered(THURSDAY);
    const second = await offered(new Date(THURSDAY.getTime() + 7 * 24 * 60 * 60 * 1000));
    expect(first.length).toBeGreaterThan(0);
    expect(second.length).toBeGreaterThan(0);
    expect(second.filter((path) => first.includes(path))).toEqual([]);
  });

  it("fit in one Telegram message however much the owner once wrote", async () => {
    world.files.set("index.md", `# Links\n\n${[entry(OLD, 9, ` why: ${"so much to say ".repeat(400)}`), ...recent].join("\n")}\n`);
    await runSchedule(THURSDAY);
    expect(postcards()[0]?.text?.length).toBeLessThan(1000);
  });

  it("are not sent when the AI names a save that is not old", async () => {
    world.claude = () => JSON.stringify({ path: "links/2026-12-21-page.md", line: "hm." });
    await runSchedule(THURSDAY);
    expect(postcards()).toEqual([]);
  });

  it.each(["(still)", "(not anymore)"])("give way to a new find once every old save is answered: %s", async (mark) => {
    world.files.set("index.md", `# Links\n\n${[entry(OLD, 9, ` ${mark}`), ...recent].join("\n")}\n`);
    world.claude = () => JSON.stringify({ ...find, because: ["links/2026-12-21-page.md"] });
    await runSchedule(THURSDAY);
    expect(postcards()[0]?.text).toContain("The Tide Clock");
  });
});
