import { createF02RouteHandlers } from "./handlers";

const defaultHandlers = createF02RouteHandlers();

export const POST = defaultHandlers.POST;
export const GET = defaultHandlers.GET;
export const OPTIONS = defaultHandlers.OPTIONS;
