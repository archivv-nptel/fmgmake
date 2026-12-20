import {
  handleMicroSurveysDelete,
  handleMicroSurveysGet,
  handleMicroSurveysPatch,
  handleMicroSurveysPost,
} from "../../../../../modules/fmgmake/f02/feature-handlers";
import { getBatch1ProductionDeps } from "../../../../../modules/fmgmake/f02/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleMicroSurveysGet(request, getBatch1ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleMicroSurveysPost(request, getBatch1ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleMicroSurveysPatch(request, getBatch1ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleMicroSurveysDelete(request, getBatch1ProductionDeps());
}
