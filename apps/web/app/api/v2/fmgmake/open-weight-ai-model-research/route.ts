import { createBatch16Handlers } from "@/modules/fmgmake/f79/feature-handlers";
import { getBatch16Runtime } from "@/modules/fmgmake/f79/runtime";

const handlers = createBatch16Handlers(getBatch16Runtime).f79OpenWeightModel;

export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
