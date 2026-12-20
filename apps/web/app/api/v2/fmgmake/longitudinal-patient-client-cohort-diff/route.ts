import {
  handleF62Delete,
  handleF62Get,
  handleF62Post,
} from "../../../../../modules/fmgmake/f62/feature-handlers";
import { getBatch13ProductionDeps } from "../../../../../modules/fmgmake/f62/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF62Get(request, getBatch13ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF62Post(request, getBatch13ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF62Delete(request, getBatch13ProductionDeps());
}
