import { createBatch16Handlers } from "@/modules/fmgmake/f76/feature-handlers";
import { getBatch16Runtime } from "@/modules/fmgmake/f76/runtime";

const handlers = createBatch16Handlers(getBatch16Runtime).f76FatigueWindow;

export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
