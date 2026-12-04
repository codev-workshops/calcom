import { describe, expect, it } from "vitest";

import { buildUserWhere } from "./userQuery";

describe("buildUserWhere", () => {
  it("filters by username and id when both are given", () => {
    expect(buildUserWhere({ username: "alice", userId: 3 })).toEqual({ username: "alice", id: 3 });
  });

  it("omits empty values", () => {
    expect(buildUserWhere({ username: "", userId: 0 })).toEqual({});
    expect(buildUserWhere({ username: "bob" })).toEqual({ username: "bob" });
    expect(buildUserWhere({ userId: 9 })).toEqual({ id: 9 });
  });
});
