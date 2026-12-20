import {
  handleF52Delete,
  handleF52Get,
  handleF52Post,
} from "../../../../../modules/fmgmake/f52/feature-handlers";
import { getBatch11ProductionDeps } from "../../../../../modules/fmgmake/f52/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF52Get(request, getBatch11ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF52Post(request, getBatch11ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF52Delete(request, getBatch11ProductionDeps());
}
