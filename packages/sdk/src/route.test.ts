import type { Express } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { EXPRESS_VERSIONS, type ExpressLib } from "./express-versions.ts";
import { routeTemplate, UNMATCHED_ROUTE } from "./route.ts";

describe.each(EXPRESS_VERSIONS)("routeTemplate on %s", (_name, express: ExpressLib) => {
    async function templateFor(
        build: (app: Express) => void,
        path: string,
        method: "get" | "post" = "get",
    ): Promise<string> {
        const app = express();
        let settle: ((template: string) => void) | undefined;
        const finished = new Promise<string>((resolve) => {
            settle = resolve;
        });

        app.use((req, res, next) => {
            res.on("finish", () => {
                try {
                    settle?.(routeTemplate(req));
                } catch (error) {
                    settle?.(`threw ${String(error)}`);
                }
            });
            next();
        });
        build(app);

        await request(app)[method](path);

        return finished;
    }

    it("returns a static path unchanged", async () => {
        const template = await templateFor((app) => {
            app.get("/health", (_req, res) => {
                res.sendStatus(200);
            });
        }, "/health");

        expect(template).toBe("/health");
    });

    it("keeps the parameter name instead of the value", async () => {
        const template = await templateFor((app) => {
            app.get("/users/:id", (_req, res) => {
                res.sendStatus(200);
            });
        }, "/users/42");

        expect(template).toBe("/users/:id");
    });

    it("keeps every parameter in a multi parameter route", async () => {
        const template = await templateFor((app) => {
            app.get("/orgs/:orgId/projects/:projectId", (_req, res) => {
                res.sendStatus(200);
            });
        }, "/orgs/acme/projects/checkout");

        expect(template).toBe("/orgs/:orgId/projects/:projectId");
    });

    it.each([
        ["/users/bob@example.test/orders", "/users/:param/orders"],
        ["/users/42/orders", "/users/:param/orders"],
        ["/users/550e8400-e29b-41d4-a716-446655440000/orders", "/users/:param/orders"],
        ["/users/cm4x8k2p90001abcdxyz/orders", "/users/:param/orders"],
    ])("hides the live value when a router hides its params: %s", async (path, expected) => {
        const template = await templateFor((app) => {
            const orders = express.Router();
            orders.get("/orders", (_req, res) => {
                res.sendStatus(200);
            });
            app.use("/users/:id", orders);
        }, path);

        expect(template).toBe(expected);
    });

    it("keeps ordinary mount paths as they are", async () => {
        const template = await templateFor((app) => {
            const router = express.Router();
            router.get("/callback", (_req, res) => {
                res.sendStatus(200);
            });
            app.use("/api/v1/oauth2/organization-settings", router);
        }, "/api/v1/oauth2/organization-settings/callback");

        expect(template).toBe("/api/v1/oauth2/organization-settings/callback");
    });

    it("includes the mount path of a router", async () => {
        const template = await templateFor((app) => {
            const users = express.Router();
            users.get("/:id", (_req, res) => {
                res.sendStatus(200);
            });
            app.use("/api/users", users);
        }, "/api/users/42");

        expect(template).toBe("/api/users/:id");
    });

    it("keeps a parameter that lives in the mount path", async () => {
        const template = await templateFor((app) => {
            const projects = express.Router({ mergeParams: true });
            projects.get("/:projectId", (_req, res) => {
                res.sendStatus(200);
            });
            app.use("/api/orgs/:organizationId/projects", projects);
        }, "/api/orgs/0a9f1c3e/projects/7b2d");

        expect(template).toBe("/api/orgs/:organizationId/projects/:projectId");
    });

    it("only swaps a value that is a whole segment of the mount path", async () => {
        const template = await templateFor((app) => {
            const members = express.Router({ mergeParams: true });
            members.get("/members", (_req, res) => {
                res.sendStatus(200);
            });
            app.use("/teams/:team", members);
        }, "/teams/te/members");

        expect(template).toBe("/teams/:team/members");
    });

    it("swaps a mount path value that arrived url encoded", async () => {
        const template = await templateFor((app) => {
            const files = express.Router({ mergeParams: true });
            files.get("/info", (_req, res) => {
                res.sendStatus(200);
            });
            app.use("/files/:name", files);
        }, "/files/a%20b/info");

        expect(template).toBe("/files/:name/info");
    });

    it.each([
        ["/people/+1%20555/orders", "+1 555"],
        ["/people/caf%c3%a9/orders", "café"],
        ["/people/a%2Fb/orders", "a/b"],
    ])("hides a mount path value however it was encoded: %s", async (path, value) => {
        let seen: unknown;
        const template = await templateFor((app) => {
            const orders = express.Router({ mergeParams: true });
            orders.get("/orders", (req, res) => {
                seen = (req.params as Record<string, string>)["name"];
                res.sendStatus(200);
            });
            app.use("/people/:name", orders);
        }, path);

        expect(seen).toBe(value);
        expect(template).toBe("/people/:name/orders");
    });

    it.each([
        ["a list of patterns", [/^\/reports$/, /^\/exports$/], "/reports", "^\\/reports$"],
        ["an empty path", "", "/", "/"],
    ])("never leaves the route empty for %s", async (_kind, routePath, path, expected) => {
        const template = await templateFor((app) => {
            app.get(routePath, (_req, res) => {
                res.sendStatus(200);
            });
        }, path);

        expect(template).toBe(expected);
    });

    it("walks two levels of mounted routers", async () => {
        const template = await templateFor((app) => {
            const keys = express.Router({ mergeParams: true });
            keys.get("/:apiKeyId", (_req, res) => {
                res.sendStatus(200);
            });

            const projects = express.Router({ mergeParams: true });
            projects.use("/:projectId/keys", keys);

            app.use("/api/orgs/:organizationId/projects", projects);
        }, "/api/orgs/0a9f1c3e/projects/7b2d/keys/f41a");

        expect(template).toBe("/api/orgs/:organizationId/projects/:projectId/keys/:apiKeyId");
    });

    it("ignores the query string", async () => {
        const template = await templateFor((app) => {
            app.get("/users/:id", (_req, res) => {
                res.sendStatus(200);
            });
        }, "/users/42?include=orders");

        expect(template).toBe("/users/:id");
    });

    it("buckets an unmatched request", async () => {
        const template = await templateFor((app) => {
            app.get("/health", (_req, res) => {
                res.sendStatus(200);
            });
        }, "/nothing/here");

        expect(template).toBe(UNMATCHED_ROUTE);
    });

    it("buckets an unmatched method on a known path", async () => {
        const template = await templateFor(
            (app) => {
                app.get("/users/:id", (_req, res) => {
                    res.sendStatus(200);
                });
            },
            "/users/42",
            "post",
        );

        expect(template).toBe(UNMATCHED_ROUTE);
    });

    it("still reports the route when the handler fails", async () => {
        const template = await templateFor((app) => {
            app.get("/users/:id", () => {
                throw new Error("boom");
            });
        }, "/users/42");

        expect(template).toBe("/users/:id");
    });

    it("does not leave a trailing slash on a router root", async () => {
        const template = await templateFor((app) => {
            const users = express.Router();
            users.get("/", (_req, res) => {
                res.sendStatus(200);
            });
            app.use("/api/users", users);
        }, "/api/users");

        expect(template).toBe("/api/users");
    });

    it("keeps a value that looks like another segment", async () => {
        const template = await templateFor((app) => {
            const projects = express.Router({ mergeParams: true });
            projects.get("/:projectId", (_req, res) => {
                res.sendStatus(200);
            });
            app.use("/api/orgs/:organizationId/projects", projects);
        }, "/api/orgs/projects/projects/7b2d");

        expect(template).toBe("/api/orgs/:organizationId/projects/:projectId");
    });
});
