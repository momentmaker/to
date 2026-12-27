import { describe, expect, it } from "vitest";
import { convert } from "../scripts/migrate.ts";
import { entries, parseLink } from "../src/links.ts";

interface Capture {
  id: number;
  url: string;
  title?: string;
  raw?: string;
  whys?: string[];
  kind?: string;
}

function capture({ id, url, title, raw = url, whys = [], kind = "url" }: Capture) {
  const why = whys.map((text) => `> _2026-07-08T17:23:47Z_\n>\n> ${text.replaceAll("\n", "\n> ")}`).join("\n\n");
  const summary = title ? "> a quote\n\na summary.\n\n---\n\n" : "";
  return {
    path: `2026-w28/2026-07-08-${id}${title ? "" : "-bare"}.md`,
    text: `+++
id = ${id}
kind = "${kind}"
captured_at = "2026-07-08T17:23:${String(id).padStart(2, "0")}Z"
url = "${url}"
${title ? `title = "${title}"\n` : ""}tags = [
    "map",
]
+++

${summary}${raw}
${why ? `\n## why?\n\n${why}\n` : ""}`,
  };
}

function migrated(files: ReturnType<typeof capture>[], pages = new Map<number, string>()) {
  const written = convert(files, pages);
  const saved = entries(written["index.md"]!);
  return { saved, links: saved.map(({ path }) => parseLink(written[path]!)) };
}

describe("moving v1 links", () => {
  it("carries over the link, the owner's words, the thread and where the old file is", () => {
    const thread = "https://news.ycombinator.com/item?id=1";
    const { links } = migrated([capture({ id: 1, url: "https://a.com/x", title: "Trains", raw: thread, whys: ["for jivx\nmaybe", "with lofi"] })]);
    expect(links).toEqual([
      {
        url: "https://a.com/x",
        title: "Trains",
        saved: "2026-07-08T17:23:01Z",
        discussion: thread,
        archive: "2026-w28/2026-07-08-1.md",
        why: "for jivx\nmaybe\n\nwith lofi",
        text: "",
      },
    ]);
  });

  it("drops the title v1 invented for a page it never read", () => {
    const url = "https://x.com/cobie/status/1";
    const { links } = migrated([capture({ id: 1, url, title: "Shark Recovery" }), capture({ id: 1, url, whys: ["cobie podcast"] })]);
    expect(links).toEqual([{ url, title: "x.com/cobie/status/1", saved: "2026-07-08T17:23:01Z", why: "cobie podcast", text: "" }]);
  });

  it("uses the page text from the old database when it is given", () => {
    const { links } = migrated([capture({ id: 1, url: "https://a.com/x", title: "Trains" })], new Map([[1, "the whole page"]]));
    expect(links[0]?.text).toBe("the whole page");
  });

  it("joins a link that was saved twice", () => {
    const url = "https://a.com/x";
    const { links } = migrated([capture({ id: 1, url, title: "Trains", whys: ["one"] }), capture({ id: 2, url, title: "Trains", whys: ["two"] })]);
    expect(links).toHaveLength(1);
    expect(links[0]?.why).toBe("one\n\ntwo");
  });

  it("lists links oldest first and leaves everything else alone", () => {
    const { saved } = migrated([
      capture({ id: 3, url: "https://a.com/3", title: "Third" }),
      capture({ id: 2, url: "", kind: "reflection" }),
      capture({ id: 1, url: "https://a.com/1", title: "First" }),
    ]);
    expect(saved.map(({ title }) => title)).toEqual(["First", "Third"]);
  });
});
