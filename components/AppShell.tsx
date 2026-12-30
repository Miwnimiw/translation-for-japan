"use client";

import { usePathname } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import ElectronNavigator from "@/components/ElectronNavigator";
import SettingsPopover from "@/components/SettingsPopover";
import GlobalWallpaperLayer from "@/components/GlobalWallpaperLayer";
import PageTransition from "@/components/PageTransition";
import ScreenTranslatorRuntime from "@/components/ScreenTranslatorRuntime";
import OnboardingModal from "@/components/OnboardingModal";

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isFramelessRoute = pathname === "/overlay" || pathname === "/pin-region";

  if (isFramelessRoute) {
    return <div className="min-h-screen w-full bg-transparent">{children}</div>;
  }

  return (
    <>
      <GlobalWallpaperLayer />
      <ScreenTranslatorRuntime />
      <div className="relative z-10 flex min-h-screen">
        <Sidebar />
        <ElectronNavigator />
        <SettingsPopover />
        <OnboardingModal />
        <main className="flex-1 min-w-0 md:ml-64 pb-20 md:pb-0">
          <PageTransition>{children}</PageTransition>
        </main>
      </div>
    </>
  );
}
