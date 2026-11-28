import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AppProvider, useApp } from './contexts/AppContext';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { BrandMark } from './components/common/BrandMark';
import { DashboardLayout } from './components/layout/DashboardLayout';
import { PWAStatusOverlays } from './components/pwa/PWAStatusOverlays';
import LandingPage from './pages/LandingPage';

const AuthPage = lazy(() => import('./pages/AuthPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const UploadPage = lazy(() => import('./pages/UploadPage'));
const DocumentsPage = lazy(() => import('./pages/DocumentsPage'));
const AnalysisPage = lazy(() => import('./pages/AnalysisPage'));
const ActionPlanPage = lazy(() => import('./pages/ActionPlanPage'));
const DeadlinesPage = lazy(() => import('./pages/DeadlinesPage'));
const ChecklistPage = lazy(() => import('./pages/ChecklistPage'));
const ChatPage = lazy(() => import('./pages/ChatPage'));
const ComparePage = lazy(() => import('./pages/ComparePage'));
const AIActivityPage = lazy(() => import('./pages/AIActivityPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));

function RouteLoader({ message = 'Loading view...' }: { message?: string }) {
  return (
    <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 px-4 text-center">
      <BrandMark className="w-8 h-8 animate-pulse" />
      <p className="text-xs font-medium text-[var(--text-muted)]">{message}</p>
    </div>
  );
}

function ProtectedWorkspace({ children }: { children: React.ReactNode }) {
  const { user, authLoading, documents, offlineModelState } = useApp();

  if (authLoading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)]">
        <BrandMark className="w-8 h-8 animate-pulse" />
        <span>Initializing FormWise AI workspace...</span>
      </div>
    );
  }

  // Allow seamless local/offline workspace access when local documents or the downloaded offline AI model are present,
  // while redirecting fresh unauthenticated direct visits to /auth.
  const hasLocalWorkspace =
    documents.length > 0 || offlineModelState.status === 'ready';
  if (!user && !hasLocalWorkspace) {
    return <Navigate to="/auth" replace />;
  }

  return <DashboardLayout>{children}</DashboardLayout>;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <BrowserRouter basename="/FormAi">
          <Suspense fallback={<RouteLoader message="Loading FormWise AI..." />}>
            <Routes>
              <Route path="/" element={<LandingPage />} />
              <Route path="/auth" element={<AuthPage />} />
              <Route
                path="/dashboard"
                element={
                  <ProtectedWorkspace>
                    <DashboardPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/upload"
                element={
                  <ProtectedWorkspace>
                    <UploadPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/documents"
                element={
                  <ProtectedWorkspace>
                    <DocumentsPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/analysis"
                element={
                  <ProtectedWorkspace>
                    <AnalysisPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/simplified"
                element={
                  <ProtectedWorkspace>
                    <AnalysisPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/action-plans"
                element={
                  <ProtectedWorkspace>
                    <ActionPlanPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/deadlines"
                element={
                  <ProtectedWorkspace>
                    <DeadlinesPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/checklist"
                element={
                  <ProtectedWorkspace>
                    <ChecklistPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/ask-ai"
                element={
                  <ProtectedWorkspace>
                    <ChatPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/compare"
                element={
                  <ProtectedWorkspace>
                    <ComparePage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/ai-activity"
                element={
                  <ProtectedWorkspace>
                    <AIActivityPage />
                  </ProtectedWorkspace>
                }
              />
              <Route
                path="/settings"
                element={
                  <ProtectedWorkspace>
                    <SettingsPage />
                  </ProtectedWorkspace>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
          <PWAStatusOverlays />
        </BrowserRouter>
      </AppProvider>
    </ErrorBoundary>
  );
}
