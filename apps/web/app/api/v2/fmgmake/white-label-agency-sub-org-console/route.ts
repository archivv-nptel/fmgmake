import {
  handleF69Delete,
  handleF69Get,
  handleF69Post,
} from "../../../../../modules/fmgmake/f69/feature-handlers";
import { getBatch14ProductionDeps } from "../../../../../modules/fmgmake/f69/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF69Get(request, getBatch14ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF69Post(request, getBatch14ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF69Delete(request, getBatch14ProductionDeps());
}
