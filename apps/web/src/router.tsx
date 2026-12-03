import { createBrowserRouter } from "react-router";

import { RequireAuth } from "./auth/require-auth.tsx";
import { AppLayout } from "./layout.tsx";
import { AcceptInvite } from "./pages/accept-invite.tsx";
import { ForgotPassword } from "./pages/forgot-password.tsx";
import { Login } from "./pages/login.tsx";
import { NotFound } from "./pages/not-found.tsx";
import { OrganizationPage } from "./pages/organization.tsx";
import { ProjectPage } from "./pages/project.tsx";
import { Overview } from "./pages/overview.tsx";
import { Register } from "./pages/register.tsx";
import { ResetPassword } from "./pages/reset-password.tsx";
import { RoutesPage } from "./pages/routes.tsx";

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
                    { path: "/routes", element: <RoutesPage /> },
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
