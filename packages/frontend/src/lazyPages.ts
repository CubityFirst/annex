import { lazyRoute } from "@/lib/lazyRoute";

// Every route that gets its own chunk. The small sign-in, demo and 404 pages
// are imported normally by App instead.

export const DocsLayout = lazyRoute("DocsLayout", () => import("./layouts/DocsLayout").then(m => m.DocsLayout));

// Inside DocsLayout
export const DashboardPage = lazyRoute("DashboardPage", () => import("./pages/DashboardPage").then(m => m.DashboardPage));
export const ProjectPage = lazyRoute("ProjectPage", () => import("./pages/ProjectPage").then(m => m.ProjectPage));
export const DocPage = lazyRoute("DocPage", () => import("./pages/DocPage").then(m => m.DocPage));
export const FilePage = lazyRoute("FilePage", () => import("./pages/FilePage").then(m => m.FilePage));
export const SiteSettingsPage = lazyRoute("SiteSettingsPage", () => import("./pages/SiteSettingsPage").then(m => m.SiteSettingsPage));
export const GraphPage = lazyRoute("GraphPage", () => import("./pages/GraphPage").then(m => m.GraphPage));
export const TagPage = lazyRoute("TagPage", () => import("./pages/TagPage").then(m => m.TagPage));
export const UserSettingsPage = lazyRoute("UserSettingsPage", () => import("./pages/UserSettingsPage").then(m => m.UserSettingsPage));
export const UserProfilePage = lazyRoute("UserProfilePage", () => import("./pages/UserProfilePage").then(m => m.UserProfilePage));
export const HandleProfilePage = lazyRoute("HandleProfilePage", () => import("./pages/HandleProfilePage").then(m => m.HandleProfilePage));
export const PendingInvitesPage = lazyRoute("PendingInvitesPage", () => import("./pages/PendingInvitesPage").then(m => m.PendingInvitesPage));
export const OrgPage = lazyRoute("OrgPage", () => import("./pages/OrgPage").then(m => m.OrgPage));
export const OrgSettingsPage = lazyRoute("OrgSettingsPage", () => import("./pages/OrgSettingsPage").then(m => m.OrgSettingsPage));

// Standalone
export const LandingPage = lazyRoute("LandingPage", () => import("./pages/LandingPage").then(m => m.LandingPage));
export const PublicDocPage = lazyRoute("PublicDocPage", () => import("./pages/PublicDocPage").then(m => m.PublicDocPage));
export const AcceptInvitePage = lazyRoute("AcceptInvitePage", () => import("./pages/AcceptInvitePage").then(m => m.AcceptInvitePage));
export const PrivacyPage = lazyRoute("PrivacyPage", () => import("./pages/PrivacyPage").then(m => m.PrivacyPage));
export const TermsPage = lazyRoute("TermsPage", () => import("./pages/TermsPage").then(m => m.TermsPage));
export const AcknowledgementsPage = lazyRoute("AcknowledgementsPage", () => import("./pages/AcknowledgementsPage").then(m => m.AcknowledgementsPage));
export const TestAudioPage = lazyRoute("TestAudioPage", () => import("./pages/TestAudioPage").then(m => m.TestAudioPage));
export const AnimationsTestPage = lazyRoute("AnimationsTestPage", () => import("./pages/tests/AnimationsTestPage").then(m => m.AnimationsTestPage));
export const HomeVariantsPage = lazyRoute("HomeVariantsPage", () => import("./pages/tests/home/HomeVariantsPage").then(m => m.HomeVariantsPage));
