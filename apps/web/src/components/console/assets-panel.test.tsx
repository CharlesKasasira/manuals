import { describe, expect, it } from "vitest";
import type { Asset } from "@/lib/types";
import { filterFiles, scanLabel } from "./assets-panel";

const image: Asset = {
  id: "one", fileName: "image.png", kind: "image", visibility: "public", sizeBytes: 300,
  createdAt: "2026-05-26T08:00:00Z", uploadedBy: { id: "user", name: "Alex", email: "alex@example.test" }
};
const files: Asset[] = [
  image,
  { ...image, id: "two", visibility: "internal", sizeBytes: 100, createdAt: "2026-05-27T08:00:00Z" },
  { ...image, id: "three", kind: "document", fileName: "Guide.pdf", sizeBytes: 200, uploadedBy: null }
];

describe("Files", () => {
  it("keeps same-name files distinct and combines uploader, name and access filters", () => {
    expect(filterFiles(files, "  alex PNG ", "", "newest").map(file => file.id)).toEqual(["two", "one"]);
    expect(filterFiles(files, "alex", "public", "size")).toEqual([image]);
    expect(filterFiles(files, "Guide", "internal", "name")).toEqual([]);
  });

  it("sorts without changing the query cache", () => {
    expect(filterFiles(files, "", "", "size").map(file => file.sizeBytes)).toEqual([300, 200, 100]);
    expect(filterFiles(files, "", "", "name")[0].fileName).toBe("Guide.pdf");
    expect(filterFiles(files, "", "", "oldest").at(-1)?.id).toBe("two");
    expect(files.map(file => file.id)).toEqual(["one", "two", "three"]);
  });

  it("distinguishes a skipped scan from a clean verdict", () => {
    expect(scanLabel({ ...image, scanStatus: "clean", scanDetails: { verdict: "skipped" } })).toBe("Not scanned");
    expect(scanLabel({ ...image, scanStatus: "clean" })).toBe("Clean");
    expect(scanLabel({ ...image, scanStatus: "flagged" })).toBe("Flagged");
    expect(scanLabel(image)).toBe("Scan pending");
  });
});
