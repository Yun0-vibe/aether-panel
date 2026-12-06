import { useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { RequireAdmin, RequireAuth } from "./auth/Guards";
import { ToastProvider } from "./components/Toasts";
import { AdminShell } from "./components/AdminShell";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage } from "./pages/AuthPages";
import { ProfilePage } from "./pages/ProfilePage";
import { Dashboard } from "./pages/Dashboard";
import { ServersPage } from "./pages/Servers";
import { ServerDetail } from "./pages/ServerDetail";
import { ServerWizard } from "./pages/ServerWizard";
import { AdminOverview, BrandingTab, DiscordTab, EggsTab, NodesTab, ServersTab, UsersTab } from "./pages/Admin";
import { AdminSettings } from "./pages/AdminSettings";
import { AllocationsTab } from "./pages/AdminAllocations";
import { ActivityTab } from "./pages/AdminActivity";
import { BrandProvider } from "./brand/BrandContext";
import { ServerNavProvider } from "./components/ServerNav";

export default function App() {
  const [navOpen, setNavOpen] = useState(false);

  return (
    <BrowserRouter>
      <AuthProvider>
        <BrandProvider>
          <ToastProvider>
          <MfaGate>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route
              path="/"
              element={
                <RequireAuth>
                  <Shell>
                    <Dashboard />
                  </Shell>
                </RequireAuth>
              }
            />
            <Route
              path="/servers"
              element={
                <RequireAuth>
                  <Shell>
                    <ServersPage />
                  </Shell>
                </RequireAuth>
              }
            />
            <Route
              path="/servers/:id"
              element={
                <RequireAuth>
                  <Shell>
                    <ServerDetail />
                  </Shell>
                </RequireAuth>
              }
            />
            <Route
              path="/profile"
              element={
                <RequireAuth>
                  <Shell>
                    <ProfilePage />
                  </Shell>
                </RequireAuth>
              }
            />
            <Route
              path="/admin"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <AdminOverview />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/users"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <UsersTab />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/nodes"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <NodesTab />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/eggs"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <EggsTab />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/branding"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <BrandingTab />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/discord"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <DiscordTab />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/settings"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <AdminSettings />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/allocations"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <AllocationsTab />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/activity"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <ActivityTab />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/servers/new"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <ServerWizard />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route
              path="/admin/servers"
              element={
                <RequireAdmin>
                  <AdminShell>
                    <ServersTab />
                  </AdminShell>
                </RequireAdmin>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </MfaGate>
          </ToastProvider>
        </BrandProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

function MfaGate({ children }: { children: React.ReactNode }) {
  const { user, loading, mfaSetupRequired } = useAuth();
  const location = useLocation();
  if (!loading && user && mfaSetupRequired) {
    const allowed = ["/profile", "/login", "/register", "/forgot-password", "/reset-password"];
    if (!allowed.includes(location.pathname)) return <Navigate to="/profile" replace />;
  }
  return <>{children}</>;
}

function Shell({ children }: { children: React.ReactNode }) {
  const [navOpen, setNavOpen] = useState(false);
  return (
    <ServerNavProvider>
    <div className={`relative min-h-screen isolation-isolate ${navOpen ? "nav-open" : ""}`}>
      <div className="app-bg z-[-1]">
        <span className="app-orb orb-1" />
        <span className="app-orb orb-2" />
        <span className="app-orb orb-3" />
        <span className="app-grid-lines" />
      </div>
      <Sidebar open={navOpen} onNavigate={() => setNavOpen(false)} />
      <button
        className={`fixed inset-0 z-30 border-none bg-black/60 lg:hidden ${
          navOpen ? "block animate-[fade-in_200ms_var(--ease)]" : "hidden"
        }`}
        onClick={() => setNavOpen(false)}
        aria-label="Close navigation"
        tabIndex={navOpen ? 0 : -1}
      />
      <div className="flex-1 min-w-[0] flex flex-col main-margin">
        <TopBar onToggleNav={() => setNavOpen((v) => !v)} navOpen={navOpen} />
        <main className="main-content">
          <div className="mx-auto w-full max-w-[1440px]">{children}</div>
        </main>
      </div>
    </div>
    </ServerNavProvider>
  );
}
