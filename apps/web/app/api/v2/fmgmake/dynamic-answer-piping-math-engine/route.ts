import {
  handleF66Delete,
  handleF66Get,
  handleF66Post,
} from "../../../../../modules/fmgmake/f66/feature-handlers";
import { getBatch14ProductionDeps } from "../../../../../modules/fmgmake/f66/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF66Get(request, getBatch14ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF66Post(request, getBatch14ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF66Delete(request, getBatch14ProductionDeps());
}
