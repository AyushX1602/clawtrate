// How many of a waiting message's files show under its words (`ShelfFiles`), by their widths alone.
import { describe, expect, it } from "vitest";
import { filesThatFit } from "../src/ShelfFiles.tsx";

const row = { more: 40, gap: 10, room: 200 };

describe("#ISSUE: the files under a waiting message", () => {
  it("#ISSUE: all show when they stand in two lines", () => {
    expect(filesThatFit([200], row)).toBe(1);
    expect(filesThatFit([95, 95, 95, 95], row)).toBe(4);
  });

  it("#ISSUE: with more than two lines, the last ones give way to their number", () => {
    // Two and one, and the number beside it.
    expect(filesThatFit([95, 95, 95, 95, 95], row)).toBe(3);
    expect(filesThatFit([60, 60, 60, 60, 60, 60, 60], row)).toBe(5);
    expect(
      filesThatFit(
        Array.from({ length: 20 }, () => 95),
        row,
      ),
    ).toBe(3);
  });

  it("#ISSUE: one wider than the row counts as a line, and the first always shows", () => {
    expect(filesThatFit([500, 500], row)).toBe(2);
    expect(filesThatFit([500, 500, 500], row)).toBe(1);
    expect(filesThatFit([500, 60, 60, 60, 60], row)).toBe(3);
  });
});
