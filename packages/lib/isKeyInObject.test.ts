import { describe, expect, it } from "vitest";

import { isKeyInObject } from "./isKeyInObject";

describe("isKeyInObject", () => {
  it("returns true for an existing own string key", () => {
    expect(isKeyInObject("a", { a: 1, b: 2 })).toBe(true);
  });

  it("returns false for a missing key", () => {
    expect(isKeyInObject("c", { a: 1, b: 2 })).toBe(false);
  });

  it("returns false for any key on an empty object", () => {
    expect(isKeyInObject("a", {})).toBe(false);
    expect(isKeyInObject("", {})).toBe(false);
  });

  it("returns true when the key exists with a null or undefined value", () => {
    expect(isKeyInObject("a", { a: null })).toBe(true);
    expect(isKeyInObject("b", { b: undefined })).toBe(true);
  });

  it("supports numeric keys", () => {
    expect(isKeyInObject(1, { 1: "one" })).toBe(true);
    expect(isKeyInObject("1", { 1: "one" })).toBe(true);
    expect(isKeyInObject(2, { 1: "one" })).toBe(false);
  });

  it("supports symbol keys", () => {
    const sym = Symbol("key");
    const other = Symbol("key");
    expect(isKeyInObject(sym, { [sym]: true })).toBe(true);
    expect(isKeyInObject(other, { [sym]: true })).toBe(false);
  });

  it("supports the empty string as a key", () => {
    expect(isKeyInObject("", { "": 0 })).toBe(true);
  });

  it("returns true for inherited keys from the prototype chain", () => {
    const parent = { inherited: true };
    const child = Object.create(parent) as { inherited: boolean };
    expect(isKeyInObject("inherited", child)).toBe(true);
    expect(isKeyInObject("toString", {})).toBe(true);
  });

  it("returns false for prototype keys on objects without a prototype", () => {
    const bare = Object.create(null) as Record<string, unknown>;
    expect(isKeyInObject("toString", bare)).toBe(false);
    bare.own = 1;
    expect(isKeyInObject("own", bare)).toBe(true);
  });

  it("only checks top-level keys of nested structures", () => {
    const nested = { outer: { inner: { deep: 1 } } };
    expect(isKeyInObject("outer", nested)).toBe(true);
    expect(isKeyInObject("inner", nested)).toBe(false);
    expect(isKeyInObject("deep", nested)).toBe(false);
    expect(isKeyInObject("inner", nested.outer)).toBe(true);
  });

  it("works with arrays, including duplicate values", () => {
    const arr = ["x", "x", "y"];
    expect(isKeyInObject(0, arr)).toBe(true);
    expect(isKeyInObject(2, arr)).toBe(true);
    expect(isKeyInObject(3, arr)).toBe(false);
    expect(isKeyInObject("length", arr)).toBe(true);
    expect(isKeyInObject("x", arr)).toBe(false);
  });

  it("returns false for holes in sparse arrays", () => {
    const sparse: number[] = [];
    sparse[2] = 1;
    expect(isKeyInObject(0, sparse)).toBe(false);
    expect(isKeyInObject(2, sparse)).toBe(true);
  });

  it("works with class instances and getters", () => {
    class Example {
      field = 1;
      get computed(): number {
        return 2;
      }
      method(): number {
        return 3;
      }
    }
    const instance = new Example();
    expect(isKeyInObject("field", instance)).toBe(true);
    expect(isKeyInObject("computed", instance)).toBe(true);
    expect(isKeyInObject("method", instance)).toBe(true);
    expect(isKeyInObject("missing", instance)).toBe(false);
  });

  it("narrows the key type so it can be used to index the object", () => {
    const obj = { a: 1, b: "two" };
    const key: string = "b";
    if (isKeyInObject(key, obj)) {
      expect(obj[key]).toBe("two");
    } else {
      throw new Error("Expected key to be narrowed to keyof typeof obj");
    }
  });

  it("throws a TypeError when the object is null or undefined at runtime", () => {
    expect(() => isKeyInObject("a", null as unknown as object)).toThrow(TypeError);
    expect(() => isKeyInObject("a", undefined as unknown as object)).toThrow(TypeError);
  });
});
