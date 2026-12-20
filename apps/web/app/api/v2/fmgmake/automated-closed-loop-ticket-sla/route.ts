import {
  handleF64Delete,
  handleF64Get,
  handleF64Post,
} from "../../../../../modules/fmgmake/f64/feature-handlers";
import { getBatch13ProductionDeps } from "../../../../../modules/fmgmake/f64/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF64Get(request, getBatch13ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF64Post(request, getBatch13ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF64Delete(request, getBatch13ProductionDeps());
}
