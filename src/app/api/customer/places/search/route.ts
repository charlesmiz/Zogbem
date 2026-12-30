import { NextResponse, type NextRequest } from 'next/server';
import { isConfiguredEnvValue } from '@/config/env';
import {
  fetchGeoapifyPlaces,
  PLACE_SEARCH_MAX_EXTERNAL_RESULTS,
  PLACE_SEARCH_MAX_QUERY_LENGTH,
  PLACE_SEARCH_MIN_CHARS,
} from '@/lib/marketplace/place-search';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
};

export async function GET(request: NextRequest) {
  const rawQuery = request.nextUrl.searchParams.get('q') ?? '';
  const query = rawQuery.trim().slice(0, PLACE_SEARCH_MAX_QUERY_LENGTH);

  if (query.length < PLACE_SEARCH_MIN_CHARS) {
    return NextResponse.json(
      {
        results: [],
        externalConfigured: isConfiguredEnvValue(process.env.GEOAPIFY_API_KEY),
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  const apiKey = (process.env.GEOAPIFY_API_KEY ?? '').trim();
  if (!isConfiguredEnvValue(apiKey)) {
    return NextResponse.json(
      {
        results: [],
        externalConfigured: false,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  const searchResult = await fetchGeoapifyPlaces(query, {
    apiKey,
    limit: PLACE_SEARCH_MAX_EXTERNAL_RESULTS,
  });

  return NextResponse.json(
    {
      results: searchResult.results,
      externalConfigured: true,
      degraded: searchResult.degraded ? true : undefined,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
