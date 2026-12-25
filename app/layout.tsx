import type { Metadata } from "next";
import { Inter, Noto_Sans_JP, Noto_Serif_JP } from "next/font/google";
import "./globals.css";
import Sidebar from "@/components/Sidebar";
import ElectronNavigator from "@/components/ElectronNavigator";
import GlobalKeybindHandler from "@/components/GlobalKeybindHandler";
import SettingsPopover from "@/components/SettingsPopover";
import { MotionProvider } from "@/components/MotionProvider";
import { PersonalizationProvider } from "@/components/PersonalizationProvider";
import GlobalWallpaperLayer from "@/components/GlobalWallpaperLayer";
import PageTransition from "@/components/PageTransition";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const notoSansJP = Noto_Sans_JP({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  variable: "--font-noto-jp",
});
const notoSerifJP = Noto_Serif_JP({
  subsets: ["latin"],
  weight: ["500", "700"],
  variable: "--font-serif-jp",
});

export const metadata: Metadata = {
  title: "言葉 Kotoba — Japanese & English Learning",
  description: "Translate Japanese and English into Thai, with word-level teaching and flashcard review.",
};

// Runs before paint to avoid light/dark, accent, or solid-background flash on load.
const themeBootstrapScript = `
(function() {
  try {
    var root = document.documentElement;
    var rawSettings = window.localStorage.getItem('kotoba.settings.v1');
    var theme = rawSettings ? JSON.parse(rawSettings).theme : 'light';
    var isDark = theme === 'dark' || (theme === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (isDark) root.classList.add('dark');

    var rawP = window.localStorage.getItem('kotoba.personalization.v1');
    if (rawP) {
      var p = JSON.parse(rawP);
      if (p && typeof p === 'object') {
        root.dataset.transparency = p.transparencyEnabled ? 'on' : 'off';
        if (p.backgroundMode === 'solid' && typeof p.solidColor === 'string' && /^#[0-9A-Fa-f]{6}$/.test(p.solidColor)) {
          root.dataset.wallpaper = 'solid';
          root.style.setProperty('--kotoba-background', p.solidColor.toUpperCase());
        }
        if (typeof p.accentColor === 'string' && /^#[0-9A-Fa-f]{6}$/.test(p.accentColor)) {
          var hex = p.accentColor.toUpperCase();
          if (hex !== '#2B4570') {
            var n = parseInt(hex.slice(1), 16);
            var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
            var mix = function(tr, tg, tb, w) {
              return Math.round(r * (1 - w) + tr * w) + ' ' + Math.round(g * (1 - w) + tg * w) + ' ' + Math.round(b * (1 - w) + tb * w);
            };
            root.style.setProperty('--kotoba-accent', hex);
            root.style.setProperty('--kotoba-ai-50', mix(255, 255, 255, 0.9));
            root.style.setProperty('--kotoba-ai-100', mix(255, 255, 255, 0.78));
            root.style.setProperty('--kotoba-ai-200', mix(255, 255, 255, 0.58));
            root.style.setProperty('--kotoba-ai-300', mix(255, 255, 255, 0.36));
            root.style.setProperty('--kotoba-ai-500', mix(255, 255, 255, 0.14));
            root.style.setProperty('--kotoba-ai-600', r + ' ' + g + ' ' + b);
            root.style.setProperty('--kotoba-ai-700', mix(0, 0, 0, 0.22));
          }
        }
      }
    }

    var rawM = window.localStorage.getItem('kotoba.motion.v1');
    var m = rawM ? JSON.parse(rawM) : null;
    var animOn = !(m && m.animationsEnabled === false);
    var redOn = !animOn || (m && m.reduceMotion === true);
    root.dataset.motion = animOn ? 'on' : 'off';
    root.dataset.reducedMotion = redOn ? 'on' : 'off';
    if (m && typeof m.speed === 'string') root.dataset.motionSpeed = m.speed;
    if (m && typeof m.intensity === 'string') root.dataset.motionIntensity = m.intensity;
  } catch (e) {}
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="th" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrapScript }} />
      </head>
      <body className={`${inter.variable} ${notoSansJP.variable} ${notoSerifJP.variable} font-sans antialiased`}>
        <MotionProvider>
          <PersonalizationProvider>
            <GlobalWallpaperLayer />
            <div className="relative z-10 flex min-h-screen">
              <Sidebar />
              <ElectronNavigator />
              <GlobalKeybindHandler />
              <SettingsPopover />
              <main className="flex-1 min-w-0 md:ml-64 pb-20 md:pb-0">
                <PageTransition>{children}</PageTransition>
              </main>
            </div>
          </PersonalizationProvider>
        </MotionProvider>
      </body>
    </html>
  );
}
