import { describe, expect, it } from "vitest";

import { getRejectedReasons } from "./cleanupCancelledBookings";

describe("getRejectedReasons", () => {
  it("returns the reasons of rejected results only", async () => {
    const error = new Error("boom");
    const results = await Promise.allSettled([
      Promise.resolve(1),
      Promise.reject(error),
      Promise.reject("x"),
    ]);
    expect(getRejectedReasons(results)).toEqual([error, "x"]);
  });

  it("returns an empty list when everything fulfilled", async () => {
    expect(getRejectedReasons(await Promise.allSettled([Promise.resolve(1)]))).toEqual([]);
  });
});
