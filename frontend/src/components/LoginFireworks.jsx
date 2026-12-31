import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

// Dec 31 2026 — Login page: two round buttons at the bottom centre while the
// celebration window is on (same HR Portal → Settings → Animation switch as
// LoginCelebration). The fireworks button plays a full-screen fireworks show
// (can be replayed); X stops it and hides the buttons for this visit.
// Between 20 Dec and 10 Jan the show also writes "Happy New Year <year>".
// Overlay only — clicks pass through the canvas to the login card.

const PALETTES = [
  ['#fbbf24', '#f59e0b', '#fde68a'], ['#f472b6', '#ec4899', '#fbcfe8'],
  ['#38bdf8', '#0ea5e9', '#bae6fd'], ['#a78bfa', '#8b5cf6', '#ddd6fe'],
  ['#34d399', '#10b981', '#a7f3d0'], ['#fb7185', '#ef4444', '#fecdd3'],
];
const GRAVITY = 0.04;
const SHOW_MS = 6500;

// True from 20 Dec to 10 Jan — Login.jsx then shows only these fireworks
// (no Diwali mascot / flower pots).
export const isNewYearSeason = (now = new Date()) => !!newYearGreeting(now);

function newYearGreeting(now = new Date()) {
  const m = now.getMonth(), d = now.getDate();
  if (m === 11 && d >= 20) return `Happy New Year ${now.getFullYear() + 1}`;
  if (m === 0 && d <= 10) return `Happy New Year ${now.getFullYear()}`;
  return '';
}

