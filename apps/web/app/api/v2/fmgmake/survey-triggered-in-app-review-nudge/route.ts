import {
  handleF61Delete,
  handleF61Get,
  handleF61Post,
} from "../../../../../modules/fmgmake/f61/feature-handlers";
import { getBatch13ProductionDeps } from "../../../../../modules/fmgmake/f61/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF61Get(request, getBatch13ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF61Post(request, getBatch13ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF61Delete(request, getBatch13ProductionDeps());
}
