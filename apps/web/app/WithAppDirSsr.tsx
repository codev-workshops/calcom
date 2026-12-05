import { buildLegacyCtx } from "@lib/buildLegacyCtx";
import type { Params, SearchParams } from "app/_types";
import type { GetServerSideProps, GetServerSidePropsContext } from "next";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

export const withAppDirSsr =
  <T extends Record<string, any>>(getServerSideProps: GetServerSideProps<T>) =>
  async (context: GetServerSidePropsContext) => {
    const ssrResponse = await getServerSideProps(context);

    if ("redirect" in ssrResponse) {
      redirect(ssrResponse.redirect.destination);
    }
    if ("notFound" in ssrResponse) {
      notFound();
    }

    const props = await Promise.resolve(ssrResponse.props);

    return {
      ...props,
    };
  };

/**
 * Like `withAppDirSsr`, but runs `getServerSideProps` once per request, so `generateMetadata`
 * and the page component share the result instead of each repeating the data fetching.
 */
export const withRequestCachedAppDirSsr = <T extends Record<string, any>>(
  getServerSideProps: GetServerSideProps<T>
): ((params: Params, searchParams: SearchParams) => Promise<T>) => {
  const getData = withAppDirSsr<T>(getServerSideProps);
  const getDataForRequest = cache(
    async (serializedParams: string, serializedSearchParams: string): Promise<T> =>
      getData(
        buildLegacyCtx(
          await headers(),
          await cookies(),
          JSON.parse(serializedParams),
          JSON.parse(serializedSearchParams)
        )
      )
  );

  return (params: Params, searchParams: SearchParams): Promise<T> =>
    getDataForRequest(JSON.stringify(params), JSON.stringify(searchParams));
};
