export interface CareerVaultHubProps {
  workspaceId: string;
  onNavigateToBlock?: (docId: string, blockId: string) => void;
  onOpenAiSettings?: () => void;
}

export type PluginPlanTier = 'none' | 'trial' | 'pro_managed' | 'byok_license';

export interface PluginEntitlementStatus {
  pluginId: string;
  workspaceId: string;
  planTier: PluginPlanTier;
  managedCreditsLeft: number;
  creditsUsedTotal: number;
  trialClaimedByUser: boolean;
  hasByok: boolean;
  canActivate: boolean;
  reasonCode?: string;
}

export interface SourceMark {
  docId: string;
  blockId: string;
  docTitle: string;
  blockType: string;
  contentText: string;
  imageRefs: string[];
  sourceHash: string;
  markedAt: number;
  lastExtractedHash: string;
  needsExtraction: boolean;
  status: 'active' | 'removed';
}

export type CareerAssetCategory = 'experience' | 'project' | 'skill' | 'cert';

export type PrivacyTier = 'private_only' | 'anonymized' | 'public_ready';

export type TrustTier = 'L1_self' | 'L2_logged' | 'L3_public' | 'L4_attested';

export interface STARPayload {
  situation: string;
  task: string;
  action: string;
  result: string;
}

export interface AssetEvidence {
  docId: string;
  blockId: string;
  contentSha256: string;
  capturedAt: number;
}

export interface CareerAssetDraft {
  category: CareerAssetCategory;
  org: string;
  role: string;
  title: string;
  startIso: string;
  endIso: string;
  star: STARPayload;
  metrics: string[];
  skills: string[];
  privacyTier: PrivacyTier;
}

export interface CareerAsset extends CareerAssetDraft {
  id: string;
  trustTier: TrustTier;
  evidence?: AssetEvidence;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface AssetCandidate {
  id: string;
  sourceDocId: string;
  sourceBlockId: string;
  sourceHash: string;
  draftAsset: CareerAssetDraft;
  followUpQuestion: string;
  status: 'pending' | 'approved' | 'ignored';
  createdAt: number;
  updatedAt: number;
}

export interface AssetRevision {
  revisionId: string;
  assetId: string;
  version: number;
  snapshot: CareerAsset;
  changeReason: string;
  createdAt: number;
}

export interface JDRequirements {
  title: string;
  company?: string;
  mustHaveSkills: string[];
  niceToHaveSkills: string[];
  keywords: string[];
  responsibilities: string[];
  summary: string;
}

export type TargetPlatform = 'ats_pdf' | '104' | '1111' | 'cake' | 'en_cv';

export type LayoutVariant = '104_ats' | 'cake_dense' | 'en_cv';

export type ResumeSectionKind = 'summary' | 'experience' | 'project' | 'skill' | 'cert';

export interface CompiledResumeItem {
  id: string;
  sourceAssetId: string;
  section: ResumeSectionKind;
  heading: string;
  subheading?: string;
  period?: string;
  bullets: string[];
  metrics?: string[];
  skills?: string[];
}

export interface ResumeTemplate {
  id: string;
  name: string;
  kind: 'role_preset' | 'jd_snapshot';
  targetPlatform: TargetPlatform;
  layoutVariant: LayoutVariant;
  jdUrl: string;
  jdRawText: string;
  jdRequirements?: JDRequirements;
  selectedItems: CompiledResumeItem[];
  createdAt: number;
  updatedAt: number;
}

export type ResumeTemplateDraft = Omit<ResumeTemplate, 'id' | 'createdAt' | 'updatedAt'>;

export interface ExtractCandidateSourceRef {
  docId: string;
  blockId: string;
}

export interface ExtractCandidatesResult {
  candidates: AssetCandidate[];
  billingMode?: 'byok' | 'managed_env' | 'manual' | string;
  creditsDeducted?: number;
  managedCreditsLeft?: number;
  skippedCount?: number;
  warnings?: string[];
}

export interface ApproveCandidatePayload {
  asset: CareerAssetDraft;
  followUpAnswer?: string;
  privacyTier: PrivacyTier;
}

export interface ListAssetsParams {
  q?: string;
  category?: string;
  skill?: string;
  privacyTier?: string;
}

export type UpdateAssetPayload = CareerAssetDraft & {
  changeReason?: string;
};

export interface ParseJobDescriptionPayload {
  url?: string;
  rawText?: string;
}

export interface ParseJobDescriptionResult {
  requirements: JDRequirements;
  jdUrl?: string;
  jdRawText?: string;
  source?: string;
}

export interface CompileResumePayload {
  name?: string;
  kind?: 'role_preset' | 'jd_snapshot';
  targetPlatform: TargetPlatform;
  layoutVariant: LayoutVariant;
  jdUrl?: string;
  jdRawText?: string;
  jdRequirements?: JDRequirements;
  roleFocus?: string;
  assetIds?: string[];
  saveTemplate?: boolean;
}

export interface ResumeProfileInfo {
  name?: string;
  email?: string;
  headline?: string;
  location?: string;
  phone?: string;
  website?: string;
}

export interface PlatformExportSection {
  id: string;
  label: string;
  limitHint: string;
  charLimit: number;
  charCount: number;
  content: string;
}

export interface VerifiableClaimEvidence {
  docId: string;
  blockId: string;
  contentSha256: string;
  capturedAt: number;
}

export interface VerifiableAssetClaim {
  claimId: string;
  sourceAssetId: string;
  itemIds: string[];
  category: CareerAssetCategory | ResumeSectionKind;
  title: string;
  trustTier: TrustTier;
  privacyTier: PrivacyTier;
  assetVersion?: number;
  evidence: VerifiableClaimEvidence | null;
}

export interface NraftVerifiableClaimsPayload {
  '@context': string[];
  type: ['VerifiableCredential', 'LearningAndEmploymentRecord'];
  issuer: string;
  validFrom: string;
  credentialSubject: {
    id: string;
    name?: string;
    claims: VerifiableAssetClaim[];
  };
}

export interface JsonResumeExport {
  $schema: string;
  basics: {
    name: string;
    email?: string;
    label?: string;
    summary: string;
    url?: string;
    phone?: string;
    location?: {
      city?: string;
    };
  };
  work: Array<{
    name: string;
    position: string;
    startDate?: string;
    endDate?: string;
    summary?: string;
    highlights: string[];
  }>;
  projects: Array<{
    name: string;
    description?: string;
    startDate?: string;
    endDate?: string;
    highlights: string[];
    keywords: string[];
  }>;
  skills: Array<{
    name: string;
    keywords: string[];
  }>;
  certificates: Array<{
    name: string;
    issuer?: string;
    date?: string;
  }>;
  meta: {
    canonical: string;
    version: string;
    lastModified: string;
    templateId: string;
    templateName: string;
    targetPlatform: TargetPlatform;
    layoutVariant: LayoutVariant;
  };
  'x-nraft-verifiable-claims': NraftVerifiableClaimsPayload;
}
