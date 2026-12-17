/**
 * What the database's admin_* functions answer (supabase/migrations, from 20261125030000_admin.sql),
 * and the product lookup and search that the app calls too.
 */
import type {
  Direction,
  EvidenceKind,
  EvidenceReading,
  PlaceRef,
  Review,
  RuleScope,
} from '@isitfoods/engine';

export type Status = 'pending' | 'needs_info' | 'approved' | 'rejected' | 'done';

export interface ProductNames {
  name: string | null;
  brand: string | null;
}

/** lookup_product's answer, as far as the page uses it. */
export interface Lookup {
  barcode: string;
  found: boolean;
  product:
    | (ProductNames & {
        size: string | null;
        /** Open Food Facts' labels that usually mean another recipe, like "gluten_free". */
        claims: string[] | null;
        brand_id: string | null;
        product_line_id: string | null;
        manufacturer_id: string | null;
      })
    | null;
  ingredients: { text: string; source: string; source_date: string; fingerprint: string } | null;
  attribution: { text: string; url: string; license_url: string } | null;
}

/** search_products' rows, as far as the page uses them. */
export interface FoundProduct extends ProductNames {
  barcode: string;
  size: string | null;
  source: string | null;
  source_date: string | null;
  claims: string[] | null;
}

/** admin_brand_products' answer: a brand's products, and whether there are more than it lists. */
export interface BrandProducts {
  products: Lookup[];
  more: boolean;
}

export interface QueueItem {
  id: string;
  status: Status;
  created_at: string;
  updated_at: string;
  barcode: string | null;
  product: ProductNames | null;
  ingredient_id: string | null;
  comes_from: string[] | null;
  direction: Direction | null;
}

export interface Evidence {
  id: string;
  kind: EvidenceKind | null;
  file_path: string | null;
  link: string | null;
  note: string | null;
  evidence_date: string | null;
}

/** PreCheck in supabase/functions/_shared/pre-check.ts, as far as the page uses it. */
export interface StoredCheck {
  version: 1 | 2 | 3;
  checkedWith: {
    model: string | null;
    prompt: string;
    release: string;
    list: { fingerprint: string; source: string; date: string };
    linkRead: boolean | null;
  };
  reading: EvidenceReading | null;
  places?: PlaceRef[];
  review: Review;
}

export interface Suggestion {
  id: string;
  status: Status;
  created_at: string;
  updated_at: string;
  claim: string;
  barcode: string | null;
  ingredient_id: string | null;
  comes_from: string[] | null;
  requested_scope: 'product' | 'product_line' | 'brand' | null;
  direction: Direction | null;
  safer_for: string[] | null;
  stricter_for: string[] | null;
  label_fingerprint: string | null;
  label_source: string | null;
  label_date: string | null;
  decision_notes: string | null;
  shopper: { id: string; earlier: number; accepted: number };
  evidence: Evidence | null;
  lookup: Lookup | null;
  ai_check: StoredCheck | null;
  ai_checked_at: string | null;
  ai_check_attempts: number;
  ai_check_claimed_at: string | null;
  ai_check_error: string | null;
  rules: { id: string; status: RuleStatus }[];
  actions: { id: string; at: string; action: string; note: string | null }[];
}

export type RuleStatus = 'draft' | 'active' | 'retired';
/** How a product joined its brand rule. */
export type AddedBy = 'approved' | 'automatic' | 'folded';

export interface RuleRow {
  id: string;
  scope: RuleScope;
  scope_id: string;
  market: string;
  product: ProductNames | null;
  ingredient_id: string;
  within_ingredient_id: string | null;
  comes_from: string[];
  /** The maker uses every one of them (`SourceRule.usesAll`). Not there until the database has it. */
  uses_all?: boolean;
  evidence_kind: EvidenceKind;
  evidence_date: string;
  status: RuleStatus;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  submission_id: string | null;
  /** The brand rule it's in, and how it joined. Not there until the database has step 5.6d. */
  brand_rule_id?: string | null;
  added_by?: AddedBy | null;
  labels: {
    barcode: string;
    fingerprint: string;
    checked_at: string;
    current_fingerprint: string | null;
  }[];
  /** Null for a brand rule's product whose evidence is the brand rule's own (admin_brand_rules). */
  evidence: {
    id: string;
    file_path: string | null;
    link: string | null;
    note: string | null;
  } | null;
}

/** admin_brand_names' rows: a brand's name in our data with one maker, in lower case. */
export interface BrandName {
  brand: string;
  /** Null where USDA names no maker. */
  maker: string | null;
  products: number;
  /** Up to three of the products' names. */
  examples: string[];
}

