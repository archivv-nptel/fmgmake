import {
  handleConsentFormsDelete,
  handleConsentFormsGet,
  handleConsentFormsPatch,
  handleConsentFormsPost,
} from "../../../../../modules/fmgmake/f07/feature-handlers";
import { getBatch2ProductionDeps } from "../../../../../modules/fmgmake/f07/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleConsentFormsGet(request, getBatch2ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleConsentFormsPost(request, getBatch2ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleConsentFormsPatch(request, getBatch2ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleConsentFormsDelete(request, getBatch2ProductionDeps());
}
