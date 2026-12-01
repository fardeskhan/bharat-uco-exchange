// The API origin the browser may call (CSP connect-src): the configured public API URL, else the local default.
const apiOrigin = (() => {
  try { return new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').origin; } catch { return 'http://localhost:4000'; }
})();

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          // M7 security pass. The collection flow uses the camera and location in the browser (§10.1), so they stay allowed for
          // this origin only. HSTS is ignored by browsers over plain http (local), and applies once served over https.
          { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(self), microphone=(), payment=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          // Report-only first: an enforcing CSP is switched on after a staging run shows no violations (uploads go to the
          // storage origin, and Turnstile loads from challenges.cloudflare.com).
          { key: 'Content-Security-Policy-Report-Only', value: "default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; "
            + "frame-src https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; "
            + `connect-src 'self' ${apiOrigin} https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` },
        ],
      },
    ];
  },
};

export default nextConfig;
