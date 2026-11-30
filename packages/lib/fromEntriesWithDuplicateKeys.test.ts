import { describe, expect, it } from "vitest";

import { fromEntriesWithDuplicateKeys } from "./fromEntriesWithDuplicateKeys";

const toIterator = (entries: [string, string][]): IterableIterator<[string, string]> =>
  entries[Symbol.iterator]();

describe("fromEntriesWithDuplicateKeys", () => {
  it("returns an empty object when entries is null", () => {
    expect(fromEntriesWithDuplicateKeys(null)).toEqual({});
  });

  it("returns an empty object for an empty iterator", () => {
    expect(fromEntriesWithDuplicateKeys(toIterator([]))).toEqual({});
  });

  it("maps unique keys to string values", () => {
    const result = fromEntriesWithDuplicateKeys(
      toIterator([
        ["a", "1"],
        ["b", "2"],
      ])
    );
    expect(result).toEqual({ a: "1", b: "2" });
  });

  it("collects two values for a duplicated key into an array", () => {
    const result = fromEntriesWithDuplicateKeys(
      toIterator([
        ["a", "1"],
        ["a", "2"],
      ])
    );
    expect(result).toEqual({ a: ["1", "2"] });
  });

  it("appends further duplicate values in insertion order", () => {
    const result = fromEntriesWithDuplicateKeys(
      toIterator([
        ["a", "1"],
        ["b", "x"],
        ["a", "2"],
        ["a", "3"],
      ])
    );
    expect(result).toEqual({ a: ["1", "2", "3"], b: "x" });
  });

  it("keeps duplicate identical values", () => {
    const result = fromEntriesWithDuplicateKeys(
      toIterator([
        ["a", "same"],
        ["a", "same"],
      ])
    );
    expect(result).toEqual({ a: ["same", "same"] });
  });

  it("handles empty string keys and values", () => {
    const result = fromEntriesWithDuplicateKeys(
      toIterator([
        ["", ""],
        ["", "v"],
        ["k", ""],
      ])
    );
    expect(result).toEqual({ "": ["", "v"], k: "" });
  });

  it("does not split comma-containing or bracketed keys/values", () => {
    const result = fromEntriesWithDuplicateKeys(
      toIterator([
        ["user[name]", "a,b"],
        ["user[name]", "c"],
      ])
    );
    expect(result).toEqual({ "user[name]": ["a,b", "c"] });
  });

  it("works with URLSearchParams entries", () => {
    const params = new URLSearchParams("a=1&b=2&a=3&c=");
    expect(fromEntriesWithDuplicateKeys(params.entries())).toEqual({ a: ["1", "3"], b: "2", c: "" });
  });

  it("does not treat inherited Object.prototype keys as existing", () => {
    const result = fromEntriesWithDuplicateKeys(toIterator([["toString", "x"]]));
    expect(result.toString).toBe("x");
  });

  it("returns a new object on each call", () => {
    const first = fromEntriesWithDuplicateKeys(null);
    const second = fromEntriesWithDuplicateKeys(null);
    expect(first).not.toBe(second);
  });
});
