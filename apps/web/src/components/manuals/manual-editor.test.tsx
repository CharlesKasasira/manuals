import { describe, expect, it } from "vitest";
import { clipboardImageFiles, slashCommandsForQuery } from "./rich-manual-editor";
import { documentHtml, hasContent } from "@/lib/manual-content";
import type { ManualPage } from "@/lib/types";

describe("slashCommandsForQuery", () => {
  it("returns the core authoring blocks with an empty query", () => {
    const labels = slashCommandsForQuery("").map((command) => command.label);

    expect(labels).toEqual(expect.arrayContaining(["Code Block", "Mermaid diagram", "Callout Block", "Add Image", "Insert Table"]));
  });

  it("matches commands by label and keyword", () => {
    expect(slashCommandsForQuery("warn").map((command) => command.id)).toEqual(["warning"]);
    expect(slashCommandsForQuery("flowchart").map((command) => command.id)).toEqual(["diagram"]);
    expect(slashCommandsForQuery("playground").map((command) => command.id)).toEqual(["code", "tabs"]);
  });
});

describe("clipboardImageFiles", () => {
  it("returns pasted images once across files and items", () => {
    const image = new File(["image"], "screenshot.png", { type: "image/png", lastModified: 1 });
    const text = new File(["text"], "notes.txt", { type: "text/plain", lastModified: 1 });
    const clipboardData = {
      files: [image, text],
      items: [
        { kind: "file", getAsFile: () => image },
        { kind: "string", getAsFile: () => null }
      ]
    } as unknown as DataTransfer;

    expect(clipboardImageFiles(clipboardData)).toEqual([image]);
  });
});

const page = (id: string, title: string, sortOrder: number, parentId: string | null = null, children: ManualPage[] = []): ManualPage => ({
  id,
  manualId: "manual-1",
  title,
  slug: id,
  sortOrder,
  parentId,
  status: "draft",
  children
});

describe("continuous manual", () => {
  it("combines nested sections in reading order with stable links", () => {
    const child = { ...page("b", "Safety", 1, "a"), draftContentHtml: "<p>Check</p>" };
    const root = { ...page("a", "A & B", 1, null, [child]), publishedMarkdown: "Start" };
    expect(documentHtml([root])).toBe('<h2 id="page-a">A &amp; B</h2><p>Start</p><h3 id="page-b">Safety</h3><p>Check</p>');
  });

  it("keeps an intentionally cleared draft empty", () => {
    expect(documentHtml([{ ...page("__document", "Manual", 0), draftContentHtml: "", publishedContentHtml: "Old text" }])).toBe("");
    expect(hasContent("<div>&nbsp;<br></div>")).toBe(false);
    expect(hasContent('<img src="image.png">')).toBe(true);
  });
});
