import { Router } from "express";

import { listDeployMarks, listDeploys } from "../controllers/deploys.ts";

export const deploysRouter: Router = Router({ mergeParams: true });

deploysRouter.get("/", listDeploys);
deploysRouter.get("/marks", listDeployMarks);
