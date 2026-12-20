import {
  handleF56Delete,
  handleF56Get,
  handleF56Post,
} from "../../../../../modules/fmgmake/f56/feature-handlers";
import { getBatch12ProductionDeps } from "../../../../../modules/fmgmake/f56/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF56Get(request, getBatch12ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF56Post(request, getBatch12ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF56Delete(request, getBatch12ProductionDeps());
}
