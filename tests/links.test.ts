import { describe, expect, it } from "vitest";
import { addEntry, cleanUrl, findEntry, freePath, parseLink, pastSaves, removeEntry, renderLink, setEntry } from "../src/links.ts";
import type { Link } from "../src/links.ts";

const link: Link = {
  url: "https://example.com/a",
  title: 'The "Great" Wave \\ 神奈川',
  saved: "2026-12-27T10:00:00Z",
  why: "first thought\n\nsecond thought",
  text: "one\n\n+++\n\ntwo",
};

describe("link files", () => {
  it("reads back exactly what it wrote", () => {
    expect(parseLink(renderLink(link))).toEqual(link);
  });

  it("escapes control characters so the front matter stays valid TOML", () => {
    expect(renderLink({ ...link, title: "a\u007fb\ud800" })).toContain('title = "a\\u007Fb\ufffd"');
  });
});

describe("the index", () => {
  it("finds an entry by its URL", () => {
    const index = addEntry("", "links/a.md", link);
    expect(findEntry(index, link.url)).toEqual({
      path: "links/a.md",
      title: link.title,
      url: link.url,
      note: { kind: "why", text: "first thought second thought" },
    });
  });

  it("survives brackets in a title", () => {
    const index = addEntry("", "links/a.md", { ...link, title: "[Show HN] a [b](c)" });
    expect(findEntry(index, link.url)?.path).toBe("links/a.md");
  });

  it("replaces a guess once the owner says why", () => {
    const guessed = addEntry("", "links/a.md", { ...link, why: undefined, guess: "a wave" });
    const index = setEntry(guessed, "links/a.md", { ...link, why: "the claws of the foam" });
    expect(index).toContain("why: the claws of the foam");
    expect(index).not.toContain("a wave");
  });

  it("removes only the named entry", () => {
    const two = addEntry(addEntry("", "links/a.md", link), "links/b.md", { ...link, url: "https://example.com/b" });
    const index = removeEntry(two, "links/a.md");
    expect(findEntry(index, link.url)).toBeUndefined();
    expect(findEntry(index, "https://example.com/b")).toBeDefined();
  });

  it("leaves what they have moved on from out of past saves", () => {
    const index = addEntry("", "links/a.md", { ...link, over: "2026-12-31" });
    expect(findEntry(index, link.url)?.mark).toBe("not anymore");
    expect(pastSaves(index)).toBe("");
  });

  it("hides guesses from past saves so the AI never learns from itself", () => {
    const index = addEntry("", "links/a.md", { ...link, why: undefined, guess: "secretly loves waves" });
    expect(pastSaves(index)).toContain("Great");
    expect(pastSaves(index)).not.toContain("secretly loves waves");
  });
});

describe("file names", () => {
  it("come from the date and title, keeping non-English letters", () => {
    expect(freePath("", { ...link, title: "Ride: 山手線 Line!" })).toBe("links/2026-12-27-ride-山手線-line.md");
  });

  it("fall back to the site when a title has no letters", () => {
    expect(freePath("", { ...link, title: "🙂" })).toBe("links/2026-12-27-example-com.md");
  });

  it("do not collide", () => {
    const same = { ...link, title: "Wave" };
    const index = addEntry("", freePath("", same), same);
    expect(freePath(index, same)).toBe("links/2026-12-27-wave-2.md");
  });
});

describe("cleaning URLs", () => {
  it("drops tracking parameters and keeps the rest", () => {
    expect(cleanUrl("https://example.com/a?id=1&utm_source=x&fbclid=y")).toBe("https://example.com/a?id=1");
  });

  it("adds a scheme to bare domains", () => {
    expect(cleanUrl("example.com/a")).toBe("https://example.com/a");
  });

  it("accepts a bare domain with a port", () => {
    expect(cleanUrl("example.com:8080/a")).toBe("https://example.com:8080/a");
  });

  it.each(["ftp://example.com", "mailto:me@example.com"])("refuses %s", (url) => {
    expect(() => cleanUrl(url)).toThrow();
  });
});
