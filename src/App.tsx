import { lazy, Suspense, useEffect } from 'react';
import { HomeScreen } from './screens/HomeScreen';
import { ProgressScreen } from './screens/ProgressScreen';
import { AnimatePresence, motion } from 'motion/react';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { YtDlpUpdateToast } from './components/YtDlpUpdateToast';
import { ConfirmDialogProvider } from './components/ConfirmDialog';
import { markRouteInteractive } from './product/performance';
import { useNavigationStore } from './stores/navigation';
import { useWindowState } from './hooks/useWindowState';

const WorkspaceScreen = lazy(() => import('./screens/WorkspaceScreen').then((module) => ({ default: module.WorkspaceScreen })));
const ReportScreen = lazy(() => import('./screens/ReportScreen').then((module) => ({ default: module.ReportScreen })));
const VideoScreen = lazy(() => import('./screens/VideoScreen').then((module) => ({ default: module.VideoScreen })));
const LibraryScreen = lazy(() => import('./screens/LibraryScreen').then((module) => ({ default: module.LibraryScreen })));
const ContentLibraryScreen = lazy(() => import('./screens/ContentLibraryScreen').then((module) => ({ default: module.ContentLibraryScreen })));
const StudioScreen = lazy(() => import('./screens/StudioScreen').then((module) => ({ default: module.StudioScreen })));
const SettingsScreen = lazy(() => import('./screens/SettingsScreen').then((module) => ({ default: module.SettingsScreen })));
const DiagnosticsScreen = lazy(() => import('./screens/DiagnosticsScreen').then((module) => ({ default: module.DiagnosticsScreen })));

function ScreenFallback() {
  return (
    <div className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-[#0A0A0B]">
      <div className="h-4 w-4 rounded-full border-2 border-slate-300 border-t-indigo-600 animate-spin" aria-label="正在加载页面" />
    </div>
  );
}

function RouteReadyMarker({ routeKey }: { routeKey: string }) {
  useEffect(() => {
    const frame = requestAnimationFrame(() => markRouteInteractive(routeKey));
    return () => cancelAnimationFrame(frame);
  }, [routeKey]);
  return null;
}

export default function App() {
  const currentLocation = useNavigationStore((state) => state.currentLocation);
  const windowState = useWindowState();
  const showCustomWindowBorder =
    windowState.platform === 'win32' && !windowState.isMaximized && !windowState.isFullScreen;
  // 用于 AnimatePresence key — module + screen 唯一标识
  const routeKey = currentLocation.module === 'settings' || currentLocation.module === 'diagnostics'
    ? currentLocation.module
    : `${currentLocation.module}:${currentLocation.screen}`;

  return (
    <ConfirmDialogProvider>
      <div
        className={`h-screen w-screen bg-slate-50 dark:bg-[#0A0A0B] text-slate-900 dark:text-slate-200 overflow-hidden font-sans flex flex-col box-border ${
          showCustomWindowBorder ? 'border border-[#d5d9e2] dark:border-slate-700/90' : ''
        }`}
      >
        <TitleBar windowState={windowState} />
        <div className="flex-1 min-h-0 flex">
          <Sidebar />
          <div className="flex-1 min-w-0 relative">
            <AnimatePresence mode="sync">
              <motion.div
                key={routeKey}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2 }}
                className="absolute inset-0 flex flex-col"
              >
                <Suspense fallback={<ScreenFallback />}>
                  {currentLocation.module === 'analysis' && currentLocation.screen === 'home' && <HomeScreen />}
                  {currentLocation.module === 'analysis' && currentLocation.screen === 'url_pull' && <HomeScreen />}
                  {currentLocation.module === 'analysis' && currentLocation.screen === 'progress' && <ProgressScreen />}
                  {currentLocation.module === 'analysis' && currentLocation.screen === 'workspace' && <WorkspaceScreen />}
                  {currentLocation.module === 'analysis' && currentLocation.screen === 'report' && <ReportScreen />}
                  {currentLocation.module === 'video' && <VideoScreen />}
                  {currentLocation.module === 'library' && <LibraryScreen />}
                  {currentLocation.module === 'account' && <ContentLibraryScreen />}
                  {currentLocation.module === 'studio' && <StudioScreen />}
                  {currentLocation.module === 'settings' && <SettingsScreen />}
                  {currentLocation.module === 'diagnostics' && <DiagnosticsScreen />}
                  <RouteReadyMarker routeKey={routeKey} />
                </Suspense>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
        <YtDlpUpdateToast />
      </div>
    </ConfirmDialogProvider>
  );
}
