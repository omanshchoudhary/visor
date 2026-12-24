import { Router } from "express";

import {
    connectSlack,
    disconnectSlack,
    getAlertSettings,
    listAlerts,
    sendTestAlert,
    setEmailAlerts,
    updateRule,
} from "../controllers/alerts.ts";

export const alertsRouter: Router = Router({ mergeParams: true });

alertsRouter.get("/", getAlertSettings);
alertsRouter.get("/history", listAlerts);
alertsRouter.patch("/rules/:kind", updateRule);
alertsRouter.post("/slack", connectSlack);
alertsRouter.delete("/slack", disconnectSlack);
alertsRouter.patch("/email", setEmailAlerts);
alertsRouter.post("/test", sendTestAlert);
