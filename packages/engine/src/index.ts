export { VERDICTS, worstVerdict } from './verdict';
export type { Verdict } from './verdict';
export {
  KNOWLEDGE_BASE_SCHEMA_VERSION,
  knowledgeBase,
  knowledgeBaseFileVersions,
  validateKnowledgeBase,
} from './knowledge-base';
export type * from './knowledge-base/types';
export { parseLabel } from './parser/parse-label';
export type { ParsedIngredient, ParsedLabel } from './parser/parse-label';
export { matchLabel } from './matcher/match-label';
export type {
  AppliedQualifier,
  IngredientMatch,
  MatchedIngredient,
  MatchedLabel,
  MatchStatus,
} from './matcher/match-label';
export { judgeLabel } from './judge/judge-label';
export type {
  DietChoice,
  DietVerdict,
  ExcludedCategory,
  IngredientVerdict,
  JudgeOptions,
  MatchVerdict,
  MayContainVerdict,
  Override,
  VerdictBasis,
} from './judge/judge-label';
