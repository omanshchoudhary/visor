import { createBrowserRouter } from "react-router";

import { RequireAuth } from "./auth/require-auth.tsx";
import { AppLayout } from "./layout.tsx";
import { AcceptInvite } from "./pages/accept-invite.tsx";
import { ForgotPassword } from "./pages/forgot-password.tsx";
import { IssueDetailPage } from "./pages/issue-detail.tsx";
import { Login } from "./pages/login.tsx";
import { NotFound } from "./pages/not-found.tsx";
import { OrganizationPage } from "./pages/organization.tsx";
import { ProjectAlertsPage } from "./pages/project-alerts.tsx";
import { ProjectDeploysPage } from "./pages/project-deploys.tsx";
import { ProjectIssuesPage } from "./pages/project-issues.tsx";
import { ProjectRoutesPage } from "./pages/project-routes.tsx";
import { ProjectPage } from "./pages/project.tsx";
import { Overview } from "./pages/overview.tsx";
import { Register } from "./pages/register.tsx";
import { ResetPassword } from "./pages/reset-password.tsx";
import { RouteDetailPage } from "./pages/route-detail.tsx";

export const router = createBrowserRouter([
    {
        element: <RequireAuth />,
        children: [
            {
                element: <AppLayout />,
                children: [
                    { path: "/", element: <Overview /> },
                    { path: "/orgs/:organizationId", element: <OrganizationPage /> },
                    {
                        path: "/orgs/:organizationId/projects/:projectId",
                        element: <ProjectPage />,
                    },
                    {
                        path: "/orgs/:organizationId/projects/:projectId/routes",
                        element: <ProjectRoutesPage />,
                    },
                    {
                        path: "/orgs/:organizationId/projects/:projectId/routes/detail",
                        element: <RouteDetailPage />,
                    },
                    {
                        path: "/orgs/:organizationId/projects/:projectId/issues",
                        element: <ProjectIssuesPage />,
                    },
                    {
                        path: "/orgs/:organizationId/projects/:projectId/issues/:issueId",
                        element: <IssueDetailPage />,
                    },
                    {
                        path: "/orgs/:organizationId/projects/:projectId/deploys",
                        element: <ProjectDeploysPage />,
                    },
                    {
                        path: "/orgs/:organizationId/projects/:projectId/alerts",
                        element: <ProjectAlertsPage />,
                    },
                ],
            },
        ],
    },
    { path: "/invites/accept", element: <AcceptInvite /> },
    { path: "/login", element: <Login /> },
    { path: "/register", element: <Register /> },
    { path: "/forgot-password", element: <ForgotPassword /> },
    { path: "/reset-password", element: <ResetPassword /> },
    { path: "*", element: <NotFound /> },
]);
