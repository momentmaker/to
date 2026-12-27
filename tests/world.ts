import { setupNetwork } from "@msw/cloudflare";
import { http, HttpResponse } from "msw";

export const network = setupNetwork();

export const PARAGRAPH =
  "Each block was carved from cherry wood, and the printer lined up every color by eye before pressing the paper down by hand. ";

export function servePage(url: string, html: string, init: ResponseInit = {}) {
  network.use(http.get(url, () => HttpResponse.html(html, init)));
}

export function serveArticle(url: string, title: string) {
  servePage(url, `<html><head><title>${title}</title></head><body><article><p>${PARAGRAPH.repeat(3)}</p></article></body></html>`);
}

export function serveHackerNews(items: Record<number, object>) {
  network.use(
    http.get("https://hacker-news.firebaseio.com/v0/item/:file", ({ params }) =>
      HttpResponse.json(items[parseInt(String(params.file))] ?? null),
    ),
  );
}

interface Sent {
  method: string;
  text?: string;
  reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] };
}

interface Asked {
  system: string;
  messages: { role: string; content: unknown }[];
  tools?: { type: string }[];
}

export interface World {
  files: Map<string, string>;
  commits: string[];
  sent: Sent[];
  asked: Asked[];
  /** What Claude says next. A function can throw to stand for an outage. */
  claude: (request: Asked) => string;
  /** Runs once, just before the next commit lands, to stand for someone else pushing first. */
  beforeCommit?: () => void;
  /** The next commit lands, but GitHub answers with an error. */
  failAfterCommit?: boolean;
  telegramDown?: boolean;
  readOnly?: boolean;
  isPublic?: boolean;
  /** What the browser sees at each address. Anything else fails to load. */
  sights: Record<string, { status?: number; html?: string; picture?: string; neverLoaded?: boolean; busyFirst?: boolean }>;
  looked: string[];
}

export const PICTURE = btoa("\xff\xd8 a jpeg");

export function browserFor(world: World): BrowserRun {
  return {
    async quickAction(_action: string, { url }: { url: string }) {
      world.looked.push(url);
      const sight = world.sights[url];
      if (!sight) return Response.json({ success: false, errors: [{ message: "could not load" }] }, { status: 422 });
      if (sight.busyFirst) {
        sight.busyFirst = false;
        return Response.json({ success: false }, { status: 429, headers: { "retry-after": "0" } });
      }
      const { status = 200, html = "", picture = PICTURE } = sight;
      const finalUrl = sight.neverLoaded ? undefined : url;
      return Response.json({ success: true, result: { content: html, screenshot: picture }, meta: { status, title: "", finalUrl } });
    },
  } as unknown as BrowserRun;
}

const isPicture = (path: string) => path.endsWith(".jpg");
const fromBase64 = (contents: string) => new TextDecoder().decode(Uint8Array.from(atob(contents), (c) => c.charCodeAt(0)));

export function createWorld(files: Record<string, string> = {}): World {
  const world: World = {
    files: new Map(Object.entries(files)),
    commits: [],
    sent: [],
    asked: [],
    sights: {},
    looked: [],
    claude: () => "another hand-made thing, like the last one.",
  };
  const head = () => `commit-${world.commits.length}`;

  network.use(
    http.post("https://api.telegram.org/bot-token/:method", () => HttpResponse.json({ ok: false }, { status: 404 })),
    http.post("https://api.telegram.org/botbot-token/:method", async ({ request, params }) => {
      if (world.telegramDown) return HttpResponse.json({ ok: false }, { status: 502 });
      world.sent.push({ method: String(params.method), ...((await request.json()) as object) });
      return HttpResponse.json({ ok: true, result: {} });
    }),
    http.post("https://api.github.com/graphql", async ({ request }) => {
      if (request.headers.get("authorization") !== "Bearer github-token") return HttpResponse.json({ message: "Bad credentials" }, { status: 401 });
      const { variables } = (await request.json()) as { variables: Record<string, any> };
      if (variables.input) {
        world.beforeCommit?.();
        world.beforeCommit = undefined;
        const { expectedHeadOid, fileChanges, message } = variables.input;
        if (world.readOnly) return HttpResponse.json({ data: null, errors: [{ type: "FORBIDDEN", message: "Resource not accessible by personal access token" }] });
        if (expectedHeadOid !== head()) return HttpResponse.json({ data: null, errors: [{ type: "STALE_DATA", message: "branch moved" }] });
        for (const { path, contents } of fileChanges.additions) world.files.set(path, isPicture(path) ? contents : fromBase64(contents));
        if (fileChanges.deletions.some(({ path }: { path: string }) => !world.files.has(path))) {
          return HttpResponse.json({ data: null, errors: [{ type: "UNPROCESSABLE", message: "A path was requested for deletion which does not exist" }] });
        }
        for (const { path } of fileChanges.deletions) world.files.delete(path);
        world.commits.push(message.headline);
        if (world.failAfterCommit) {
          world.failAfterCommit = false;
          return new HttpResponse(null, { status: 502 });
        }
        return HttpResponse.json({ data: { createCommitOnBranch: { commit: { oid: head() } } } });
      }
      if (variables.expression) {
        const text = world.files.get(variables.expression.split(":").slice(1).join(":"));
        const isBinary = isPicture(variables.expression);
        return HttpResponse.json({ data: { repository: { object: text === undefined ? null : { text: isBinary ? null : text, isTruncated: false } } } });
      }
      return HttpResponse.json({ data: { repository: { isPrivate: !world.isPublic, ref: { target: { oid: head() } } } } });
    }),
    http.get("https://api.anthropic.com/v1/models/:id", ({ request, params }) =>
      request.headers.get("authorization") === "Bearer claude-key"
        ? HttpResponse.json({ type: "model", id: params.id, display_name: "Claude", created_at: "2026-12-01T00:00:00Z" })
        : HttpResponse.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 }),
    ),
    http.post("https://api.anthropic.com/v1/messages", async ({ request }) => {
      const asked = (await request.json()) as Asked;
      world.asked.push(asked);
      try {
        return HttpResponse.json({
          id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", stop_reason: "end_turn", stop_sequence: null,
          content: [{ type: "text", text: world.claude(asked) }],
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      } catch {
        return HttpResponse.json({ type: "error", error: { type: "invalid_request_error", message: "out of credit" } }, { status: 400 });
      }
    }),
  );
  return world;
}

export const linkFiles = (world: World) => [...world.files.keys()].filter((path) => path.startsWith("links/") && !isPicture(path));
