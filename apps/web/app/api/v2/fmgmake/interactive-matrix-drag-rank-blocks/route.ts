import {
  handleF59Delete,
  handleF59Get,
  handleF59Post,
} from "../../../../../modules/fmgmake/f59/feature-handlers";
import { getBatch12ProductionDeps } from "../../../../../modules/fmgmake/f59/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF59Get(request, getBatch12ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF59Post(request, getBatch12ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF59Delete(request, getBatch12ProductionDeps());
}
