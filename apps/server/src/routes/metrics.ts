import { Router } from "express";

import { getOverview, getRouteDetail, getSeries, listRouteStats } from "../controllers/metrics.ts";

export const metricsRouter: Router = Router({ mergeParams: true });

metricsRouter.get("/overview", getOverview);
metricsRouter.get("/series", getSeries);
metricsRouter.get("/routes", listRouteStats);
// the route template has slashes in it, so it travels as a query value
metricsRouter.get("/route", getRouteDetail);
