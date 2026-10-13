import { isIP } from 'node:net';
import { NextRequest, NextResponse } from 'next/server';
import { META_PIXEL_ID } from '@/data/meta';
import { site } from '@/data/site';

export const runtime = 'nodejs';

const cookiePattern = /^fb\.\d+\.\d{10,16}\.[A-Za-z0-9_-]{1,500}$/;

function metaCookie(value: unknown): string | undefined {
  return typeof value === 'string' && cookiePattern.test(value) ? value : undefined;
}

export async function POST(request: NextRequest) {
  // Browser events must originate from this deployment, including custom domains.
  const origin = request.headers.get('origin');
  let originUrl: URL;
  try {
    originUrl = new URL(origin ?? '');
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 403 });
  }

  if (
    originUrl.origin !== origin ||
    !['http:', 'https:'].includes(originUrl.protocol) ||
    originUrl.host !== request.headers.get('host') ||
    !request.headers.get('content-type')?.startsWith('application/json')
  ) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 403 });
  }

  const rawBody = await request.text();
  if (rawBody.length > 2048) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  }

  let body: { eventId?: unknown; fbc?: unknown };
  try {
    body = JSON.parse(rawBody);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  if (typeof body.eventId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.eventId)) {
    return NextResponse.json({ error: 'Invalid event ID' }, { status: 400 });
  }

  const accessToken = process.env.META_CONVERSIONS_API_TOKEN;
  if (!accessToken) {
    return NextResponse.json({ error: 'Tracking unavailable' }, { status: 503 });
  }

  const userAgent = request.headers.get('user-agent');
  if (!userAgent) {
    return NextResponse.json({ error: 'Missing user agent' }, { status: 400 });
  }

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim();
  const fbp = metaCookie(request.cookies.get('_fbp')?.value);
  const fbc = metaCookie(body.fbc) ?? metaCookie(request.cookies.get('_fbc')?.value);
  const testEventCode = process.env.META_TEST_EVENT_CODE;

  try {
    const response = await fetch(`https://graph.facebook.com/v26.0/${META_PIXEL_ID}/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        data: [{
          event_name: 'PageView',
          event_time: Math.floor(Date.now() / 1000),
          event_id: body.eventId,
          action_source: 'website',
          // This landing page has one public URL. Never forward query strings,
          // fragments, form values, or procedure details to the Conversions API.
          event_source_url: new URL('/', site.seo.url).href,
          user_data: {
            client_user_agent: userAgent,
            ...(ip && isIP(ip) ? { client_ip_address: ip } : {}),
            ...(fbp ? { fbp } : {}),
            ...(fbc ? { fbc } : {}),
          },
        }],
        ...(testEventCode ? { test_event_code: testEventCode } : {}),
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });

    const result = await response.json();
    if (!response.ok || result.events_received !== 1) {
      // Do not log Meta's raw response: it may contain credentials or visitor data.
      console.error('Meta Conversions API rejected PageView', {
        status: response.status,
        code: typeof result.error?.code === 'number' ? result.error.code : undefined,
      });
      return NextResponse.json({ error: 'Tracking unavailable' }, { status: 502 });
    }

    return NextResponse.json({ received: true });
  } catch {
    console.error('Meta Conversions API request failed');
    return NextResponse.json({ error: 'Tracking unavailable' }, { status: 502 });
  }
}
