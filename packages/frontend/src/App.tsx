import { Suspense, useLayoutEffect, type ReactElement } from "react";
import { Routes, Route, Navigate, createRoutesFromElements, matchRoutes, useLocation, useNavigate, useParams, type Location } from "react-router-dom";
import { toast } from "sonner";
import { applyThemeToRoot, pathUsesUserTheme, DEFAULT_THEME_PREFS } from "@/lib/theme";
import { SignInPage } from "./pages/SignInPage";
import { AuthCompletePage, OAuthAuthorizeRedirect } from "./pages/AuthCompletePage";
import { DemoPage } from "./pages/DemoPage";
import { IDENTITY_ORIGIN } from "./lib/signIn";
import { NotFoundPage } from "./pages/NotFoundPage";
import {
  AcceptInvitePage,
  AcknowledgementsPage,
  AnimationsTestPage,
  DashboardPage,
  DocPage,
  DocsLayout,
  FilePage,
  GraphPage,
  HandleProfilePage,
  HomeVariantsPage,
  LandingPage,
  OrgPage,
  OrgSettingsPage,
  PendingInvitesPage,
  PrivacyPage,
  ProjectPage,
  PublicDocPage,
  SiteSettingsPage,
  TagPage,
  TermsPage,
  TestAudioPage,
  UserProfilePage,
  UserSettingsPage,
} from "./lazyPages";
import type { LazyRoute } from "@/lib/lazyRoute";
import { PageLoading } from "@/components/PageLoading";
import { Toaster } from "@/components/ui/sonner";
import { ErrorBoundary } from "@/components/ErrorBoundary";

// `/@<handle>` profile links. React Router 6 can't match a literal `@` prefix
// on a param, so the route is the generic single segment `/:atHandle`: only
// `@…` paths get the authenticated app shell; every other unknown single
// segment keeps rendering the plain (logged-out-friendly) 404.
function AtHandleGate() {
  const { atHandle = "" } = useParams<{ atHandle: string }>();
  return atHandle.startsWith("@") ? <DocsLayout /> : <NotFoundPage />;
}

function TrashRedirect() {
  const { projectId } = useParams<{ projectId: string }>();
  return <Navigate to={`/projects/${projectId}/settings#recycle-bin`} replace />;
}

const routes = (
  <>
    <Route path="/" element={<LandingPage />} />
    {/* Accounts live on auth.cubityfir.st: /login and /register hand off
        to it, and /auth/complete finishes the round trip. */}
    <Route path="/login" element={<SignInPage />} />
    <Route path="/register" element={<SignInPage mode="register" />} />
    <Route path="/auth/complete" element={<AuthCompletePage />} />
    <Route path="/oauth/authorize" element={<OAuthAuthorizeRedirect origin={IDENTITY_ORIGIN} />} />
    <Route path="/demo" element={<DemoPage />} />
    <Route element={<DocsLayout />}>
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="/projects/:projectId" element={<ProjectPage />} />
      <Route path="/projects/:projectId/folders/:folderId" element={<ProjectPage />} />
      {/* /docs/new mounts DocPage with no :docId param - "new document" mode:
          nothing is created server-side until the first save. */}
      <Route path="/projects/:projectId/docs/new" element={<DocPage />} />
      <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
      <Route path="/projects/:projectId/files/:fileId" element={<FilePage />} />
      <Route path="/projects/:projectId/settings" element={<SiteSettingsPage />} />
      <Route path="/projects/:projectId/graph" element={<GraphPage />} />
      <Route path="/projects/:projectId/tags/:tag" element={<TagPage />} />
      {/* The recycle bin lives in Site Settings; keep the old URL working. */}
      <Route path="/projects/:projectId/trash" element={<TrashRedirect />} />
      <Route path="/settings" element={<UserSettingsPage />} />
      <Route path="/u/:userId" element={<UserProfilePage />} />
      <Route path="/invites/pending" element={<PendingInvitesPage />} />
      <Route path="/orgs/:orgId" element={<OrgPage />} />
      <Route path="/orgs/:orgId/settings" element={<OrgSettingsPage />} />
    </Route>
    <Route path="/:atHandle" element={<AtHandleGate />}>
      <Route index element={<HandleProfilePage />} />
    </Route>
    <Route path="/privacy" element={<PrivacyPage />} />
    <Route path="/terms" element={<TermsPage />} />
    <Route path="/acknowledgements" element={<AcknowledgementsPage />} />
    <Route path="/test/audio" element={<TestAudioPage />} />
    <Route path="/test/animations" element={<AnimationsTestPage />} />
    <Route path="/test/home/:variant?" element={<HomeVariantsPage />} />
    <Route path="/invite/:token" element={<AcceptInvitePage />} />
    <Route path="/s/:projectId" element={<PublicDocPage />} />
    <Route path="/s/:projectId/:docId" element={<PublicDocPage />} />
    <Route path="*" element={<NotFoundPage />} />
  </>
);

// Load the chunks the given URL needs. main.tsx waits for this before the first
// render, so opening a page never flashes a loading state for its code.
export async function preloadRoute(pathname: string): Promise<void> {
  const matches = matchRoutes(createRoutesFromElements(routes), pathname) ?? [];
  const pages = matches.map(m => (m.route.element as ReactElement | undefined)?.type as Partial<LazyRoute> | undefined);
  // AtHandleGate picks its layout itself, so the match doesn't show it.
  if (pathname.startsWith("/@")) pages.push(DocsLayout);
  await Promise.all(pages.map(page => page?.preload?.()));
}

export function App() {
  const navigate = useNavigate();
  const location = useLocation();
  // Background-location pattern: when a link passes `state.backgroundLocation`,
  // the main routes render that location so the previous page (sidebar, content)
  // stays mounted underneath the modal route.
  const state = location.state as { backgroundLocation?: Location } | null;
  const backgroundLocation = state?.backgroundLocation;

  // Keep the landing/auth routes on the default (dark) brand look even when a
  // user with a saved light/custom theme navigates here client-side (the theme
  // applied by DocsLayout would otherwise linger on the <html>). App routes are
  // left alone - DocsLayout owns applying the saved theme there.
  useLayoutEffect(() => {
    if (!pathUsesUserTheme(location.pathname)) {
      applyThemeToRoot(DEFAULT_THEME_PREFS);
    }
  }, [location.pathname]);

  // The page under a modal route stays mounted and may hold unsaved edits, so
  // if the modal's code can't load, go back to that page instead of reloading.
  function closeUnloadedModal() {
    toast.error("Couldn't open this profile. Save your work, then reload the page and try again.");
    navigate(-1);
  }

  return (
    <ErrorBoundary resetKey={location.pathname}>
      <Suspense fallback={<PageLoading />}>
        <Routes location={backgroundLocation ?? location}>{routes}</Routes>
      </Suspense>
      {backgroundLocation && (
        <Suspense fallback={null}>
          <Routes>
            <Route path="/u/:userId" element={<UserProfilePage onLoadError={closeUnloadedModal} />} />
            <Route path="/:atHandle" element={<HandleProfilePage onLoadError={closeUnloadedModal} />} />
          </Routes>
        </Suspense>
      )}
      <Toaster />
    </ErrorBoundary>
  );
}
