import Script from 'next/script';
import { META_PIXEL_ID } from '@/data/meta';

export function MetaPixel() {
  return (
    <>
      <Script id="meta-pixel" strategy="afterInteractive">{`
        !function(f,b,e,v,n,t,s)
        {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
        n.callMethod.apply(n,arguments):n.queue.push(arguments)};
        if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
        n.queue=[];t=b.createElement(e);t.async=!0;
        t.src=v;s=b.getElementsByTagName(e)[0];
        s.parentNode.insertBefore(t,s)}(window,document,'script',
        'https://connect.facebook.net/en_US/fbevents.js');

        // Only send the explicitly configured event, without automatic form matching.
        fbq('set', 'autoConfig', false, '${META_PIXEL_ID}');
        fbq('init', '${META_PIXEL_ID}');
        var eventId = window.crypto.randomUUID();
        fbq('track', 'PageView', {}, {eventID: eventId});

        var clickId = new URLSearchParams(window.location.search).get('fbclid');
        var fbc = clickId && /^[A-Za-z0-9_-]{1,500}$/.test(clickId)
          ? 'fb.1.' + Date.now() + '.' + clickId : undefined;
        fetch('/api/meta/events/', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({eventId: eventId, fbc: fbc}),
          keepalive: true
        }).catch(function() {});
      `}</Script>
      <noscript>
        {/* Meta requires its tracking image rather than an optimized Next.js image. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          height="1"
          width="1"
          style={{ display: 'none' }}
          src={`https://www.facebook.com/tr?id=${META_PIXEL_ID}&ev=PageView&noscript=1`}
          alt=""
        />
      </noscript>
    </>
  );
}
