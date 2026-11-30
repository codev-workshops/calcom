import { describe, expect, it } from "vitest";

import notEmpty from "./notEmpty";

describe("notEmpty", () => {
  it("returns false for null", () => {
    expect(notEmpty(null)).toBe(false);
  });

  it("returns false for undefined", () => {
    expect(notEmpty(undefined)).toBe(false);
  });

  it("returns true for non-empty strings", () => {
    expect(notEmpty("hello")).toBe(true);
    expect(notEmpty(" ")).toBe(true);
  });

  it("returns true for non-zero numbers", () => {
    expect(notEmpty(1)).toBe(true);
    expect(notEmpty(-1)).toBe(true);
    expect(notEmpty(Infinity)).toBe(true);
  });

  it("returns true for true", () => {
    expect(notEmpty(true)).toBe(true);
  });

  it("returns false for other falsy values (empty string, 0, -0, NaN, false, 0n)", () => {
    expect(notEmpty("")).toBe(false);
    expect(notEmpty(0)).toBe(false);
    expect(notEmpty(-0)).toBe(false);
    expect(notEmpty(NaN)).toBe(false);
    expect(notEmpty(false)).toBe(false);
    expect(notEmpty(BigInt(0))).toBe(false);
  });

  it("returns true for empty objects and arrays", () => {
    expect(notEmpty({})).toBe(true);
    expect(notEmpty([])).toBe(true);
  });

  it("returns true for nested structures containing empty values", () => {
    expect(notEmpty({ a: { b: null } })).toBe(true);
    expect(notEmpty([[undefined], [null]])).toBe(true);
  });

  it("returns true for functions, dates and symbols", () => {
    expect(notEmpty(() => undefined)).toBe(true);
    expect(notEmpty(new Date(0))).toBe(true);
    expect(notEmpty(Symbol("s"))).toBe(true);
  });

  it("filters null and undefined out of an array and narrows the type", () => {
    const input: (string | null | undefined)[] = ["a", null, "b", undefined, "c"];
    const result: string[] = input.filter(notEmpty);
    expect(result).toEqual(["a", "b", "c"]);
  });

  it("returns an empty array when filtering an empty array", () => {
    const input: (number | null)[] = [];
    expect(input.filter(notEmpty)).toEqual([]);
  });

  it("returns an empty array when all items are null or undefined", () => {
    const input: (number | null | undefined)[] = [null, undefined, null];
    expect(input.filter(notEmpty)).toEqual([]);
  });

  it("preserves duplicates and order when filtering", () => {
    const input: (string | null)[] = ["a", null, "a", "b", null, "a"];
    expect(input.filter(notEmpty)).toEqual(["a", "a", "b", "a"]);
  });

  it("keeps object references intact when filtering nested structures", () => {
    const obj = { nested: { value: 1 } };
    const input: (typeof obj | null)[] = [null, obj, null];
    const result = input.filter(notEmpty);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(obj);
  });

  it("also removes falsy primitives like 0 and empty string when filtering", () => {
    const input: (number | string | null)[] = [0, 1, "", "x", null];
    expect(input.filter(notEmpty)).toEqual([1, "x"]);
  });
});
