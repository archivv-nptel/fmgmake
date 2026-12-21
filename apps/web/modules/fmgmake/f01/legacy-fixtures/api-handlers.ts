import type { PrincipalResolver } from "@/modules/api/v2/fmgmake-auth";
import { type ProductionRebacService } from "../f01-rebac";
import { type ProductionMicroSurveyService } from "./f02-micro-surveys";
import { type ProductionProbingService } from "./f03-probing";
import { type ProductionSentimentService } from "./f04-sentiment";
import { type ProductionBranchingService } from "./f05-branching";

export interface Batch1Services {
  readonly rebac: ProductionRebacService;
  readonly microSurveys: ProductionMicroSurveyService;
  readonly probing: ProductionProbingService;
  readonly sentiment: ProductionSentimentService;
  readonly branching: ProductionBranchingService;
}

export interface Batch1HandlerDeps {
  readonly services: Batch1Services;
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (orgId: string) => PrincipalResolver;
}
