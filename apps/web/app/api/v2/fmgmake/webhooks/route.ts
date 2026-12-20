import {
  handleWebhooksDelete,
  handleWebhooksGet,
  handleWebhooksPatch,
  handleWebhooksPost,
} from "../../../../../modules/fmgmake/f08/feature-handlers";
import { getBatch2ProductionDeps } from "../../../../../modules/fmgmake/f08/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleWebhooksGet(request, getBatch2ProductionDeps());
}

export async function POST(request: Request): Promise<Response> {
  return handleWebhooksPost(request, getBatch2ProductionDeps());
}

export async function PATCH(request: Request): Promise<Response> {
  return handleWebhooksPatch(request, getBatch2ProductionDeps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleWebhooksDelete(request, getBatch2ProductionDeps());
}