/** Why an exception is one: the evidence names it, it's a look-alike, or the owner left it out. */
export type ExceptionWhy = 'evidence' | 'look_alike' | 'left_out';

/** An exception as it's sent: a product's barcode, or words in its name. */
export type SentException = ({ barcode: string } | { words: string }) & {
  why: ExceptionWhy;
  note: string;
};

export interface BrandRuleExceptionRow {
  id: string;
  /** Either a product, by its stored barcode, or words in a product's name. */
  barcode: string | null;
  words: string | null;
  why: ExceptionWhy;
  note: string;
  added_at: string;
  product: ProductNames | null;
}

/** A brand rule, as admin_brand_rules answers it. Its products are the rules that point at it. */
export interface BrandRuleRow {
  id: string;
  name: string;
  brand_texts: string[];
  brand_owners: string[];
  market: string;
  ingredient_id: string;
  within_ingredient_id: string | null;
  comes_from: string[];
  /** The maker uses every one of them. Not there until the database has it. */
  uses_all?: boolean;
  status: RuleStatus;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  evidence: {
    id: string;
    kind: EvidenceKind;
    date: string;
    file_path: string | null;
    link: string | null;
    note: string | null;
  };
  exceptions: BrandRuleExceptionRow[];
}

/** A product as our sources describe it (brand_product_facts): what a brand rule matches it by. */
export interface ProductFacts {
  barcode: string;
  found: boolean;
  market: string;
  name: string | null;
  brand_name: string | null;
  brand_owner: string | null;
  off: { name: string | null; brands: string | null } | null;
  product: ProductNames & {
    size: string | null;
    brand_id: string | null;
    product_line_id: string | null;
    manufacturer_id: string | null;
  };
  ingredients: { text: string; source: string; source_date: string; fingerprint: string } | null;
}

/** One of a brand rule's products, with the list it was checked against. */
export interface BrandRuleMember {
  rule_id: string;
  added_by: AddedBy;
  checked_at: string;
  checked_fingerprint: string;
  checked_text: string | null;
  facts: ProductFacts;
}

/** A product with the fingerprint of the list that was looked at. */
export interface LookedAt {
  barcode: string;
  fingerprint: string;
}

/** A page of admin_brand_rule_news' answer: what a brand rule has for the owner to look at. */
export interface BrandRuleNewsPage {
  /** Products its names find that nobody has decided about. */
  products: ProductFacts[];
  /** Its own products whose list changed, or that it may not take in now. */
  members: (BrandRuleMember & { facts_key: string })[];
  /** Products the owner didn't tick, which stay away until their list changes. */
  put_away: number;
  next: string | null;
}

/** A product of a brand rule that isn't approved yet, left by a run that stopped. */
export interface BrandRuleDraft {
  rule_id: string;
  barcode: string;
  /** What the owner was looking at (the engine's memberKey). */
  key: string;
  release: string;
  current_release: boolean;
  stored_at: string;
}

export interface Recheck {
  rule_id: string;
  barcode: string;
  checked_fingerprint: string;
  checked_at: string;
  /** The list it was checked against, when the rule was approved here. */
  checked_text: string | null;
  lookup: Lookup;
}

export interface LabelPhotoWaiting {
  id: string;
  barcode: string;
  text: string;
  fingerprint: string;
  photo_path: string;
  created_at: string;
  confirmed_at: string;
  lookup: Lookup;
  /** Active rules checked against another list, which publishing would leave to check again. */
  rules: number;
}

/** A product's list that two shoppers' photos changed, or gave it first (step 6.1b). */
export interface LabelListChange {
  id: string;
  barcode: string;
  changed_at: string;
  /** Null until the owner marks it seen. */
  seen_at: string | null;
  /** The list shoppers saw before, or null when the product had none. */
  before: { text: string; fingerprint: string; source: string; source_date: string } | null;
  /** The list the photos published. */
  text: string;
  fingerprint: string;
  /** Both shoppers' photos, while they're kept. */
  photos: string[];
  lookup: Lookup;
  /** Active rules checked against another list, which now wait to be checked again. */
  rules: number;
}

export interface LabelChanges {
  rechecks: Recheck[];
  photos: LabelPhotoWaiting[];
  /** Not there until the database has step 6.1b: npm run db:push. */
  list_changes?: LabelListChange[];
  /** Label photos more than two days past the time they're kept. */
  photos_overdue?: number;
}

/** A word the owner has looked at. `word_key` is the matcher's spelling of it. */
export interface ReviewedWord {
  id: string;
  word_key: string;
  word: string;
  note: string | null;
  reviewed_at: string;
}

export interface ListRow {
  from: 'label_photo' | 'suggestion';
  barcode: string;
  product: ProductNames;
  text: string;
  date: string;
}
