import {
  handleF54Delete,
  handleF54Get,
  handleF54Post,
} from "../../../../../modules/fmgmake/f54/feature-handlers";
import { getBatch11ProductionDeps } from "../../../../../modules/fmgmake/f54/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF54Get(request, getBatch11ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF54Post(request, getBatch11ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF54Delete(request, getBatch11ProductionDeps());
}
