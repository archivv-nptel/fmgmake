import {
  handleF65Delete,
  handleF65Get,
  handleF65Post,
} from "../../../../../modules/fmgmake/f65/feature-handlers";
import { getBatch13ProductionDeps } from "../../../../../modules/fmgmake/f65/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF65Get(request, getBatch13ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF65Post(request, getBatch13ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF65Delete(request, getBatch13ProductionDeps());
}
