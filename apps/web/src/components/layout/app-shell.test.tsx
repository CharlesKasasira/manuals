import { describe, expect, it } from "vitest";
import { visibleNavItemsForRole } from "./app-shell";

describe("workspace navigation", () => {
  it.each([
    [null, ["Manuals"]],
    ["user", ["Manuals"]],
    ["manager", ["Manuals", "Reviews", "Files"]],
    ["admin", ["Manuals", "Reviews", "Files", "Settings"]]
  ] as const)("shows only available destinations for %s", (role, expected) => {
    expect(visibleNavItemsForRole(role).map(item => item.label)).toEqual(expected);
  });
});
