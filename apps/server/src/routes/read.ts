import { Router } from "express";

import { getOverview } from "../controllers/read.ts";

export const readRouter: Router = Router();

readRouter.get("/overview", getOverview);
