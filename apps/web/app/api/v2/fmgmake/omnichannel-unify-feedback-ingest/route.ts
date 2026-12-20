import {
  handleF58Delete,
  handleF58Get,
  handleF58Post,
} from "../../../../../modules/fmgmake/f58/feature-handlers";
import { getBatch12ProductionDeps } from "../../../../../modules/fmgmake/f58/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF58Get(request, getBatch12ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF58Post(request, getBatch12ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF58Delete(request, getBatch12ProductionDeps());
}
