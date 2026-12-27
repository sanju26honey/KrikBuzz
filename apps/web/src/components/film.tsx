'use client';

import { useEffect, useRef } from 'react';

/**
 * The demo film. Only the poster loads with the page; the film is asked for once the page has loaded and is on
 * screen, and not at all with reduced motion or data saver, where pressing play fetches it.
 */
export function Film() {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (!video || connection?.saveData || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let ours = false;
    let fanPaused = false;
    const onPause = () => {
      fanPaused = !ours;
      ours = false;
    };
    const onPlay = () => {
      fanPaused = false;
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          if (fanPaused) return;
          video.muted = true;
          void video.play().catch(() => undefined);
        } else if (!video.paused) {
          ours = true;
          video.pause();
        }
      },
      { threshold: 0.4 },
    );
    const start = () => {
      observer.observe(video);
    };
    video.addEventListener('pause', onPause);
    video.addEventListener('play', onPlay);
    if (document.readyState === 'complete') start();
    else window.addEventListener('load', start, { once: true });
    return () => {
      window.removeEventListener('load', start);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('play', onPlay);
      observer.disconnect();
    };
  }, []);

  return (
    <video
      ref={ref}
      className="aspect-video h-full w-full bg-white object-contain"
      controls
      muted
      loop
      playsInline
      preload="none"
      poster="/film/poster.jpg"
      width={1920}
      height={1080}
      aria-label="KrikBuzz Live demo film, 55 seconds, no sound"
    >
      <source src="/film/krikbuzz-demo.mp4" type="video/mp4" />
    </video>
  );
}
