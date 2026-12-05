import type { GetServerSideProps } from "next";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { withRequestCachedAppDirSsr } from "./WithAppDirSsr";

vi.mock("react", () => ({
  // Mimics React's per-request `cache`: memoizes by argument identity (Object.is), not by value.
  cache: <Args extends unknown[], R>(fn: (...args: Args) => R) => {
    const entries: { args: Args; result: R }[] = [];
    return (...args: Args) => {
      const hit = entries.find(
        (entry) => entry.args.length === args.length && entry.args.every((arg, i) => Object.is(arg, args[i]))
      );
      if (hit) return hit.result;
      const result = fn(...args);
      entries.push({ args, result });
      return result;
    };
  },
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({ getAll: () => [{ name: "theme", value: "dark" }] }),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

describe("withRequestCachedAppDirSsr", () => {
  const getServerSideProps = vi.fn<GetServerSideProps>(async (context) => ({
    props: { user: context.params?.user, rescheduleUid: context.query.rescheduleUid },
  }));

  beforeEach(() => {
    getServerSideProps.mockClear();
  });

  it("runs getServerSideProps once for repeated calls with the same params", async () => {
    const getData = withRequestCachedAppDirSsr(getServerSideProps);

    const [metadataProps, pageProps] = await Promise.all([
      getData({ user: "pro", type: "30min" }, {}),
      getData({ user: "pro", type: "30min" }, {}),
    ]);

    expect(getServerSideProps).toHaveBeenCalledTimes(1);
    expect(metadataProps).toBe(pageProps);
    expect(pageProps).toEqual({ user: "pro", rescheduleUid: undefined });
  });

  it("passes a legacy context built from the request headers, cookies, params and searchParams", async () => {
    const getData = withRequestCachedAppDirSsr(getServerSideProps);

    await getData({ user: "pro", type: "30min" }, { rescheduleUid: "abc" });

    const context = getServerSideProps.mock.calls[0][0];
    expect(context.params).toEqual({ user: "pro", type: "30min" });
    expect(context.query).toEqual({ user: "pro", type: "30min", rescheduleUid: "abc" });
    expect(context.req.headers.host).toBe("localhost:3000");
    expect(context.req.cookies).toEqual({ theme: "dark" });
  });

  it("does not share results between different params", async () => {
    const getData = withRequestCachedAppDirSsr(getServerSideProps);

    await getData({ user: "pro", type: "30min" }, {});
    await getData({ user: "pro", type: "60min" }, {});
    await getData({ user: "pro", type: "30min" }, { rescheduleUid: "abc" });

    expect(getServerSideProps).toHaveBeenCalledTimes(3);
  });
});
