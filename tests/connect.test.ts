import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { createWorld } from "./world.ts";
import type { World } from "./world.ts";

let world: World;

async function visit(init?: RequestInit, settings: Partial<Env> = {}): Promise<{ status: number; text: string }> {
  const ctx = createExecutionContext();
  const request = new Request<unknown, IncomingRequestCfProperties>("https://to.example/connect", init as RequestInit<IncomingRequestCfProperties>);
  const response = await worker.fetch(request, { ...env, ...settings }, ctx);
  await waitOnExecutionContext(ctx);
  return { status: response.status, text: await response.text() };
}

const submit = (secret = "hook-secret", settings: Partial<Env> = {}) =>
  visit({ method: "POST", body: new URLSearchParams({ secret }) }, settings);

const methods = () => world.sent.map(({ method }) => method);

beforeEach(() => {
  world = createWorld({ "README.md": "# taste" });
});

describe("the connect page", () => {
  it("asks for the secret and does nothing until it gets it", async () => {
    expect((await visit()).text).toContain("<form");
    expect(world.sent).toEqual([]);
  });

  it("turns away a wrong secret", async () => {
    expect((await submit("wrong")).status).toBe(403);
    expect(world.sent).toEqual([]);
    expect(world.commits).toEqual([]);
  });

  it("points Telegram at this address, one message at a time, and greets the owner", async () => {
    const { status, text } = await submit();
    expect(text).toBe("connected. send your bot a link.\n");
    expect(status).toBe(200);
    expect(world.sent.find(({ method }) => method === "setWebhook")).toMatchObject({
      url: "https://to.example/telegram",
      secret_token: "hook-secret",
      allowed_updates: ["message", "callback_query"],
      max_connections: 1,
    });
    expect(methods()).toEqual(["setWebhook", "setMyCommands", "sendMessage"]);
  });

  it("adds the starter taste page to a new collection", async () => {
    await submit();
    expect(world.files.get("taste.md")).toContain("check this page is current before you use it");
  });

  it("never touches a taste page that is already there", async () => {
    world.files.set("taste.md", "mine");
    await submit();
    expect(world.files.get("taste.md")).toBe("mine");
    expect(world.commits).toEqual([]);
  });
});

describe("when a setting is wrong, the connect page says which and leaves Telegram alone", () => {
  it.each<[string, () => Partial<Env> | void, string]>([
    ["a setting is empty", () => ({ GITHUB_REPO: "" }), "GITHUB_REPO"],
    ["GitHub refuses the token", () => ({ GITHUB_TOKEN: "expired" }), "GITHUB_TOKEN"],
    ["the collection is public", () => void (world.isPublic = true), "owner/taste is public"],
    ["the token can read but not write", () => void (world.readOnly = true), "GITHUB_TOKEN"],
    ["the Claude key is wrong", () => ({ ANTHROPIC_API_KEY: "bad" }), "ANTHROPIC_API_KEY"],
  ])("%s", async (_reason, arrange, named) => {
    const { status, text } = await submit("hook-secret", arrange() ?? {});
    expect(status).toBe(400);
    expect(text).toContain(named);
    expect(text).not.toMatch(/hook-secret|github-token|claude-key|bot-token/);
    expect(world.sent).toEqual([]);
    expect(world.commits).toEqual([]);
  });
});
