export const EVENT_CONTRACT_VERSION = 1;

export { scrub, scrubAndCut } from "./scrub.ts";

export type RequestEvent = {
    id: string; // generated in the sdk, so a retried batch cannot double count
    route: string; // from routeTemplate
    method: string; // GET, POST
    statusCode: number;
    durationUs: number; // microseconds, same unit the visor server stores
    startedAt: number; // epoch ms
};

export type ErrorEvent = {
    id: string;
    route: string;
    method: string;
    type: string;
    message: string;
    stack: string;
    startedAt: number;
};

// entity shape which is sent as data to visor server
export type IngestBatch = {
    version: typeof EVENT_CONTRACT_VERSION;
    sentAt: number; // epoch ms on the host clock, stamped per attempt so the visor server can measure skew
    events: RequestEvent[];
    errors?: ErrorEvent[];
};
