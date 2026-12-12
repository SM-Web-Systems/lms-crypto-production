import { Request } from "express";

// User Types

/** Legacy role stored in the `users.role` column (CHECK constraint). */
export type LegacyRole = 'student' | 'lecturer' | 'admin';

/**
 * All RBAC role names from the `roles` table.
 * Matches the 12 system roles seeded by seedRbacData().
 */
export type BuiltInRole =
  | 'student' | 'super-student'
  | 'instructor' | 'teaching-assistant'
  | 'admin' | 'admin-2' | 'super-admin'
  | 'sponsor' | 'employer'
  | 'parent' | 'teacher'
  | 'custom-user';

/** Custom RBAC names are valid; workspace and compatibility labels are separate. */
export type UserRole = BuiltInRole | (string & {});

export interface User {
  id: string;
  name: string;
  email: string;
  password_hash: string | null;  // null / sentinel '$sso$' for AmmaWallet SSO users
  role: LegacyRole;
  walletAddress: string | null;
  wallet_linking_status: 'none' | 'linked' | 'existing_account';
  /** 'local' = password-authenticated; 'ammawallet' = SSO via AmmaWallet */
  auth_provider: 'local' | 'ammawallet';
  /** AmmaWallet numeric user ID (as string) — null for local-only accounts */
  ammawallet_user_id: string | null;
  password_reset_token: string | null;
  password_reset_expires_at: string | null;
  password_changed_at: string | null;
  deletion_status?: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface UserResponse {
  id: string;
  name: string;
  email: string;
  role: LegacyRole;
  walletAddress: string;
  courseCodes?: string[];
}

// Student Types
export interface Student {
  id: string;
  user_id?: string;
  name: string;
  email: string;
  enrollment_number: string;
  department: string;
  semester: number;
  created_at: Date;
  updated_at: Date;
}

export interface StudentResponse {
  id: string;
  userId?: string;
  name: string;
  email: string;
  enrollmentNumber: string;
  department: string;
  semester: number;
  createdAt: string;
  updatedAt?: string;
  walletAddress?: string | null;
  walletLinkingStatus?: 'none' | 'linked' | 'existing_account';
  /** Course access waiting for a student who has no LMS account yet. */
  pendingCourseCodes?: string[];
}

// Submission Types
export type SubmissionStatus = "pending" | "approved" | "rejected";

export interface Submission {
  id: string;
  student_id: string;
  title: string;
  description: string;
  file_name: string;
  file_size: number;
  file_path: string;
  file_mime_type?: string;
  status: SubmissionStatus;
  submitted_at: Date;
  reviewed_at?: Date;
  reviewed_by_id?: string;
  feedback?: string;
  // Phase 1 Course-Centric IA: optional course/week/item context
  course_id?: string;
  week_id?: string;
  item_id?: string;
  grade_status?: string | null;
  graded_by?: string | null;
  proposed_status?: string | null;
  ta_feedback?: string | null;
  review_note?: string | null;
  created_at: Date;
  updated_at: Date;
  // Joined fields
  student_name?: string;
  reviewer_name?: string;
  graded_by_name?: string | null;
}

export interface SubmissionResponse {
  id: string;
  studentId: string;
  studentName: string;
  title: string;
  description: string;
  fileName: string;
  fileSize: number;
  fileUrl: string;
  fileMimeType?: string;
  status: SubmissionStatus;
  submittedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  reviewedById?: string;
  feedback?: string;
  // Phase 1 Course-Centric IA: optional course/week/item context
  courseId?: string;
  weekId?: string;
  itemId?: string;
  createdAt?: string;
  updatedAt?: string;
  // UX-002: staff-only (course.grade) TA review fields
  gradeStatus?: string;
  gradedByName?: string;
  proposedStatus?: string;
  taFeedback?: string;
  reviewNote?: string;
}

// JWT Types
export interface JWTPayload {
  userId: string;
  email: string;
  /** Legacy role from users.role; effective role changes invalidate older tokens. */
  role: LegacyRole;
  /** All assigned RBAC roles (from user_roles table). */
  roles?: UserRole[];
  /** Compared with users.authorization_version on every authenticated request. */
  authorizationVersion?: number;
  studentId?: string;
  /** Set on web sessions that started with AmmaWallet SSO; sign-out then also offers AmmaWallet's sign-out. */
  sso?: 'amma';
  /** A GitHub-issued LMS session follows the specific connection that created it. */
  githubConnectionGeneration?: string;
  // Standard JWT claim set automatically by jsonwebtoken
  iat?: number;
  exp?: number;
}

// Extended Request Type
export interface AuthRequest extends Request {
  user?: JWTPayload;
  /** The verified token for this request, from the Authorization header or the session cookie. */
  authToken?: string;
  /** How the token arrived. */
  authVia?: 'bearer' | 'cookie';
}

// API Response Types
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  message?: string;
  error?: {
    code: string;
    message: string;
    details?: Array<{ field: string; message: string }>;
  };
}

