import {
  handleF68Delete,
  handleF68Get,
  handleF68Post,
} from "../../../../../modules/fmgmake/f68/feature-handlers";
import { getBatch14ProductionDeps } from "../../../../../modules/fmgmake/f68/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF68Get(request, getBatch14ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF68Post(request, getBatch14ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF68Delete(request, getBatch14ProductionDeps());
}
