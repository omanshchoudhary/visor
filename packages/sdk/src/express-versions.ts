import express5 from "express";
import express4 from "express4";

export type ExpressLib = typeof express5;

export const EXPRESS_VERSIONS: [string, ExpressLib][] = [
    ["express 4", express4 as unknown as ExpressLib],
    ["express 5", express5],
];