export interface PaginationInfo {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResponse<T> {
  items: T[];
  pagination: PaginationInfo;
}

// Course Document Types
export interface CourseDocument {
  id: string;
  title: string;
  description: string;
  category: string;
  file_name: string;
  file_size: number;
  file_path: string;
  file_mime_type?: string;
  course_ids?: string | null; // JSON array of course IDs; empty/null = open to all
  uploaded_by_id: string;
  uploaded_at: Date;
  created_at: Date;
  updated_at: Date;
  // Joined fields
  uploader_name?: string;
}

export interface CourseDocumentResponse {
  id: string;
  title: string;
  description: string;
  category: string;
  fileName: string;
  fileSize: number;
  fileUrl: string;
  fileMimeType?: string;
  courseIds?: string[];
  uploadedBy: string;
  uploadedById: string;
  uploadedAt: string;
  updatedAt?: string;
}

// Forum Types (BACKEND_UPDATE_REQUIREMENTS)
export interface ForumAuthor {
  id: string;
  name: string;
  email: string | null;
  role: LegacyRole;
  rbacRoles?: string[];
  roleSummaries?: import('../services/roleSummaryService.js').RoleSummary[];
  isDeleted?: boolean;
}

export interface ForumTopicResponse {
  id: string;
  title: string | null;
  body: string | null;
  /** null / undefined = General channel */
  courseId?: string | null;
  author: ForumAuthor;
  createdAt: string;
  updatedAt?: string;
  postCount: number;
  lastPostAt?: string | null;
  isDeleted?: boolean;
  deletionType?: string;
}

export interface ForumPostResponse {
  id: string;
  topicId: string;
  body: string | null;
  author: ForumAuthor;
  createdAt: string;
  updatedAt?: string;
  isDeleted?: boolean;
  deletionType?: string;
}

// Course API Types (BACKEND_UPDATE_REQUIREMENTS)
export type CourseItem =
  | {
      id: string;
      type: "video";
      title: string;
      order?: number;
      url: string;
      description?: string;
      information?: string;
      downloadUrl?: string;
    }
  | {
      id: string;
      type: "link";
      title: string;
      order?: number;
      url: string;
      description?: string;
      information?: string;
    }
  | {
      id: string;
      type: "pdf";
      title: string;
      order?: number;
      documentId?: string;
      fileUrl?: string;
      description?: string;
      information?: string;
    }
  | {
      id: string;
      type: "audio";
      title: string;
      order?: number;
      url: string;
      description?: string;
      information?: string;
      youtubeUrl?: string;
      downloadUrl?: string;
    }
  | {
      id: string;
      type: "text";
      title: string;
      order?: number;
      url?: string;
      description?: string;
      information?: string;
    }
  | {
      id: string;
      type: "quiz";
      title: string;
      order?: number;
      quizId: string;
      description?: string;
      information?: string;
    }
  | {
      id: string;
      type: "assignment";
      title: string;
      order?: number;
      description?: string;
      information?: string;
      maxFileSize?: number;
      allowedMimeTypes?: string[];
    }
  | {
      id: string;
      type: "download";
      title: string;
      order?: number;
      documentId?: string;
      fileUrl?: string;
      fileName: string;
      description?: string;
      information?: string;
    };

export interface CourseSection {
  id: string;
  title: string;
  objective?: string;
  outcome?: string;
  items: CourseItem[];
}

export interface CourseWeek {
  id: string;
  title: string;
  order?: number;
  sections: CourseSection[];
}

export interface Course {
  id: string;
  title: string;
  description?: string;
  courseCode: string;
  sections: CourseSection[];
  hasVideoCheckout?: boolean;
  weeks?: CourseWeek[];
  sponsorLabel?: string;
  /** draft | submitted | approved | rejected | published. Only in the course-staff (access=manage) list. */
  approvalStatus?: string;
  /** Administrator's note when a course was sent back (only on the manage list). */
  approvalNote?: string;
  /** True when the course is archived (suspended or replaced): no new learners, existing ones keep it. */
  archived?: boolean;
  /** Archived in suspended mode: also hidden from the learners who have it. */
  suspended?: boolean;
  /** When it was archived (UTC). */
  archivedAt?: string;
  /** Why it was archived (only on the manage list). */
  archiveReason?: string;
  /** Who archived it (only on the manage list). */
  archivedByName?: string;
  /** The newer version of this course, when there is one. */
  replacedBy?: { id: string; title: string };
}

// Messages API Types (BACKEND_UPDATE_REQUIREMENTS)
export interface ConversationResponse {
  id: string;
  participantIds: [string, string];
  participantNames: [string, string];
  updatedAt: string;
}

export interface MessageResponse {
  id: string;
  conversationId: string;
  senderId: string;
  body: string | null;
  createdAt: string;
  isDeleted?: boolean;
}

export interface AdminMessageResponse extends MessageResponse {
  deletedAt?: string | null;
  deletedBy?: string | null;
  deletionType?: string | null;
  senderName?: string;
  senderEmail?: string;
  originalSenderName?: string | null;
  originalSenderEmail?: string | null;
}

export interface AdminConversationResponse {
  id: string;
  participantIds: [string, string];
  participantNames: [string, string];
  updatedAt: string;
  messageCount: number;
  deletedMessageCount: number;
}

// Course members & user directory (BACKEND_UPDATE_REQUIREMENTS)
export interface UserDirectoryItem {
  id: string;
  name: string;
  email?: string;
  role: LegacyRole;
  rbacRoles?: string[];
  roleSummaries?: import('../services/roleSummaryService.js').RoleSummary[];
  /** True when the account sits above the viewer's level: email masked, higher roles hidden. */
  restricted?: boolean;
  /** Roster profile membership; does not confer current learning access. */
  studentId?: string | null;
  courseCodes?: string[];
  /** Admin directory only: 'disabled' while switched off; 'scheduled' when a disable is booked to start later. */
  accountStatus?: 'active' | 'disabled' | 'scheduled';
  disabledFrom?: string | null;
  disabledUntil?: string | null;
  disabledReason?: string | null;
  disabledAt?: string | null;
}

// Analytics Types
export interface DashboardAnalytics {
  totalStudents: number;
  totalSubmissions: number;
  submissionsByStatus: {
    pending: number;
    approved: number;
    rejected: number;
  };
  studentsByDepartment: Array<{ department: string; count: number }>;
  recentSubmissions: Array<{
    id: string;
    studentName: string;
    title: string;
    status: SubmissionStatus;
    submittedAt: string;
  }>;
}

// Phase A — course completion and NFT application types

export interface CourseLecturer {
  course_id:   string;
  user_id:     string;
  assigned_at: string;
  assigned_by: string | null;
}

export interface LessonCompletion {
  id:           string;
  user_id:      string;
  course_id:    string;
  item_id:      string;
  section_id:   string;
  completed_at: string;
  marked_by:    string | null;
}

export interface CourseCompletionRequirements {
  id:                  string;
  course_id:           string;
  require_all_lessons: number;   // 0/1 boolean
  lesson_threshold:    number;   // 0 = off; >0 = min items needed
  required_quiz_ids:   string;   // JSON array string
  min_quiz_score:      number;
  require_submissions: number;   // 0/1 boolean
  created_at:          string;
  updated_at:          string;
}

export type NftApplicationStatus = 'pending' | 'approved' | 'rejected' | 'minted';
export type LecturerRecommendation = 'approved' | 'not_ready';

export interface CourseNftApplication {
  id:                 string;
  user_id:            string;
  course_id:          string;
  wallet_address:     string;
  status:             NftApplicationStatus;
  applied_at:         string;
  reviewed_at:        string | null;
  reviewed_by:        string | null;
  review_notes:       string | null;
  lecturer_rec:       LecturerRecommendation | null;
  lecturer_rec_notes: string | null;
  lecturer_rec_by:    string | null;
  lecturer_rec_at:    string | null;
  tx_hash:            string | null;
  credential_id:      string | null;
}

// ─── Phase 11 C1a: Payment types ─────────────────────────────────────────────

export type PaymentStatus = 'pending' | 'confirmed' | 'waived' | 'failed' | 'refunded';
export type PaymentMethod = 'manual' | 'waived' | 'paystack' | 'stellar_xlm' | 'stellar_usdc';

export interface CoursePricing {
  id: string;
  course_id: string;
  price_cents: number;
  currency: string;
  is_active: number;
  stellar_price_xlm: number | null;
  stellar_price_usdc: number | null;
  created_at: string;
  updated_at: string;
}

export interface Payment {
  id: string;
  user_id: string;
  course_id: string;
  application_id: string | null;
  amount_cents: number;
  currency: string;
  payment_method: string;
  status: PaymentStatus;
  confirmed_by: string | null;
  confirmed_at: string | null;
  notes: string | null;
  paystack_reference: string | null;
  paystack_access_code: string | null;
  stellar_tx_hash: string | null;
  stellar_memo: string | null;
  stellar_expected_amount: number | null;
  created_at: string;
  updated_at: string;
}

// ─── Phase 11 C2: Freemium tier types ────────────────────────────────────────

export type CertificateTier = 'free' | 'paid';
export type TiersEnabled = 'free_only' | 'paid_only' | 'both';

export interface CertificateBadge {
  id: string;
  user_id: string;
  course_id: string;
  application_id: string;
  badge_svg: string;
  badge_hash: string;
  created_at: string;
}

// ─── Phase 11 C3: Sponsor Cohort types ───────────────────────────────────────

export interface SponsorCohort {
  id: string;
  name: string;
  sponsor_user_id: string;
  course_id: string;
  selected_tier: CertificateTier;
  payment_id: string | null;
  status: 'draft' | 'active' | 'completed';
  created_at: string;
}

export interface SponsorCohortSummary {
  cohortId: string;
  sponsorUserId?: string;
  name: string;
  courseId: string;
  courseName: string;
  selectedTier: CertificateTier;
  status: string;
  memberCount: number;
  appliedCount: number;
  paymentStatus: string | null;
  createdAt: string;
}

export interface CohortMemberDetail {
  userId: string;
  userName: string;
  userEmail: string;
  applicationId: string | null;
  applicationStatus: string | null;
  isEnrolled: boolean;
  addedAt: string;
  lessonProgress: number;
  meetsRequirements: boolean;
  certificateStatus: 'none' | 'badge' | 'nft';
}

export interface CohortCompletionStats {
  totalMembers: number;
  completedCount: number;
  certifiedCount: number;
  avgLessonProgress: number;
}

export interface BulkApplyResult {
  cohortId: string;
  applied: number;
  /** Members' own earlier applications attached to the cohort (counted as applied). */
  linked: number;
  skipped: { userId: string; reason: string }[];
}

export interface BulkPayResult {
  paymentId: string;
  amountCents: number;
  currency: string;
  memberCount: number;
  status: string;
}

// Error Codes
export const ErrorCodes = {
  UNAUTHORIZED:        "UNAUTHORIZED",
  FORBIDDEN:           "FORBIDDEN",
  NOT_FOUND:           "NOT_FOUND",
  VALIDATION_ERROR:    "VALIDATION_ERROR",
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  FILE_TOO_LARGE:      "FILE_TOO_LARGE",
  INVALID_FILE_TYPE:   "INVALID_FILE_TYPE",
  SUBMISSION_LOCKED:   "SUBMISSION_LOCKED",
  DUPLICATE_ENTRY:     "DUPLICATE_ENTRY",
  INTERNAL_ERROR:      "INTERNAL_ERROR",
  SSO_REQUIRED:        "SSO_REQUIRED",
  REQUIREMENTS_NOT_MET: "REQUIREMENTS_NOT_MET",
  WALLET_NOT_LINKED:   "WALLET_NOT_LINKED",
  APPLICATION_EXISTS:  "APPLICATION_EXISTS",
  PAYMENT_REQUIRED:    "PAYMENT_REQUIRED",
  TIER_NOT_AVAILABLE:  "TIER_NOT_AVAILABLE",
  COHORT_NOT_FOUND:    "COHORT_NOT_FOUND",
  COHORT_EMPTY:        "COHORT_EMPTY",
  COHORT_ALREADY_PAID: "COHORT_ALREADY_PAID",
  RATE_LIMITED:        "RATE_LIMITED",
  ALREADY_DELETED:     "ALREADY_DELETED",
  ACCOUNT_DISABLED:    "ACCOUNT_DISABLED",
  COURSE_ARCHIVED:     "COURSE_ARCHIVED",
  COURSE_HAS_RECORDS:  "COURSE_HAS_RECORDS",
} as const;

// Extend Express Request with requestId for request tracing
declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}
