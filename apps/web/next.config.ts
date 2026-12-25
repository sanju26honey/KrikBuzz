import type { NextConfig } from 'next';

const apiProxy = process.env.API_PROXY ?? 'http://localhost:8080';

const config: NextConfig = {
  // In development the API is reached through this server, so no CORS setup is needed.
  rewrites: () =>
    Promise.resolve(
      process.env.NEXT_PUBLIC_API_URL
        ? []
        : [{ source: '/api/:path*', destination: `${apiProxy}/api/:path*` }],
    ),
};

export default config;
