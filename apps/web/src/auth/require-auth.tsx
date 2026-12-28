import { Navigate, Outlet, useLocation } from "react-router";

import { PageSpinner } from "../components/spinner.tsx";
import { Unreachable } from "../components/unreachable.tsx";
import { useAuth } from "./context.ts";

export function RequireAuth() {
    const { user, isLoading, unreachable, signedOut } = useAuth();
    const location = useLocation();

    if (isLoading) return unreachable ? <Unreachable /> : <PageSpinner />;
    if (user === null) {
        return <Navigate to="/login" replace state={signedOut ? null : { from: location }} />;
    }
    return <Outlet />;
}
