import { describe, expect, it } from "vitest";

import { isEqual } from "./isEqual";

describe("isEqual", () => {
  describe("primitives", () => {
    it("returns true for identical primitives", () => {
      expect(isEqual(1, 1)).toBe(true);
      expect(isEqual("a", "a")).toBe(true);
      expect(isEqual(true, true)).toBe(true);
    });

    it("returns false for different primitives", () => {
      expect(isEqual(1, 2)).toBe(false);
      expect(isEqual("a", "b")).toBe(false);
      expect(isEqual(true, false)).toBe(false);
    });

    it("does not coerce types", () => {
      expect(isEqual(1, "1")).toBe(false);
      expect(isEqual(0, false)).toBe(false);
      expect(isEqual("", false)).toBe(false);
    });

    it("treats NaN as not equal to NaN", () => {
      expect(isEqual(Number.NaN, Number.NaN)).toBe(false);
    });

    it("treats 0 and -0 as equal", () => {
      expect(isEqual(0, -0)).toBe(true);
    });
  });

  describe("null and undefined", () => {
    it("returns true when both are null or both are undefined", () => {
      expect(isEqual(null, null)).toBe(true);
      expect(isEqual(undefined, undefined)).toBe(true);
    });

    it("returns false when comparing null with undefined", () => {
      expect(isEqual(null, undefined)).toBe(false);
      expect(isEqual(undefined, null)).toBe(false);
    });

    it("returns false when only one side is null or undefined", () => {
      expect(isEqual(null, {})).toBe(false);
      expect(isEqual({}, null)).toBe(false);
      expect(isEqual(undefined, 0)).toBe(false);
      expect(isEqual([], undefined)).toBe(false);
    });
  });

  describe("arrays", () => {
    it("returns true for empty arrays", () => {
      expect(isEqual([], [])).toBe(true);
    });

    it("returns true for arrays with the same elements in the same order", () => {
      expect(isEqual([1, "a", null], [1, "a", null])).toBe(true);
    });

    it("returns false for arrays with different lengths", () => {
      expect(isEqual([1, 2], [1, 2, 3])).toBe(false);
    });

    it("returns false for arrays with the same elements in a different order", () => {
      expect(isEqual([1, 2, 3], [3, 2, 1])).toBe(false);
    });

    it("compares duplicates by position", () => {
      expect(isEqual([1, 1, 2], [1, 1, 2])).toBe(true);
      expect(isEqual([1, 1, 2], [1, 2, 2])).toBe(false);
    });

    it("compares nested arrays deeply", () => {
      expect(isEqual([1, [2, [3]]], [1, [2, [3]]])).toBe(true);
      expect(isEqual([1, [2, [3]]], [1, [2, [4]]])).toBe(false);
    });

    it("returns true for the same array reference", () => {
      const arr = [1, 2, 3];
      expect(isEqual(arr, arr)).toBe(true);
    });
  });

  describe("objects", () => {
    it("returns true for empty objects", () => {
      expect(isEqual({}, {})).toBe(true);
    });

    it("returns true for objects with the same keys and values regardless of key order", () => {
      expect(isEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    });

    it("returns false for objects with different values", () => {
      expect(isEqual({ a: 1 }, { a: 2 })).toBe(false);
    });

    it("returns false for objects with a different number of keys", () => {
      expect(isEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
      expect(isEqual({ a: 1, b: 2 }, { a: 1 })).toBe(false);
    });

    it("returns false for objects with the same key count but different keys", () => {
      expect(isEqual({ a: 1 }, { b: 1 })).toBe(false);
    });

    it("distinguishes a missing key from a key set to undefined", () => {
      expect(isEqual({ a: undefined, b: 1 }, { b: 1, c: 2 })).toBe(false);
    });

    it("compares nested objects deeply", () => {
      const a = { user: { id: 1, tags: ["x", "y"], meta: { active: true } } };
      const b = { user: { id: 1, tags: ["x", "y"], meta: { active: true } } };
      const c = { user: { id: 1, tags: ["x", "z"], meta: { active: true } } };
      expect(isEqual(a, b)).toBe(true);
      expect(isEqual(a, c)).toBe(false);
    });

    it("compares arrays of objects deeply", () => {
      expect(isEqual([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])).toBe(true);
      expect(isEqual([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 3 }])).toBe(false);
    });

    it("ignores inherited properties", () => {
      const proto = { inherited: 1 };
      const withProto = Object.create(proto) as Record<string, unknown>;
      withProto.own = 2;
      expect(isEqual(withProto, { own: 2 })).toBe(true);
    });
  });

  describe("mixed types", () => {
    it("returns false when comparing an object with a primitive", () => {
      expect(isEqual({}, 0)).toBe(false);
      expect(isEqual("a", { 0: "a" })).toBe(false);
    });

    it("treats an array and an object with matching index keys as equal", () => {
      expect(isEqual([1, 2], { 0: 1, 1: 2 })).toBe(true);
    });

    it("treats an empty array and an empty object as equal", () => {
      expect(isEqual([], {})).toBe(true);
    });
  });
});
