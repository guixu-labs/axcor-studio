import { useEffect, useState } from 'react';

const clips = {
  pixel: new URL('../home/A1.mp4', import.meta.url).href,
  glass: new URL('../home/Glass.mp4', import.meta.url).href,
  neon: new URL('../home/Neon.mp4', import.meta.url).href,
};
export function homeStyles(english: boolean) {
  return [
    { id: 'linear', label: 'Linear' },
    { id: 'pixel', label: english ? 'Industrial pixel' : '工业像素' },
    { id: 'glass', label: english ? 'Glass' : '苹果风' },
    { id: 'neon', label: english ? 'Cyberpunk' : '赛博朋克' },
  ];
}
export function HomeArt({ style }: { style: string }) {
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const clip = Object.hasOwn(clips, style) ? clips[style as keyof typeof clips] : undefined;
  return clip && failed !== style ? (
    <video
      className="home-clip"
      key={style + reduced}
      muted
      playsInline
      loop
      autoPlay={!reduced}
      preload="auto"
      aria-hidden="true"
      src={clip}
      onError={() => setFailed(style)}
    />
  ) : (
    <img className="home-logo" src={new URL('../axcor.png', import.meta.url).href} alt="" />
  );
}
