export interface Sight {
  html: string;
  /** A JPEG, in base64. */
  picture: string;
}

export type Look = (url: string) => Promise<Sight | undefined>;

/** Every page here has the site's own look, so a picture would say nothing about what was saved. */
const LOOK_ALIKES = ["news.ycombinator.com", "reddit.com", "x.com", "twitter.com", "xcancel.com", "github.com", "youtube.com", "youtu.be"];
const LOAD_TIMEOUT_MS = 12_000;
const GIVE_UP_MS = 20_000;

async function photograph(env: Env, url: string): Promise<Sight | undefined> {
  const response = await env.BROWSER.quickAction("snapshot", {
    url,
    viewport: { width: 1280, height: 800 },
    gotoOptions: { waitUntil: "networkidle2", timeout: LOAD_TIMEOUT_MS },
    bestAttempt: true,
    screenshotOptions: { type: "jpeg", quality: 70 },
  });
  if (!response.ok) throw new Error(`the browser answered ${response.status}`);
  const { result, meta } = await response.json<BrowserRunSnapshotSuccessResponse>();
  const turnedAway = meta.status < 200 || meta.status >= 300;
  if (turnedAway || !result.screenshot) throw new Error(`the page answered ${meta.status}`);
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
