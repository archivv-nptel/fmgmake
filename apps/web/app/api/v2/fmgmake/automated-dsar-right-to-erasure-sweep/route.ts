import { createBatch15Handlers } from "@/modules/fmgmake/f75/feature-handlers";
import { getBatch15Runtime } from "@/modules/fmgmake/f75/runtime";

const handlers = createBatch15Handlers(getBatch15Runtime).f75DsarErasure;

export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
