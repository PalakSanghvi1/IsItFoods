export { VERDICTS, worstVerdict } from './verdict';
export type { Verdict } from './verdict';
export {
  KNOWLEDGE_BASE_SCHEMA_VERSION,
  knowledgeBase,
  knowledgeBaseFileVersions,
  validateKnowledgeBase,
} from './knowledge-base';
export { sourceAnswers } from './knowledge-base/source-answers';
export type { SourceAnswer } from './knowledge-base/source-answers';
export type * from './knowledge-base/types';
export { parseLabel } from './parser/parse-label';
export type { ParsedIngredient, ParsedLabel, StructureProblem } from './parser/parse-label';
export { cleanLabelText } from './parser/clean-label';
export type { CleanedLabel } from './parser/clean-label';
export { matchLabel } from './matcher/match-label';
export { phraseKey } from './matcher/normalize';
export type {
  AppliedQualifier,
  IngredientMatch,
  MatchedIngredient,
  MatchedLabel,
  MatchStatus,
} from './matcher/match-label';
export { judgeLabel } from './judge/judge-label';
export { claimDirection, needsEvidence, overallDirection, sourceVerdict } from './judge/sources';
export type {
  ClaimDirection,
  DietExclusions,
  Direction,
  SaidSources,
  SourceEntry,
  SourceVerdict,
} from './judge/sources';
export type {
  CategoryRef,
  EntryReason,
  ExcludedBy,
  IngredientRef,
  Reason,
  RuleRef,
} from './judge/reasons';
export type {
  DietChoice,
  DietVerdict,
  ExcludedCategory,
  IngredientVerdict,
  MatchVerdict,
  Override,
  VerdictBasis,
} from './judge/judge-label';
export { checkDigit, normalizeBarcode, printedBarcode } from './barcode';
export { contentHash, LABEL_FINGERPRINT_VERSION, labelFingerprint } from './rules/fingerprint';
export {
  EVIDENCE_KINDS,
  RULE_SCOPES,
  ruleRank,
  rulesForProduct,
  saysTheSame,
  validateRules,
} from './rules/rules';
export type { EvidenceKind, Product, ProductRules, RuleScope, SourceRule } from './rules/rules';
export {
  BRAND_RULE_EVIDENCE_KINDS,
  brandRuleProblems,
  brandTakesIn,
  brandText,
  brandWords,
  isException,
  isStoreBarcode,
  nameWords,
  productBrands,
  sameProduct,
} from './rules/brand';
export type {
  BrandProduct,
  BrandRule,
  BrandRuleException,
  NotSame,
  NotTakenIn,
  SameProduct,
  TakenIn,
} from './rules/brand';
export { labelPlaces, openPlaces, placeRefs, placesReached, readingFits } from './review/places';
export type { LabelPlace, PlaceRef } from './review/places';
export { readReading, reviewSuggestion } from './review/review';
export type {
  Check,
  EvidenceFact,
  EvidenceReading,
  RequestedScope,
  Review,
  ReviewContext,
  SuggestedRule,
  Support,
} from './review/review';
export { approvalKey, checkApproval, isWebLink } from './review/approval';
export type {
  ApprovalCheck,
  ApprovalContext,
  ApprovalEvidence,
  ApprovalRule,
  CheckedRule,
  ShopperEvidence,
} from './review/approval';
export {
  brandEvidenceProblems,
  checkMember,
  draftsKey,
  memberKey,
  memberRules,
  readMember,
  recheckMember,
} from './review/members';
export type {
  BrandEvidence,
  MemberCheck,
  MemberContext,
  MemberProduct,
  ReadMember,
} from './review/members';
export { namesFrom, scopeLabel } from './review/text';
export type { RelatedRule, RelationKind, RuleEffect, RuleImpact } from './review/effects';
export { buildRelease, readRelease, RELEASE_FORMAT } from './release/release';
export type { KnowledgeBaseRelease, ReadResult } from './release/release';
