import {
  handleF57Delete,
  handleF57Get,
  handleF57Post,
} from "../../../../../modules/fmgmake/f57/feature-handlers";
import { getBatch12ProductionDeps } from "../../../../../modules/fmgmake/f57/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF57Get(request, getBatch12ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF57Post(request, getBatch12ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF57Delete(request, getBatch12ProductionDeps());
}
