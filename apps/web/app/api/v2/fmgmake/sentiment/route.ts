import {
  handleSentimentDelete,
  handleSentimentGet,
  handleSentimentPatch,
  handleSentimentPost,
} from "../../../../../modules/fmgmake/f04/feature-handlers";
import { getBatch1ProductionDeps } from "../../../../../modules/fmgmake/f04/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleSentimentGet(request, getBatch1ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleSentimentPost(request, getBatch1ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleSentimentPatch(request, getBatch1ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleSentimentDelete(request, getBatch1ProductionDeps());
}
