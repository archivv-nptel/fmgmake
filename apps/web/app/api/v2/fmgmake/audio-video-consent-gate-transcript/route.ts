import {
  handleF67Delete,
  handleF67Get,
  handleF67Post,
} from "../../../../../modules/fmgmake/f67/feature-handlers";
import { getBatch14ProductionDeps } from "../../../../../modules/fmgmake/f67/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF67Get(request, getBatch14ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF67Post(request, getBatch14ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF67Delete(request, getBatch14ProductionDeps());
}
