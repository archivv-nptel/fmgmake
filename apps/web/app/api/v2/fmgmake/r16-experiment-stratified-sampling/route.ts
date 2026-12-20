import {
  handleF63Delete,
  handleF63Get,
  handleF63Post,
} from "../../../../../modules/fmgmake/f63/feature-handlers";
import { getBatch13ProductionDeps } from "../../../../../modules/fmgmake/f63/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF63Get(request, getBatch13ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF63Post(request, getBatch13ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF63Delete(request, getBatch13ProductionDeps());
}
