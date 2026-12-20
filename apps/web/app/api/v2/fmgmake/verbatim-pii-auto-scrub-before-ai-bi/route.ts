import {
  handleF55Delete,
  handleF55Get,
  handleF55Post,
} from "../../../../../modules/fmgmake/f55/feature-handlers";
import { getBatch11ProductionDeps } from "../../../../../modules/fmgmake/f55/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF55Get(request, getBatch11ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF55Post(request, getBatch11ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF55Delete(request, getBatch11ProductionDeps());
}
