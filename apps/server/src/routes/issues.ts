import { Router } from "express";

import { getIssue, listIssues, updateIssue } from "../controllers/issues.ts";

export const issuesRouter: Router = Router({ mergeParams: true });

issuesRouter.get("/", listIssues);
issuesRouter.get("/:issueId", getIssue);
issuesRouter.patch("/:issueId", updateIssue);
