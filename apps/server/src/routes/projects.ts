import { Router } from "express";

import {
    createProject,
    deleteProject,
    getProject,
    getProjectActivity,
    listProjects,
    updateProject,
} from "../controllers/projects.ts";
import { alertsRouter } from "./alerts.ts";
import { apiKeysRouter } from "./api-keys.ts";
import { deploysRouter } from "./deploys.ts";
import { issuesRouter } from "./issues.ts";
import { metricsRouter } from "./metrics.ts";

export const projectsRouter: Router = Router({ mergeParams: true });

projectsRouter.post("/", createProject);
projectsRouter.get("/", listProjects);
projectsRouter.get("/:projectId", getProject);
projectsRouter.get("/:projectId/activity", getProjectActivity);
projectsRouter.patch("/:projectId", updateProject);
projectsRouter.delete("/:projectId", deleteProject);

projectsRouter.use("/:projectId/keys", apiKeysRouter);
projectsRouter.use("/:projectId/metrics", metricsRouter);
projectsRouter.use("/:projectId/issues", issuesRouter);
projectsRouter.use("/:projectId/deploys", deploysRouter);
projectsRouter.use("/:projectId/alerts", alertsRouter);
