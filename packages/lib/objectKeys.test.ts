import { describe, expect, expectTypeOf, it } from "vitest";

import defaultObjectKeys, { objectKeys } from "./objectKeys";

describe("objectKeys", () => {
  it("returns the keys of a flat object in insertion order", () => {
    expect(objectKeys({ a: 1, b: "two", c: true })).toEqual(["a", "b", "c"]);
  });

  it("returns an empty array for an empty object", () => {
    expect(objectKeys({})).toEqual([]);
  });

  it("returns only top-level keys for nested structures", () => {
    const obj = { outer: { inner: { deep: 1 } }, list: [1, 2] };
    expect(objectKeys(obj)).toEqual(["outer", "list"]);
  });

  it("includes keys whose values are null or undefined", () => {
    expect(objectKeys({ a: null, b: undefined })).toEqual(["a", "b"]);
  });

  it("does not produce duplicate keys when a key is reassigned", () => {
    const obj: Record<string, number> = { a: 1 };
    obj.a = 2;
    obj.b = 3;
    obj.a = 4;
    expect(objectKeys(obj)).toEqual(["a", "b"]);
  });

  it("orders integer-like keys numerically before string keys", () => {
    expect(objectKeys({ b: 1, 2: "x", a: 2, 1: "y" })).toEqual(["1", "2", "b", "a"]);
  });

  it("excludes symbol keys", () => {
    const sym = Symbol("hidden");
    expect(objectKeys({ [sym]: 1, visible: 2 })).toEqual(["visible"]);
  });

  it("excludes non-enumerable properties", () => {
    const obj = { visible: 1 };
    Object.defineProperty(obj, "hidden", { value: 2, enumerable: false });
    expect(objectKeys(obj)).toEqual(["visible"]);
  });

  it("excludes inherited properties", () => {
    const parent = { inherited: 1 };
    const child = Object.create(parent) as { own: number };
    child.own = 2;
    expect(objectKeys(child)).toEqual(["own"]);
  });

  it("works with objects that have no prototype", () => {
    const obj = Object.create(null) as Record<string, number>;
    obj.x = 1;
    expect(objectKeys(obj)).toEqual(["x"]);
  });

  it("returns string indices for arrays", () => {
    expect(objectKeys(["a", "b", "c"])).toEqual(["0", "1", "2"]);
  });

  it("returns an empty array for an empty array", () => {
    expect(objectKeys([])).toEqual([]);
  });

  it("throws when called with null or undefined at runtime", () => {
    expect(() => objectKeys(null as unknown as object)).toThrow(TypeError);
    expect(() => objectKeys(undefined as unknown as object)).toThrow(TypeError);
  });

  it("returns a new array each call", () => {
    const obj = { a: 1 };
    expect(objectKeys(obj)).not.toBe(objectKeys(obj));
  });

  it("is typed as an array of the object's keys", () => {
    const keys = objectKeys({ a: 1, b: "two" });
    expectTypeOf(keys).toEqualTypeOf<("a" | "b")[]>();
  });

  it("exports the same function as default", () => {
    expect(defaultObjectKeys).toBe(objectKeys);
  });
});
