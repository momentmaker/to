export interface Sight {
  html: string;
  /** A JPEG, in base64. */
  picture: string;
}

export type Look = (url: string) => Promise<Sight | undefined>;

/** Every page here has the site's own look, so a picture would say nothing about what was saved. */
const LOOK_ALIKES = ["news.ycombinator.com", "reddit.com", "x.com", "twitter.com", "xcancel.com", "github.com", "youtube.com", "youtu.be"];
const LOAD_TIMEOUT_MS = 10_000;
const SETTLE_MS = 2_000;
const GIVE_UP_MS = 18_000;
/** Cloudflare's free plan allows one look every 10 seconds. */
const BUSY_WAIT_S = 10;

function snapshot(env: Env, url: string): Promise<Response> {
  return env.BROWSER.quickAction("snapshot", {
    url,
    viewport: { width: 1280, height: 800 },
    gotoOptions: { waitUntil: "load", timeout: LOAD_TIMEOUT_MS },
    waitForTimeout: SETTLE_MS,
    screenshotOptions: { type: "jpeg", quality: 70 },
  });
}

async function photograph(env: Env, url: string): Promise<Sight> {
  let response = await snapshot(env, url);
  if (response.status === 429) {
    await scheduler.wait(Number(response.headers.get("retry-after") ?? BUSY_WAIT_S) * 1000);
    response = await snapshot(env, url);
  }
  if (!response.ok) throw new Error(`the browser answered ${response.status}`);
  const { result, meta } = await response.json<BrowserRunSnapshotSuccessResponse>();
  const loaded = meta.finalUrl && meta.status >= 200 && meta.status < 300;
  if (!loaded || !result.screenshot) throw new Error(`the page answered ${meta.status}`);
  return { html: result.content ?? "", picture: result.screenshot };
}

export async function look(env: Env, url: string): Promise<Sight | undefined> {
  const { hostname } = new URL(url);
  if (LOOK_ALIKES.some((site) => hostname === site || hostname.endsWith(`.${site}`))) return undefined;
  try {
    return await Promise.race([photograph(env, url), scheduler.wait(GIVE_UP_MS).then(() => undefined)]);
  } catch (error) {
    console.warn("no picture", { url, error: String(error) });
    return undefined;
  }
}
