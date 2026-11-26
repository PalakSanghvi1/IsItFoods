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

export interface RuleRow {
  id: string;
  scope: RuleScope;
  scope_id: string;
  market: string;
  product: ProductNames | null;
  ingredient_id: string;
  within_ingredient_id: string | null;
  comes_from: string[];
  evidence_kind: EvidenceKind;
  evidence_date: string;
  status: RuleStatus;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  submission_id: string | null;
  labels: {
    barcode: string;
    fingerprint: string;
    checked_at: string;
    current_fingerprint: string | null;
  }[];
  evidence: {
    id: string;
    file_path: string | null;
    link: string | null;
    note: string | null;
  } | null;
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
