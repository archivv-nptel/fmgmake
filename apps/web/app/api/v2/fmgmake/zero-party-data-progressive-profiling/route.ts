import {
  handleF53Delete,
  handleF53Get,
  handleF53Post,
} from "../../../../../modules/fmgmake/f53/feature-handlers";
import { getBatch11ProductionDeps } from "../../../../../modules/fmgmake/f53/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF53Get(request, getBatch11ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF53Post(request, getBatch11ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF53Delete(request, getBatch11ProductionDeps());
}
