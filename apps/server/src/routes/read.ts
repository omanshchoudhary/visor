import { Router } from "express";

import {
    getIssue,
    getOverview,
    getRouteDetail,
    listIssues,
    listRouteStats,
} from "../controllers/read.ts";

export const readRouter: Router = Router();

readRouter.get("/overview", getOverview);
readRouter.get("/issues", listIssues);
readRouter.get("/issues/:issueId", getIssue);
readRouter.get("/routes", listRouteStats);
readRouter.get("/route", getRouteDetail);
