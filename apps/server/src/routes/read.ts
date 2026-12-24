import { Router } from "express";

import { getOverview, listIssues } from "../controllers/read.ts";

export const readRouter: Router = Router();

readRouter.get("/overview", getOverview);
readRouter.get("/issues", listIssues);
