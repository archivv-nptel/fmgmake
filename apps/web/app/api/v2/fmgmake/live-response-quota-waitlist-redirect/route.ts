import {
  handleF70Delete,
  handleF70Get,
  handleF70Post,
} from "../../../../../modules/fmgmake/f70/feature-handlers";
import { getBatch14ProductionDeps } from "../../../../../modules/fmgmake/f70/runtime";

export async function GET(request: Request): Promise<Response> {
  return handleF70Get(request, getBatch14ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleF70Post(request, getBatch14ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleF70Delete(request, getBatch14ProductionDeps());
}
