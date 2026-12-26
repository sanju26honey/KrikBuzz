import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'KrikBuzz Live',
    short_name: 'KrikBuzz',
    description: 'Live ball-by-ball cricket from the KrikBuzz league.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f3f6f8',
    theme_color: '#12406b',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