export default function LoginFireworks({ autoPlay = false }) {
  const canvasRef = useRef(null);
  const stopRef = useRef(null);
  const [visible, setVisible] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [greeting, setGreeting] = useState('');
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => () => stopRef.current?.(), []);
  // Play the show once when the page opens; the button replays it.
  useEffect(() => {
    if (!autoPlay || reduceMotion) return undefined;
    const t = setTimeout(() => play(), 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlay]);

  const play = () => {
    stopRef.current?.();
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const DPR = Math.min(2, window.devicePixelRatio || 1);
    let W = 0, H = 0;
    const resize = () => {
      W = window.innerWidth; H = window.innerHeight;
      cv.width = W * DPR; cv.height = H * DPR; ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const rockets = [], sparks = [], timers = [];
    const phone = W < 760;
    const launch = () => {
      const x = W * (0.08 + Math.random() * 0.84);
      const ty = H * (0.1 + Math.random() * 0.35);
      rockets.push({ x, y: H + 10, vx: (Math.random() - 0.5) * 1.2, vy: -Math.sqrt(2 * 0.06 * (H - ty)), ty,
        pal: PALETTES[Math.random() * PALETTES.length | 0] });
    };
    const burst = (r) => {
      const n = phone ? 90 : 150, speed = 3 + Math.random() * 2.4, kind = Math.random();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.05;
        let s = speed * (kind < 0.45 ? 1 : 0.3 + Math.random() * 0.8);
        if (kind > 0.85) s *= i % 2 ? 1 : 0.5; // double ring
        sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1,
          decay: 0.008 + Math.random() * 0.009, color: r.pal[Math.random() * r.pal.length | 0],
          size: 1.8 + Math.random() * 1.8, twinkle: Math.random() < 0.4, willow: kind > 0.6 && kind <= 0.85 });
      }
    };

    // ~16 rockets over the show, a few in pairs, with a finale volley.
    const count = phone ? 11 : 16;
    for (let i = 0; i < count; i++) {
      const at = (i / count) * (SHOW_MS - 2200);
      timers.push(setTimeout(launch, at));
      if (i % 4 === 0) timers.push(setTimeout(launch, at + 140));
    }
    for (let i = 0; i < (phone ? 4 : 7); i++) timers.push(setTimeout(launch, SHOW_MS - 2000 + i * 90));

    let raf = 0;
    const started = performance.now();
    const frame = (now) => {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';

      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.vy += 0.06; r.x += r.vx; r.y += r.vy;
        ctx.fillStyle = '#fde68a'; ctx.beginPath(); ctx.arc(r.x, r.y, 2.4, 0, Math.PI * 2); ctx.fill();
        for (let k = 0; k < 2; k++) {
          sparks.push({ x: r.x, y: r.y + 4, vx: (Math.random() - 0.5) * 0.6, vy: 1 + Math.random(), life: 0.7, decay: 0.05, color: '#fb923c', size: 1.2 });
        }
        if (r.vy >= -0.5 || r.y <= r.ty) { burst(r); rockets.splice(i, 1); }
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i], drag = p.willow ? 0.975 : 0.985;
        p.vx *= drag; p.vy = p.vy * drag + (p.willow ? GRAVITY * 1.3 : GRAVITY);
        p.x += p.vx; p.y += p.vy; p.life -= p.decay;
        if (p.life <= 0) { sparks.splice(i, 1); continue; }
        ctx.globalAlpha = Math.max(0, p.twinkle ? p.life * (0.4 + Math.random() * 0.6) : p.life);
        ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.5 + p.life * 0.5), 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (now - started < SHOW_MS || rockets.length || sparks.length) raf = requestAnimationFrame(frame);
      else { ctx.clearRect(0, 0, W, H); cleanup(); }
    };
    const cleanup = () => {
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
      window.removeEventListener('resize', resize);
      setPlaying(false);
      setGreeting('');
      stopRef.current = null;
    };
    stopRef.current = () => { cleanup(); ctx.clearRect(0, 0, W, H); };
    setPlaying(true);
    setGreeting(newYearGreeting());
    raf = requestAnimationFrame(frame);
  };

  const close = () => {
    stopRef.current?.();
    setVisible(false);
  };

  if (reduceMotion || !visible) return null;

  return (
    <>
      <canvas ref={canvasRef} aria-hidden="true" className="fixed inset-0 w-full h-full pointer-events-none z-40" />
      {playing && greeting && (
        <div aria-hidden="true" className="fixed inset-x-0 top-[8%] z-40 pointer-events-none flex justify-center px-4">
          <p
            className="text-center font-extrabold tracking-tight text-4xl sm:text-6xl bg-clip-text text-transparent animate-in fade-in zoom-in-95 duration-700"
            style={{ backgroundImage: 'linear-gradient(180deg, #fde68a 0%, #f59e0b 55%, #b45309 100%)', filter: 'drop-shadow(0 4px 10px rgba(180,83,9,0.35))' }}
            data-testid="login-fireworks-greeting"
          >
            {greeting}
          </p>
        </div>
      )}
      <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-4" data-testid="login-fireworks-controls">
        <button
          type="button"
          onClick={close}
          aria-label="Close celebration"
          title="Close"
          className="h-14 w-14 rounded-full bg-[#3c4043] text-white shadow-lg flex items-center justify-center hover:bg-[#4a4e52] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          data-testid="login-fireworks-close"
        >
          <X className="h-6 w-6" />
        </button>
        <button
          type="button"
          onClick={play}
          aria-label="Play fireworks"
          title="Play fireworks"
          className={`h-16 w-16 rounded-full bg-[#3c4043] text-white shadow-lg flex items-center justify-center hover:bg-[#4a4e52] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${playing ? 'scale-95' : 'hover:scale-105'}`}
          data-testid="login-fireworks-play"
        >
          <FireworksIcon className="h-8 w-8" />
        </button>
      </div>
    </>
  );
}

// Fireworks glyph: a burst of rays from one point, plus small stars.
function FireworksIcon({ className }) {
  return (
    <svg viewBox="0 0 32 32" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M16 29 L16 17" />
      <path d="M16 17 L9 9" /><path d="M16 17 L23 9" />
      <path d="M16 17 L5 16" /><path d="M16 17 L27 16" />
      <path d="M16 17 L13 6" /><path d="M16 17 L19 6" />
      <circle cx="7" cy="5" r="1" fill="currentColor" stroke="none" />
      <circle cx="26" cy="4" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="28" cy="22" r="1" fill="currentColor" stroke="none" />
      <circle cx="4" cy="23" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}
