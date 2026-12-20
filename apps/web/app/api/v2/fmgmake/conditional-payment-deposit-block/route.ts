import {
  handleF60Delete,
  handleF60Get,
  handleF60Post,
} from "../../../../../modules/fmgmake/f60/feature-handlers";
import { getBatch12ProductionDeps } from "../../../../../modules/fmgmake/f60/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF60Get(request, getBatch12ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF60Post(request, getBatch12ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF60Delete(request, getBatch12ProductionDeps());
}
