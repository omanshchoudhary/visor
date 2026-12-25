import cookieParser from "cookie-parser";
import express, { type Express } from "express";

import { config } from "./config.ts";
import { recordDeploy } from "./controllers/deploys.ts";
import { httpLogger } from "./logger.ts";
import { errorHandler, notFound } from "./middleware/error-handler.ts";
import { rejectNullBytes } from "./middleware/reject-null-bytes.ts";
import { requireAuth } from "./middleware/require-auth.ts";
import { requireReadKey } from "./middleware/require-read-key.ts";
import { authRouter } from "./routes/auth.ts";
import { healthHandler } from "./routes/health.ts";
import { ingestRouter } from "./routes/ingest.ts";
import { invitesRouter } from "./routes/invites.ts";
import { organizationsRouter } from "./routes/organizations.ts";
import { readRouter } from "./routes/read.ts";
import { usersRouter } from "./routes/users.ts";

export const app: Express = express();

app.disable("x-powered-by");
app.set("trust proxy", config.TRUST_PROXY_HOPS);
app.use(httpLogger);
app.use(rejectNullBytes);
app.use("/api/ingest", express.json({ limit: "4mb", inflate: false }));
app.use(express.json({ inflate: false }));
app.use(cookieParser());

app.get("/health", healthHandler);
app.use("/api/auth", authRouter);
app.use("/api/ingest", ingestRouter); // sdk sends an ingest key
app.post("/api/deploys", recordDeploy); // so does a deploy script
app.use("/api/read", requireReadKey, readRouter); // mcp sends a read key
app.use("/api/users", requireAuth, usersRouter);
app.use("/api/orgs", requireAuth, organizationsRouter);
app.use("/api/invites", requireAuth, invitesRouter);

app.use(notFound);
app.use(errorHandler);
