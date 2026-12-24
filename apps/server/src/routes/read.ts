import { Router } from "express";

import { getIssue, getOverview, listIssues } from "../controllers/read.ts";

export const readRouter: Router = Router();

readRouter.get("/overview", getOverview);
readRouter.get("/issues", listIssues);
readRouter.get("/issues/:issueId", getIssue);
