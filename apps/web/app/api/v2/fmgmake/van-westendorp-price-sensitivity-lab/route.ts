import {
  handleF51Delete,
  handleF51Get,
  handleF51Post,
} from "../../../../../modules/fmgmake/f51/feature-handlers";
import { getBatch11ProductionDeps } from "../../../../../modules/fmgmake/f51/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF51Get(request, getBatch11ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF51Post(request, getBatch11ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF51Delete(request, getBatch11ProductionDeps());
}
