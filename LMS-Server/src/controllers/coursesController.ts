import { compatibleRoleSummaries } from '../services/roleCompatibilityService.js';
import { isAdminTier } from '../services/administratorPolicy.js';
import { Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import AdmZip from 'adm-zip';
import path from 'path';
import fs from 'fs';
import { db, query, queryOne, execute } from '../config/database.js';
import { courseVideosReady } from '../services/courseVideoPlayback.js';
import { courseVideoCheckoutEnabled } from '../services/courseVideoCheckout.js';
import { hasPermission, getUserPermissions } from '../middleware/rbac.js';
import { AuthRequest, Course, CourseSection, CourseWeek, CourseItem, UserDirectoryItem, ErrorCodes } from '../types/index.js';
import { AppError } from '../middleware/errorHandler.js';
import { getDocumentFileUrl, deleteFile } from '../utils/fileUpload.js';
import { createNotification } from '../services/notificationService.js';
import logger from '../utils/logger.js';
import { renderMarkdownToSafeHtml } from '../utils/markdownProcessor.js';
import { parseGitHubUrl, isAllowedOrg, fetchGitHubZip } from '../services/githubImportService.js';

import { canAccessCourse, courseAccessScope } from '../services/courseAccessService.js';
import { getTiersEnabled } from '../services/badgeService.js';
import { assertCourseOpenForEnrolment, courseRecordCounts, suspendedCoursesForLearner } from '../services/courseArchiveService.js';

interface CourseRow {
  id: string;
  title: string;
  description: string | null;
  course_code: string;
  sections: string;
  sponsor_label: string | null;
  approval_status?: string | null;
  approval_note?: string | null;
  archived_at?: string | null;
  archive_mode?: string | null;
  archive_reason?: string | null;
  archived_by_name?: string | null;
  replaced_by_id?: string | null;
  replaced_by_title?: string | null;
  has_video_checkout?: number;
}

/** Archive columns for a course row aliased `c`; staff lists also get the reason and who archived it. */
function archiveSelect(staff: boolean): string {
  return ', c.archived_at, c.archive_mode, r.id AS replaced_by_id, r.title AS replaced_by_title'
    + (staff ? ', c.archive_reason, (SELECT u.name FROM users u WHERE u.id = c.archived_by) AS archived_by_name' : '');
}
const ARCHIVE_JOIN = ' LEFT JOIN courses r ON r.id = c.replaced_by_course_id';

/**
 * Detect whether the stored JSON is a CourseWeek[] (weeks format) or CourseSection[] (legacy).
 * Weeks format: each element has a `sections` sub-array.
 * Legacy format: each element has an `items` sub-array.
 */
function parseStoredJson(sectionsJson: string): { sections: CourseSection[]; weeks?: CourseWeek[] } {
  try {
    const parsed = JSON.parse(sectionsJson || '[]');
    if (!Array.isArray(parsed) || parsed.length === 0) return { sections: [] };
    // Detect weeks format: first element has a `sections` property that is an array
    if (parsed[0] && Array.isArray(parsed[0].sections)) {
      const weeks = parsed as CourseWeek[];
      const flatSections = weeks.flatMap((w) => w.sections ?? []);
      return { sections: flatSections, weeks };
    }
    // Legacy flat sections format
    return { sections: parsed as CourseSection[] };
  } catch {
    return { sections: [] };
  }
}

/** Legacy helper: extract flat sections from stored JSON (works with both formats). */
function parseSections(sectionsJson: string): CourseSection[] {
  return parseStoredJson(sectionsJson).sections;
}

function ensurePdfFileUrls(sections: CourseSection[]): CourseSection[] {
  return sections.map((sec) => ({
    ...sec,
    // A malformed stored entry must not make the whole course unreadable.
    items: (Array.isArray(sec.items) ? sec.items : []).map((item) => {
      if (item.type === 'pdf' && item.documentId && !item.fileUrl) {
        return { ...item, fileUrl: getDocumentFileUrl(item.documentId) };
      }
      return item;
    }),
  }));
}

function ensurePdfFileUrlsWeeks(weeks: CourseWeek[]): CourseWeek[] {
  return weeks.map((w) => ({ ...w, sections: ensurePdfFileUrls(w.sections) }));
}

function rowToCourse(row: CourseRow): Course {
  const { sections, weeks } = parseStoredJson(row.sections);
  const fixedSections = ensurePdfFileUrls(sections);
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? undefined,
    courseCode: row.course_code,
    sections: fixedSections,
    ...(weeks ? { weeks: ensurePdfFileUrlsWeeks(weeks) } : {}),
    ...(row.sponsor_label ? { sponsorLabel: row.sponsor_label } : {}),
    ...(row.approval_status ? { approvalStatus: row.approval_status } : {}),
    ...(row.has_video_checkout ? { hasVideoCheckout: true } : {}),
    // The administrator's note when a course was sent back, so the lecturer can see why (N1).
    ...(row.approval_status === 'rejected' && row.approval_note ? { approvalNote: row.approval_note } : {}),
    ...(row.archived_at ? { archived: true, archivedAt: row.archived_at } : {}),
    ...(row.archived_at && row.archive_mode === 'suspended' ? { suspended: true } : {}),
    ...(row.archived_at && row.archive_reason ? { archiveReason: row.archive_reason } : {}),
    ...(row.archived_at && row.archived_by_name ? { archivedByName: row.archived_by_name } : {}),
    ...(row.archived_at && row.replaced_by_id ? { replacedBy: { id: row.replaced_by_id, title: row.replaced_by_title ?? '' } } : {}),
  };
}

export async function getCourses(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user!.userId;
    const permissions = new Set(getUserPermissions(userId));
    const access = req.query.access;
    if (access !== undefined && access !== 'manage' && access !== 'members' && access !== 'enrolled') {
      throw new AppError('access must be manage, members or enrolled', 400, ErrorCodes.VALIDATION_ERROR);
    }
    if (access === 'manage' && !permissions.has('course.manage')) {
      throw new AppError('Insufficient permissions', 403, ErrorCodes.FORBIDDEN);
    }
    const scope = courseAccessScope(userId, permissions, access === 'manage' || access === 'members' || access === 'enrolled' ? access : 'read');
    const rows = query<CourseRow>(
      // Course staff see each course's approval status so they can submit, approve or reject it on screen.
      'SELECT c.id, c.title, c.description, c.course_code, c.sections, c.sponsor_label'
        + (access === 'manage'
          ? ", c.approval_status, (SELECT w.review_note FROM course_approval_workflow w WHERE w.course_id = c.id) AS approval_note"
          : '')
        + (access === 'enrolled' && courseVideoCheckoutEnabled()
          ? ', (c.archived_at IS NULL AND EXISTS (SELECT 1 FROM course_video_pricing vp WHERE vp.course_id = c.id AND vp.price_minor > 0)) AS has_video_checkout'
          : '')
        + archiveSelect(access === 'manage')
        + ' FROM courses c' + ARCHIVE_JOIN + ' WHERE ' + scope.sql + ' ORDER BY c.title',
      scope.params,
    );
    const courses = rows.map(rowToCourse);
    // A learner's suspended courses are hidden from the list; the dashboard names them and their newer version.
    const suspendedCourses = access === 'enrolled' ? suspendedCoursesForLearner(userId) : undefined;
    res.json({
      success: true,
      data: { courses, ...(suspendedCourses ? { suspendedCourses } : {}) },
      // Duplicate for frontend compatibility: some clients read response.data.courses (e.g. axios)
      courses,
    });
  } catch (error) {
    next(error);
  }
}

export async function getCourse(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;
    const userId = req.user?.userId;
    const row = queryOne<CourseRow>(
      'SELECT c.id, c.title, c.description, c.course_code, c.sections, c.sponsor_label' + archiveSelect(false)
        + ' FROM courses c' + ARCHIVE_JOIN + ' WHERE c.id = ?',
      [id],
    );
    if (!row) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }
    if (!userId || !canAccessCourse(userId, id, new Set(getUserPermissions(userId)))) {
      throw new AppError('You do not have access to this course', 403, ErrorCodes.FORBIDDEN);
    }
    res.json({
      success: true,
      data: rowToCourse(row),
    });
  } catch (error) {
    next(error);
  }
}

const COURSE_CODE_REGEX = /^[A-Z0-9]+(-[A-Z0-9]+)*$/i;

function normalizeCourseCode(v: string): string {
  return String(v).trim().toUpperCase();
}

/** Resolve sections/weeks from body and return the JSON string to store in the DB column. */
/**
 * Stored course content is either a list of weeks (each with `sections`) or a flat list of
 * sections (each with `items`). Reading picks the format from the first entry, so a mixed or
 * malformed list would be saved and then misread. Reject it before saving.
 */
function sectionsShapeErrors(sections: unknown, field: string): Array<{ field: string; message: string }> {
  if (!Array.isArray(sections) || sections.length === 0) return [];
  const kind = (entry: unknown) => {
    const e = entry as Record<string, unknown> | null;
    if (!e || typeof e !== 'object') return 'invalid';
    if (Array.isArray(e.sections)) return 'week';
    if (e.items === undefined || Array.isArray(e.items)) return 'section';
    return 'invalid';
  };
  const kinds = new Set(sections.map(kind));
  if (kinds.has('invalid')) return [{ field, message: `${field} entries must be objects with an items array or a sections array` }];
  if (kinds.size > 1) return [{ field, message: `${field} must be all weeks (with sections) or all sections (with items), not a mix` }];
  if (field === 'weeks' && kinds.has('section')) return [{ field, message: 'weeks entries must each have a sections array' }];
  return [];
}

function resolveStoredSectionsJson(o: Record<string, unknown>): { storedJson: string; flatSections: CourseSection[] } {
  const weeks = o?.weeks;
  const sections = o?.sections;
  if (Array.isArray(weeks) && weeks.length > 0) {
    // Store as weeks format (CourseWeek[])
    const weeksArr = weeks as CourseWeek[];
    const flatSections = weeksArr.flatMap((w) => w.sections ?? []);
    return { storedJson: JSON.stringify(weeksArr), flatSections };
  }
  const sectionsArray = Array.isArray(sections) ? (sections as CourseSection[]) : [];
  return { storedJson: JSON.stringify(sectionsArray), flatSections: sectionsArray };
}

function validateCourseForCreate(body: unknown): { course: Course; storedJson: string; errors: Array<{ field: string; message: string }> } {
  const errors: Array<{ field: string; message: string }> = [];
  const o = body as Record<string, unknown>;
  const title = o?.title;
  const sections = o?.sections;
  const weeks = o?.weeks;
  const courseCodeRaw = o?.courseCode;

  if (title === undefined || title === null || String(title).trim() === '') {
    errors.push({ field: 'title', message: 'Title is required' });
  }
  if (courseCodeRaw === undefined || courseCodeRaw === null || String(courseCodeRaw).trim() === '') {
    errors.push({ field: 'courseCode', message: 'courseCode is required' });
  } else {
    const code = normalizeCourseCode(String(courseCodeRaw));
    if (!COURSE_CODE_REGEX.test(code)) {
      errors.push({ field: 'courseCode', message: 'courseCode must be alphanumeric and hyphens only (e.g. BLOCKCHAIN-101)' });
    }
  }
  if (sections !== undefined && !Array.isArray(sections)) {
    errors.push({ field: 'sections', message: 'sections must be an array' });
  }
  if (weeks !== undefined && !Array.isArray(weeks)) {
    errors.push({ field: 'weeks', message: 'weeks must be an array' });
  }

  const { storedJson, flatSections } = resolveStoredSectionsJson(o);
  const courseCode = courseCodeRaw != null ? normalizeCourseCode(String(courseCodeRaw)) : '';
  const course: Course = {
    id: (o?.id ? String(o.id).trim() : '') || uuidv4(),
    title: title != null ? String(title).trim() : '',
    description: o?.description != null ? String(o.description).trim() : undefined,
    courseCode,
    sections: flatSections,
  };
  return { course, storedJson, errors };
}

export async function createCourse(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { course, storedJson, errors } = validateCourseForCreate(req.body);
    if (errors.length > 0) {
      throw new AppError('Validation failed', 400, ErrorCodes.VALIDATION_ERROR, errors);
    }

    const existing = queryOne<{ id: string }>('SELECT id FROM courses WHERE id = ?', [course.id]);
    if (existing) {
      throw new AppError('A course with this id already exists', 400, ErrorCodes.DUPLICATE_ENTRY);
    }
    const codeExists = queryOne<{ id: string }>('SELECT id FROM courses WHERE course_code = ?', [course.courseCode]);
    if (codeExists) {
      throw new AppError('A course with this courseCode already exists', 400, ErrorCodes.DUPLICATE_ENTRY);
    }

    const sponsorLabel = (req.body as Record<string, unknown>)?.sponsorLabel;
    const sponsorLabelVal = sponsorLabel != null && String(sponsorLabel).trim() !== '' ? String(sponsorLabel).trim() : null;

    // Determine tenant_id: auto-set for tenant admins, explicit for super-admins, NULL otherwise
    let tenantId: string | null = null;
    if (isAdminTier(req) && req.user && hasPermission(req.user.userId, 'course.delete')) {
      const hasTenantManage = queryOne<{ name: string }>(
        `SELECT p.name FROM permissions p
         JOIN role_permissions rp ON p.id = rp.permission_id
         JOIN user_roles ur ON rp.role_id = ur.role_id
         WHERE ur.user_id = ? AND p.name = 'tenant.manage'`,
        [req.user.userId]
      );
      if (!hasTenantManage) {
        // Tenant admin: auto-set to their tenant
        const tenantAdmin = queryOne<{ tenant_id: string }>(
          `SELECT tenant_id FROM tenant_users WHERE user_id = ? AND tenant_role = 'admin' LIMIT 1`,
          [req.user.userId]
        );
        if (tenantAdmin) {
          tenantId = tenantAdmin.tenant_id;
        }
      }
    }

    // Role-aware approval_status: users with course.approve → published, else → draft
    const approvalStatus = req.user?.userId && hasPermission(req.user.userId, 'course.approve')
      ? 'published'
      : 'draft';

    execute(
      'INSERT INTO courses (id, title, description, course_code, sections, sponsor_label, tenant_id, approval_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [course.id, course.title, course.description ?? null, course.courseCode, storedJson, sponsorLabelVal, tenantId, approvalStatus]
    );

    // A new instructor draft must be discoverable by its creator without enrollment.
    if (req.user?.userId && !(isAdminTier(req) && hasPermission(req.user.userId, 'course.delete'))) {
      execute('INSERT OR IGNORE INTO course_lecturers (course_id, user_id) VALUES (?, ?)', [course.id, req.user.userId]);
    }

    const row = queryOne<CourseRow>('SELECT id, title, description, course_code, sections, sponsor_label FROM courses WHERE id = ?', [course.id]);
    if (!row) {
      throw new AppError('Failed to create course', 500, ErrorCodes.INTERNAL_ERROR);
    }

    res.status(201).json({
      success: true,
      data: rowToCourse(row),
    });
  } catch (error) {
    next(error);
  }
}

export async function updateCourse(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;
    const existing = queryOne<CourseRow>('SELECT id, title, description, course_code, sections, sponsor_label FROM courses WHERE id = ?', [id]);
    if (!existing) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }

    const o = (req.body || {}) as Record<string, unknown>;
    const errors: Array<{ field: string; message: string }> = [];
    if (o.title !== undefined && (o.title === null || String(o.title).trim() === '')) {
      errors.push({ field: 'title', message: 'Title cannot be empty' });
    }
    if (o.courseCode !== undefined && (o.courseCode === null || String(o.courseCode).trim() === '')) {
      errors.push({ field: 'courseCode', message: 'courseCode cannot be empty' });
    } else if (o.courseCode !== undefined) {
      const code = normalizeCourseCode(String(o.courseCode));
      if (!COURSE_CODE_REGEX.test(code)) {
        errors.push({ field: 'courseCode', message: 'courseCode must be alphanumeric and hyphens only' });
      }
    }
    if (o.sections !== undefined && !Array.isArray(o.sections)) {
      errors.push({ field: 'sections', message: 'sections must be an array' });
    }
    if (o.weeks !== undefined && !Array.isArray(o.weeks)) {
      errors.push({ field: 'weeks', message: 'weeks must be an array' });
    }
    errors.push(...sectionsShapeErrors(o.sections, 'sections'), ...sectionsShapeErrors(o.weeks, 'weeks'));
    if (errors.length > 0) {
      throw new AppError('Validation failed', 400, ErrorCodes.VALIDATION_ERROR, errors);
    }

    const title = o.title !== undefined ? String(o.title).trim() : existing.title;
    const description = o.description !== undefined ? (o.description != null ? String(o.description).trim() : null) : existing.description;
    let courseCode = existing.course_code;
    if (o.courseCode !== undefined) {
      courseCode = normalizeCourseCode(String(o.courseCode));
      const codeExists = queryOne<{ id: string }>('SELECT id FROM courses WHERE course_code = ? AND id != ?', [courseCode, id]);
      if (codeExists) {
        throw new AppError('A course with this courseCode already exists', 400, ErrorCodes.DUPLICATE_ENTRY);
      }
    }

    // Resolve what to store: prefer weeks if provided, else sections, else existing
    let storedJson: string;
    if (o.weeks !== undefined || o.sections !== undefined) {
      storedJson = resolveStoredSectionsJson(o).storedJson;
    } else {
      storedJson = existing.sections;
    }

    const sponsorLabel = o.sponsorLabel !== undefined
      ? (o.sponsorLabel != null && String(o.sponsorLabel).trim() !== '' ? String(o.sponsorLabel).trim() : null)
      : existing.sponsor_label;

    execute('UPDATE courses SET title = ?, description = ?, course_code = ?, sections = ?, sponsor_label = ? WHERE id = ?', [
      title,
      description ?? null,
      courseCode,
      storedJson,
      sponsorLabel,
      id,
    ]);

    const row = queryOne<CourseRow>('SELECT id, title, description, course_code, sections, sponsor_label FROM courses WHERE id = ?', [id]);
    res.json({
      success: true,
      data: rowToCourse(row!),
    });
  } catch (error) {
    next(error);
  }
}

const VALID_ITEM_TYPES = ['video', 'link', 'pdf', 'text', 'audio', 'quiz', 'assignment', 'download'] as const;
const URL_REQUIRED_TYPES = ['video', 'link', 'audio'];

export async function importCourseContent(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;
    const existing = queryOne<CourseRow>(
      'SELECT id, title, description, course_code, sections, sponsor_label FROM courses WHERE id = ?',
      [id],
    );
    if (!existing) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }

    const body = req.body as { sections?: unknown; mode?: string };
    const mode = body.mode === 'replace' ? 'replace' : 'append';

    if (!body.sections || !Array.isArray(body.sections) || body.sections.length === 0) {
      res.status(400).json({
        success: false,
        error: { message: 'sections must be a non-empty array' },
      });
      return;
    }

    const errors: Array<{ section: number; item?: number; field: string; message: string }> = [];
    const importedSections: CourseSection[] = [];
    let totalItems = 0;

    for (let si = 0; si < body.sections.length; si++) {
      const sec = body.sections[si] as Record<string, unknown>;
      const secTitle = typeof sec.title === 'string' ? sec.title.trim() : '';
      if (!secTitle) {
        errors.push({ section: si, field: 'title', message: 'Section title is required' });
        continue;
      }

      const items: CourseItem[] = [];
      const rawItems = Array.isArray(sec.items) ? sec.items : [];

      for (let ii = 0; ii < rawItems.length; ii++) {
        const raw = rawItems[ii] as Record<string, unknown>;
        const itemType = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
        const itemTitle = typeof raw.title === 'string' ? raw.title.trim() : '';

        if (!VALID_ITEM_TYPES.includes(itemType as typeof VALID_ITEM_TYPES[number])) {
          errors.push({ section: si, item: ii, field: 'type', message: `Invalid type "${itemType}"` });
          continue;
        }
        if (!itemTitle) {
          errors.push({ section: si, item: ii, field: 'title', message: 'Item title is required' });
          continue;
        }

        if (URL_REQUIRED_TYPES.includes(itemType)) {
          const url = typeof raw.url === 'string' ? raw.url.trim() : '';
          if (!url) {
            errors.push({ section: si, item: ii, field: 'url', message: `url is required for ${itemType} items` });
            continue;
          }
        }
        if (itemType === 'quiz') {
          const quizId = typeof raw.quizId === 'string' ? raw.quizId.trim() : '';
          if (!quizId) {
            errors.push({ section: si, item: ii, field: 'quizId', message: 'quizId is required for quiz items' });
            continue;
          }
        }
        if (itemType === 'download') {
          const fileName = typeof raw.fileName === 'string' ? raw.fileName.trim() : '';
          if (!fileName) {
            errors.push({ section: si, item: ii, field: 'fileName', message: 'fileName is required for download items' });
            continue;
          }
        }

        const item: CourseItem = {
          id: uuidv4(),
          type: itemType,
          title: itemTitle,
          order: ii + 1,
          ...(raw.url && typeof raw.url === 'string' ? { url: raw.url.trim() } : {}),
          ...(raw.documentId && typeof raw.documentId === 'string' ? { documentId: raw.documentId.trim() } : {}),
          ...(raw.fileUrl && typeof raw.fileUrl === 'string' ? { fileUrl: raw.fileUrl.trim() } : {}),
          ...(raw.quizId && typeof raw.quizId === 'string' ? { quizId: raw.quizId.trim() } : {}),
          ...(raw.description && typeof raw.description === 'string' ? { description: raw.description.trim() } : {}),
          ...(raw.information && typeof raw.information === 'string' ? { information: raw.information.trim() } : {}),
          ...(raw.fileName && typeof raw.fileName === 'string' ? { fileName: raw.fileName.trim() } : {}),
        } as CourseItem;

        items.push(item);
        totalItems++;
      }

      importedSections.push({
        id: uuidv4(),
        title: secTitle,
        objective: typeof sec.objective === 'string' ? sec.objective.trim() : undefined,
        outcome: typeof sec.outcome === 'string' ? sec.outcome.trim() : undefined,
        items,
      });
    }

    if (errors.length > 0) {
      res.status(400).json({
        success: false,
        error: { message: 'Import validation failed', details: errors },
      });
      return;
    }

    const existingSections = parseSections(existing.sections);
    const finalSections = mode === 'replace' ? importedSections : [...existingSections, ...importedSections];

    execute('UPDATE courses SET sections = ? WHERE id = ?', [JSON.stringify(finalSections), id]);

    const row = queryOne<CourseRow>(
      'SELECT id, title, description, course_code, sections, sponsor_label FROM courses WHERE id = ?',
      [id],
    );

    res.json({
      success: true,
      data: {
        sectionsImported: importedSections.length,
        itemsImported: totalItems,
        course: rowToCourse(row!),
      },
    });
  } catch (error) {
    next(error);
  }
}

const ZIP_MAX_ENTRIES = 200;
const ZIP_MAX_EXTRACTED_BYTES = 200 * 1024 * 1024; // 200 MB

const MIME_FROM_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppsx': 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
  '.zip': 'application/zip',
};

const ALLOWED_DOC_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/zip',
  'text/plain',
  'text/markdown',
  'application/json',
  'image/png',
  'image/jpeg',
  'image/gif',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
]);

function inferMime(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return MIME_FROM_EXT[ext] || 'application/octet-stream';
}

export function itemTypeFromMime(mime: string): 'pdf' | 'download' | 'text' {
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'text/markdown') return 'text';
  return 'download';
}

function stripExt(fileName: string): string {
  const base = path.basename(fileName);
  const ext = path.extname(base);
  return ext ? base.slice(0, -ext.length) : base;
}

export interface ZipPreviewResult {
  sections: Array<{
    title: string;
    week: string;
    items: Array<{
      title: string;
      type: 'pdf' | 'download' | 'text';
      fileName: string;
      documentId: string;
      information?: string;
      warnings: string[];
    }>;
  }>;
  warnings: string[];
  filesStored: number;
  filesSkipped: number;
}

/**
 * Shared ZIP processing — opens a ZIP, filters/validates entries, stores documents,
 * and returns a preview structure. Used by both ZIP upload and GitHub import.
 */
export function processZipPreview(
  zipPath: string,
  courseId: string,
  uploadedById: string,
  subPath?: string,
): ZipPreviewResult {
  const normalizedSubPath = subPath?.trim() || undefined;

  let zip: AdmZip;
  try {
    zip = new AdmZip(zipPath);
  } catch {
    throw new AppError('File is not a valid ZIP archive', 400, ErrorCodes.VALIDATION_ERROR);
  }
  const entries = zip.getEntries();

  // Filter out directories, __MACOSX, dotfiles, path traversal
  let validEntries = entries.filter((e) => {
    if (e.isDirectory) return false;
    const name = e.entryName;
    if (name.startsWith('__MACOSX') || name.startsWith('.')) return false;
    if (name.includes('..')) return false;
    const baseName = path.basename(name);
    if (baseName.startsWith('.')) return false;
    return true;
  });

  // If subPath specified, filter entries to only those under that path
  // (GitHub zipballs have a root dir like "org-repo-sha/"; strip it first)
  if (normalizedSubPath) {
    const normalizedSub = normalizedSubPath.replace(/^\/+/, '').replace(/\/+$/, '');
    validEntries = validEntries.filter((e) => {
      // Strip the first path component (GitHub zipball root)
      const parts = e.entryName.split('/');
      const withoutRoot = parts.slice(1).join('/');
      return withoutRoot.startsWith(normalizedSub + '/') || withoutRoot === normalizedSub;
    });
  }

  if (validEntries.length === 0) {
    throw new AppError('ZIP contains no extractable files', 400, ErrorCodes.VALIDATION_ERROR);
  }

  if (validEntries.length > ZIP_MAX_ENTRIES) {
    throw new AppError(
      `ZIP contains ${validEntries.length} files, max ${ZIP_MAX_ENTRIES}`,
      400,
      ErrorCodes.VALIDATION_ERROR,
    );
  }

  const totalSize = validEntries.reduce((sum, e) => sum + e.header.size, 0);
  if (totalSize > ZIP_MAX_EXTRACTED_BYTES) {
    throw new AppError(
      `Extracted size ${Math.round(totalSize / 1024 / 1024)}MB exceeds ${ZIP_MAX_EXTRACTED_BYTES / 1024 / 1024}MB limit`,
      400,
      ErrorCodes.VALIDATION_ERROR,
    );
  }

  type PreviewItem = {
    title: string;
    type: 'pdf' | 'download' | 'text';
    fileName: string;
    documentId: string;
    information?: string;
    warnings: string[];
  };
  type PreviewSection = { title: string; week: string; items: PreviewItem[] };

  const sectionMap = new Map<string, PreviewSection>();
  const warnings: string[] = [];
  let filesStored = 0;
  let filesSkipped = 0;

  const uploadDir = process.env.UPLOAD_DIR || path.resolve(process.cwd(), 'uploads');
  const now = new Date();
  const docDir = path.join(uploadDir, 'documents', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'));
  if (!fs.existsSync(docDir)) {
    fs.mkdirSync(docDir, { recursive: true });
  }

  for (const entry of validEntries) {
    const parts = entry.entryName.split('/').filter(Boolean);
    const fileName = parts[parts.length - 1];
    const mime = inferMime(fileName);

    if (!ALLOWED_DOC_MIMES.has(mime)) {
      filesSkipped++;
      warnings.push(`Skipped "${fileName}" (unsupported type: ${mime})`);
      continue;
    }

    // Determine section mapping from folder structure
    // For GitHub zipballs, skip the root directory (first component)
    let mappingParts = parts;
    if (normalizedSubPath !== undefined) {
      // GitHub import: strip root dir
      mappingParts = parts.slice(1);
      // Also strip the subPath prefix from mapping
      const subParts = normalizedSubPath.replace(/^\/+/, '').replace(/\/+$/, '').split('/').filter(Boolean);
      if (subParts.length > 0) {
        mappingParts = mappingParts.slice(subParts.length);
      }
    }

    let weekTitle: string;
    let sectionTitle: string;
    if (mappingParts.length >= 3) {
      weekTitle = mappingParts[0];
      sectionTitle = mappingParts[1];
    } else if (mappingParts.length === 2) {
      weekTitle = mappingParts[0];
      sectionTitle = 'Imported';
    } else {
      weekTitle = 'Imported';
      sectionTitle = 'Imported';
    }

    const docId = uuidv4();
    const ext = path.extname(fileName);
    const storedName = `${docId}${ext}`;
    const storedPath = path.join(docDir, storedName);

    const buffer = entry.getData();
    fs.writeFileSync(storedPath, buffer);

    execute(
      `INSERT INTO course_documents (id, title, description, category, file_name, file_size, file_path, file_mime_type, course_ids, uploaded_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        docId,
        stripExt(fileName),
        'Imported from ZIP',
        'Course Materials',
        fileName,
        buffer.length,
        storedPath,
        mime,
        JSON.stringify([courseId]),
        uploadedById,
      ],
    );
    filesStored++;

    // Render markdown to sanitized HTML
    let information: string | undefined;
    if (mime === 'text/markdown') {
      const mdContent = buffer.toString('utf-8');
      information = renderMarkdownToSafeHtml(mdContent);
    }

    const key = `${weekTitle}||${sectionTitle}`;
    if (!sectionMap.has(key)) {
      sectionMap.set(key, { title: sectionTitle, week: weekTitle, items: [] });
    }
    sectionMap.get(key)!.items.push({
      title: stripExt(fileName),
      type: itemTypeFromMime(mime),
      fileName,
      documentId: docId,
      ...(information ? { information } : {}),
      warnings: [],
    });
  }

  // Check for duplicate file names within each section
  for (const section of sectionMap.values()) {
    const nameCount = new Map<string, number>();
    for (const item of section.items) {
      const n = item.fileName.toLowerCase();
      nameCount.set(n, (nameCount.get(n) || 0) + 1);
    }
    for (const item of section.items) {
      const n = item.fileName.toLowerCase();
      if ((nameCount.get(n) || 0) > 1) {
        item.warnings.push(`Duplicate: "${item.fileName}" in section "${section.title}"`);
      }
    }
  }

  return {
    sections: [...sectionMap.values()],
    warnings,
    filesStored,
    filesSkipped,
  };
}

export function importZipContent(req: AuthRequest, res: Response, next: NextFunction): void {
  const uploadedPath = req.file?.path;
  try {
    const { id } = req.params;
    const existing = queryOne<CourseRow>(
      'SELECT id, title, description, course_code, sections, sponsor_label FROM courses WHERE id = ?',
      [id],
    );
    if (!existing) {
      if (uploadedPath) deleteFile(uploadedPath);
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }

    if (!req.file) {
      throw new AppError('ZIP file is required', 400, ErrorCodes.VALIDATION_ERROR);
    }

    const result = processZipPreview(req.file.path, id, req.user!.userId);
    deleteFile(req.file.path);

    res.json({ success: true, data: { preview: result } });
  } catch (error) {
    if (uploadedPath) deleteFile(uploadedPath);
    next(error);
  }
}

export async function importGitHubContent(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;
    const existing = queryOne<CourseRow>(
      'SELECT id, title, description, course_code, sections, sponsor_label FROM courses WHERE id = ?',
      [id],
    );
    if (!existing) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }

    const { repoUrl, subPath, ref = 'main' } = req.body as {
      repoUrl?: string;
      subPath?: string;
      ref?: string;
    };

    if (!repoUrl || typeof repoUrl !== 'string') {
      throw new AppError('repoUrl is required', 400, ErrorCodes.VALIDATION_ERROR);
    }

    const safeRef = (typeof ref === 'string' && ref.trim()) ? ref.trim() : 'main';

    const { owner, repo } = parseGitHubUrl(repoUrl);
    if (!isAllowedOrg(owner)) {
      throw new AppError(
        `Repository owner '${owner}' is not in the allowed list`,
        403,
        ErrorCodes.FORBIDDEN,
      );
    }

    let zipPath: string | undefined;
    try {
      zipPath = await fetchGitHubZip(owner, repo, safeRef);
      const result = processZipPreview(zipPath, id, req.user!.userId, subPath);
      res.json({ success: true, data: { preview: result } });
    } finally {
      if (zipPath) deleteFile(zipPath);
    }
  } catch (error) {
    next(error);
  }
}

export async function deleteCourse(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;
    const existing = queryOne<{ id: string }>('SELECT id FROM courses WHERE id = ?', [id]);
    if (!existing) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }
    // Certificates, payments and cohorts must keep their course: archive such a course instead.
    const records = courseRecordCounts(id);
    if (records.certificates || records.applications || records.payments || records.cohorts) {
      throw new AppError(
        'This course has certificates, payments or cohorts, so it cannot be deleted. Archive it instead: '
          + 'it stops taking new learners and everything already issued keeps working.',
        409,
        ErrorCodes.COURSE_HAS_RECORDS,
      );
    }
    db.transaction(() => {
      execute('UPDATE courses SET replaced_by_course_id = NULL WHERE replaced_by_course_id = ?', [id]);
      execute('DELETE FROM courses WHERE id = ?', [id]);
    })();
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
}

// --- Course members (Course members & user directory API) ---

export async function getCourseMembers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      throw new AppError('Authentication required', 401, ErrorCodes.UNAUTHORIZED);
    }

    const { id: courseId } = req.params;
    const course = queryOne<{ id: string; course_code: string }>('SELECT id, course_code FROM courses WHERE id = ?', [courseId]);
    if (!course) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }
    if (!canAccessCourse(userId, courseId, new Set(getUserPermissions(userId)), 'members')) {
      throw new AppError('You do not have access to this course', 403, ErrorCodes.FORBIDDEN);
    }

    const rows = query<{ id: string; name: string; email: string; studentId: string | null }>(
      `SELECT u.id, u.name, u.email, s.id AS studentId
       FROM users u
       LEFT JOIN students s ON s.user_id = u.id
       INNER JOIN user_course_codes c ON c.user_id = u.id
       WHERE c.course_code = ?
       ORDER BY u.name`,
      [course.course_code]
    );
    const summaries=compatibleRoleSummaries(rows.map(row=>row.id));
    // Privacy: only the course's staff (lecturer, TA, administrator in scope) see members' emails.
    // A learner sees classmates' names only.
    const seesEmails = canAccessCourse(userId, courseId, new Set(getUserPermissions(userId)), 'staff');
    const members: UserDirectoryItem[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: seesEmails || r.id === userId ? r.email : '',
      ...summaries.get(r.id)!,
      studentId: r.studentId,
    }));

    // F32: learners also need their course instructors (name only) to start a conversation with them.
    const instructors = query<{ id: string; name: string }>(
      `SELECT u.id, u.name FROM course_lecturers cl JOIN users u ON u.id = cl.user_id
       WHERE cl.course_id = ? ORDER BY u.name`,
      [courseId]
    );

    res.json({
      success: true,
      data: { members, instructors },
    });
  } catch (error) {
    next(error);
  }
}

export async function addCourseMember(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id: courseId } = req.params;
    const { userId: rawUserId } = req.body;

    const course = queryOne<{ id: string; course_code: string }>('SELECT id, course_code FROM courses WHERE id = ?', [courseId]);
    if (!course) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }

    // Resolve user: try users table first, then students table (frontend may send student.id)
    let targetUserId = rawUserId;
    let user = queryOne<{ id: string }>('SELECT id FROM users WHERE id = ?', [targetUserId]);
    if (!user) {
      const student = queryOne<{ user_id: string }>('SELECT user_id FROM students WHERE id = ?', [targetUserId]);
      if (student?.user_id) {
        targetUserId = student.user_id;
        user = queryOne<{ id: string }>('SELECT id FROM users WHERE id = ?', [targetUserId]);
      }
    }
    if (!user) {
      throw new AppError('User not found', 404, ErrorCodes.NOT_FOUND);
    }

    const existing = queryOne<{ user_id: string }>(
      'SELECT user_id FROM user_course_codes WHERE user_id = ? AND course_code = ?',
      [targetUserId, course.course_code]
    );
    if (existing) {
      res.json({ success: true });
      return;
    }
    assertCourseOpenForEnrolment(courseId);

    execute('INSERT INTO user_course_codes (user_id, course_code) VALUES (?, ?)', [targetUserId, course.course_code]);

    // Phase 23 C3: Emit enrollment notifications (best-effort)
    try {
      const courseInfo = queryOne<{ title: string }>(
        'SELECT title FROM courses WHERE id = ?',
        [courseId]
      );
      if (courseInfo) {
        createNotification({
          userId: targetUserId,
          type: 'course_enrolled',
          title: 'Course Enrolled',
          body: `You have been enrolled in "${courseInfo.title}"`,
          link: '/student/course',
        });
        // Notify the admin who performed the enrollment
        if (req.user!.userId !== targetUserId) {
          createNotification({
            userId: req.user!.userId,
            type: 'new_enrollment',
            title: 'New Enrollment',
            body: `A student has enrolled in "${courseInfo.title}"`,
          });
        }
      }
    } catch {
      // best-effort
    }

    const rows = query<{ id: string; name: string; email: string; studentId: string | null }>(
      `SELECT u.id, u.name, u.email, s.id AS studentId
       FROM users u
       LEFT JOIN students s ON s.user_id = u.id
       INNER JOIN user_course_codes c ON c.user_id = u.id
       WHERE c.course_code = ?
       ORDER BY u.name`,
      [course.course_code]
    );
    const summaries=compatibleRoleSummaries(rows.map(row=>row.id));
    const members: UserDirectoryItem[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      ...summaries.get(r.id)!,
      studentId: r.studentId,
    }));

    res.status(201).json({
      success: true,
      data: { members },
    });
  } catch (error) {
    next(error);
  }
}

export async function removeCourseMember(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id: courseId, userId: rawUserId } = req.params;

    const course = queryOne<{ id: string; course_code: string }>('SELECT id, course_code FROM courses WHERE id = ?', [courseId]);
    if (!course) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }

    // Resolve: frontend may send student.id instead of users.id
    let targetUserId = rawUserId;
    if (!queryOne<{ id: string }>('SELECT id FROM users WHERE id = ?', [targetUserId])) {
      const student = queryOne<{ user_id: string }>('SELECT user_id FROM students WHERE id = ?', [targetUserId]);
      if (student?.user_id) targetUserId = student.user_id;
    }

    const deleted = execute(
      'DELETE FROM user_course_codes WHERE user_id = ? AND course_code = ?',
      [targetUserId, course.course_code]
    );
    if (deleted === 0) {
      throw new AppError('Enrollment not found', 404, ErrorCodes.NOT_FOUND);
    }

    res.json({ success: true });
  } catch (error) {
    next(error);
  }
}

// ── Lecturer assignment (Phase C) ────────────────────────────────────────────

export async function getLecturers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id: courseId } = req.params;
    const course = queryOne<{ id: string }>('SELECT id FROM courses WHERE id = ?', [courseId]);
    if (!course) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }

    const rows = query<{ user_id: string; name: string; email: string; assigned_at: string }>(
      `SELECT cl.user_id, u.name, u.email, cl.assigned_at
       FROM course_lecturers cl
       INNER JOIN users u ON u.id = cl.user_id
       WHERE cl.course_id = ?
       ORDER BY u.name`,
      [courseId]
    );

    res.json({
      success: true,
      data: {
        lecturers: rows.map((r) => ({
          userId: r.user_id,
          name: r.name,
          email: r.email,
          assignedAt: r.assigned_at,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function addLecturer(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id: courseId } = req.params;
    const { userId } = req.body ?? {};
    const assignedBy = req.user?.userId;

    if (!userId) {
      throw new AppError('userId is required', 400, ErrorCodes.VALIDATION_ERROR);
    }

    const course = queryOne<{ id: string }>('SELECT id FROM courses WHERE id = ?', [courseId]);
    if (!course) {
      throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
    }

    const user = queryOne<{ id: string }>('SELECT id FROM users WHERE id = ?', [userId]);
    if (!user) {
      throw new AppError('User not found', 404, ErrorCodes.NOT_FOUND);
    }
    if (!getUserPermissions(userId).includes('course.manage')) {
      throw new AppError('User does not have teaching capability', 422, ErrorCodes.VALIDATION_ERROR);
    }

    const existing = queryOne<{ course_id: string }>(
      'SELECT course_id FROM course_lecturers WHERE course_id = ? AND user_id = ?',
      [courseId, userId]
    );
    if (existing) {
      throw new AppError('Lecturer already assigned to this course', 409, ErrorCodes.DUPLICATE_ENTRY);
    }

    execute(
      'INSERT INTO course_lecturers (course_id, user_id, assigned_by) VALUES (?, ?, ?)',
      [courseId, userId, assignedBy ?? null]
    );

    const row = queryOne<{ assigned_at: string }>(
      'SELECT assigned_at FROM course_lecturers WHERE course_id = ? AND user_id = ?',
      [courseId, userId]
    );

    res.status(201).json({
      success: true,
      data: { courseId, userId, assignedAt: row?.assigned_at },
    });
  } catch (error) {
    next(error);
  }
}

export async function removeLecturer(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id: courseId, lecturerUserId } = req.params;

    const deleted = execute(
      'DELETE FROM course_lecturers WHERE course_id = ? AND user_id = ?',
      [courseId, lecturerUserId]
    );
    if (deleted === 0) {
      throw new AppError('Lecturer assignment not found', 404, ErrorCodes.NOT_FOUND);
    }

    res.json({ success: true });
  } catch (error) {
    next(error);
  }
}

// Phase D: Course approval workflow

/** Tells every user who can approve courses (except the submitter) that a course is waiting. Best-effort. */
function notifyCourseReviewers(courseId: string, submitterId: string): void {
  try {
    const course = queryOne<{ title: string }>('SELECT title FROM courses WHERE id = ?', [courseId]);
    const submitter = queryOne<{ name: string | null }>('SELECT name FROM users WHERE id = ?', [submitterId]);
    const reviewers = query<{ id: string }>(
      `SELECT DISTINCT ur.user_id AS id FROM user_roles ur
         JOIN role_permissions rp ON rp.role_id = ur.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.name = 'course.approve' AND ur.user_id <> ?`,
      [submitterId],
    );
    for (const r of reviewers) {
      createNotification({
        userId: r.id,
        type: 'course_approval',
        title: 'Course waiting for approval',
        body: `${submitter?.name || 'A lecturer'} submitted "${course?.title ?? 'a course'}" for approval.`,
        link: `/admin/course?course=${encodeURIComponent(courseId)}`,
      });
    }
  } catch (err) {
    logger.warn({ module: 'course-approval', courseId, error: err instanceof Error ? err.message : String(err) }, 'Course approval notification failed');
  }
}

/** Tells the lecturer who submitted a course whether it was approved or sent back. Best-effort. */
function notifyCourseSubmitter(courseId: string, reviewerId: string, outcome: 'approved' | 'rejected', note?: string): void {
  try {
    const row = queryOne<{ submitted_by: string | null; title: string }>(
      'SELECT w.submitted_by, c.title FROM courses c LEFT JOIN course_approval_workflow w ON w.course_id = c.id WHERE c.id = ?',
      [courseId],
    );
    if (!row?.submitted_by || row.submitted_by === reviewerId) return;
    const trimmed = typeof note === 'string' ? note.trim() : '';
    createNotification({
      userId: row.submitted_by,
      type: 'course_approval',
      title: outcome === 'approved' ? 'Course approved' : 'Course sent back',
      body: outcome === 'approved'
        ? `"${row.title}" was approved. Learners with the course code can now join.`
        : `"${row.title}" was sent back.${trimmed ? ` Note: ${trimmed}` : ' Open the course to see what to change.'}`,
      link: `/lecturer/course?course=${encodeURIComponent(courseId)}`,
    });
  } catch (err) {
    logger.warn({ module: 'course-approval', courseId, error: err instanceof Error ? err.message : String(err) }, 'Course approval notification failed');
  }
}

export function submitForApproval(req: AuthRequest, res: Response): void {
  const { id } = req.params;
  const userId = req.user!.userId;

  const course = queryOne<{ id: string; approval_status: string }>('SELECT id, approval_status FROM courses WHERE id = ?', [id]);
  if (!course) {
    res.status(404).json({ success: false, error: 'Course not found' });
    return;
  }
  if (course.approval_status !== 'draft' && course.approval_status !== 'rejected') {
    res.status(400).json({ success: false, error: `Cannot submit course with status '${course.approval_status}'` });
    return;
  }

  const submitted = db.transaction(() => courseVideosReady(id) && execute(
    "UPDATE courses SET approval_status = 'submitted' WHERE id = ? AND approval_status IN ('draft', 'rejected')", [id])).immediate();
  if (!submitted) {
    res.status(409).json({ success: false, error: 'The course status changed or imported videos are still awaiting playback setup' });
    return;
  }

  const existing = queryOne<{ id: string }>('SELECT id FROM course_approval_workflow WHERE course_id = ?', [id]);
  if (existing) {
    execute(
      "UPDATE course_approval_workflow SET status = 'submitted', submitted_at = datetime('now'), submitted_by = ?, reviewed_by = NULL, review_note = NULL, reviewed_at = NULL WHERE course_id = ?",
      [userId, id],
    );
  } else {
    execute(
      "INSERT INTO course_approval_workflow (id, course_id, submitted_by, status, submitted_at) VALUES (?, ?, ?, 'submitted', datetime('now'))",
      [uuidv4(), id, userId],
    );
  }

  notifyCourseReviewers(id, userId);
  res.json({ success: true, data: { courseId: id, approvalStatus: 'submitted' } });
}

export function approveCourse(req: AuthRequest, res: Response): void {
  const { id } = req.params;
  const userId = req.user!.userId;

  const course = queryOne<{ id: string; approval_status: string }>('SELECT id, approval_status FROM courses WHERE id = ?', [id]);
  if (!course) {
    res.status(404).json({ success: false, error: 'Course not found' });
    return;
  }
  if (course.approval_status !== 'submitted') {
    res.status(400).json({ success: false, error: `Cannot approve course with status '${course.approval_status}'` });
    return;
  }

  const approved = db.transaction(() => courseVideosReady(id) && execute(
    "UPDATE courses SET approval_status = 'approved' WHERE id = ? AND approval_status = 'submitted'", [id])).immediate();
  if (!approved) {
    res.status(409).json({ success: false, error: 'The course status changed or imported videos are still awaiting playback setup' });
    return;
  }
  execute(
    "UPDATE course_approval_workflow SET status = 'approved', reviewed_by = ?, reviewed_at = datetime('now') WHERE course_id = ?",
    [userId, id],
  );

  notifyCourseSubmitter(id, userId, 'approved');
  res.json({ success: true, data: { courseId: id, approvalStatus: 'approved' } });
}

export function rejectCourse(req: AuthRequest, res: Response): void {
  const { id } = req.params;
  const userId = req.user!.userId;
  const { reviewNote } = req.body;

  const course = queryOne<{ id: string; approval_status: string }>('SELECT id, approval_status FROM courses WHERE id = ?', [id]);
  if (!course) {
    res.status(404).json({ success: false, error: 'Course not found' });
    return;
  }
  if (course.approval_status !== 'submitted') {
    res.status(400).json({ success: false, error: `Cannot reject course with status '${course.approval_status}'` });
    return;
  }

  execute("UPDATE courses SET approval_status = 'rejected' WHERE id = ?", [id]);
  execute(
    "UPDATE course_approval_workflow SET status = 'rejected', reviewed_by = ?, review_note = ?, reviewed_at = datetime('now') WHERE course_id = ?",
    [userId, reviewNote || null, id],
  );

  notifyCourseSubmitter(id, userId, 'rejected', reviewNote);
  res.json({ success: true, data: { courseId: id, approvalStatus: 'rejected' } });
}

// Certificate tier (free, paid or both) for a course, set from the course editor.

const CERTIFICATE_TIERS = ['free_only', 'paid_only', 'both'] as const;
/** A lecturer may choose the tier while the course is still theirs to change; after that only an administrator can. */
const LECTURER_TIER_STATUSES = ['draft', 'rejected'];

export function setCertificateTiers(req: AuthRequest, res: Response): void {
  const { id } = req.params;
  const tiersEnabled = (req.body as Record<string, unknown> | undefined)?.tiersEnabled;
  if (typeof tiersEnabled !== 'string' || !(CERTIFICATE_TIERS as readonly string[]).includes(tiersEnabled)) {
    res.status(400).json({ success: false, error: { code: ErrorCodes.VALIDATION_ERROR, message: "tiersEnabled must be 'free_only', 'paid_only', or 'both'" } });
    return;
  }
  const course = queryOne<{ id: string; approval_status: string | null }>('SELECT id, approval_status FROM courses WHERE id = ?', [id]);
  if (!course) {
    res.status(404).json({ success: false, error: { code: ErrorCodes.NOT_FOUND, message: 'Course not found' } });
    return;
  }
  const status = course.approval_status ?? 'published';
  if (!isAdminTier(req) && !LECTURER_TIER_STATUSES.includes(status)) {
    res.status(403).json({ success: false, error: { code: ErrorCodes.FORBIDDEN, message: 'The certificate tier is locked once the course is submitted. Ask an administrator to change it.' } });
    return;
  }
  const pricing = queryOne<{ id: string }>('SELECT id FROM course_pricing WHERE course_id = ?', [id]);
  const now = new Date().toISOString();
  if (pricing) {
    execute('UPDATE course_pricing SET tiers_enabled = ?, updated_at = ? WHERE id = ?', [tiersEnabled, now, pricing.id]);
  } else {
    // No price yet: the paid certificate's price stays an administrator's decision (admin pricing route).
    execute(
      `INSERT INTO course_pricing (id, course_id, price_cents, currency, is_active, tiers_enabled, created_at, updated_at)
       VALUES (?, ?, 0, 'USD', 1, ?, ?, ?)`,
      [uuidv4(), id, tiersEnabled, now, now],
    );
  }
  res.json({ success: true, data: { courseId: id, tiersEnabled: getTiersEnabled(id) } });
}

// Phase D: TA assignment

/** Only the explicit built-in Teaching Assistant role makes someone eligible to be a course TA. */
function holdsTeachingAssistantRole(userId: string): boolean {
  return !!queryOne(
    `SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
     WHERE ur.user_id = ? AND r.id = 'role_ta' AND r.name = 'teaching-assistant' AND r.is_system = 1`,
    [userId],
  );
}

export function listCourseTAs(req: AuthRequest, res: Response): void {
  const { id } = req.params;
  const tas = query<{ user_id: string; name: string; email: string; assigned_at: string }>(
    `SELECT ct.user_id, u.name, u.email, ct.assigned_at
     FROM course_tas ct JOIN users u ON u.id = ct.user_id
     WHERE ct.course_id = ?`,
    [id],
  ).map(ta => ({ ...ta, has_ta_role: holdsTeachingAssistantRole(ta.user_id) }));
  res.json({ success: true, data: { tas, canAssign: isAdminTier(req) } });
}

export function assignTA(req: AuthRequest, res: Response): void {
  const { id } = req.params;
  const { userId: bodyUserId, email } = req.body as { userId?: unknown; email?: unknown };
  const assignerId = req.user!.userId;

  // Making someone a TA is an escalation: administrators (admin, extended admin, super admin) only.
  if (!isAdminTier(req)) {
    res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Only an administrator can assign teaching assistants.' } });
    return;
  }

  // The course page assigns by email; API callers may still pass userId.
  let taUserId = typeof bodyUserId === 'string' && bodyUserId ? bodyUserId : null;
  if (!taUserId && typeof email === 'string' && email.trim()) {
    taUserId = queryOne<{ id: string }>('SELECT id FROM users WHERE email = ? COLLATE NOCASE', [email.trim()])?.id ?? null;
    if (!taUserId) {
      res.status(404).json({ success: false, error: { code: 'TA_ASSIGN_FAILED', message: 'No LMS account uses that email' } });
      return;
    }
  }
  if (!taUserId) {
    res.status(400).json({ success: false, error: { code: 'TA_ASSIGN_FAILED', message: 'userId or email is required' } });
    return;
  }

  const course = queryOne<{ id: string }>('SELECT id FROM courses WHERE id = ?', [id]);
  if (!course) {
    res.status(404).json({ success: false, error: { code: 'TA_ASSIGN_FAILED', message: 'Course not found' } });
    return;
  }
  // The person must already hold the Teaching assistant role (granted in User Roles). Other roles
  // that can grade, such as Super Student on older databases, do not count.
  if (!holdsTeachingAssistantRole(taUserId)) {
    res.status(422).json({ success: false, error: { code: 'TA_ASSIGN_FAILED', message: 'That person does not have the Teaching assistant role yet. Give them the role first (User Roles), then assign them.' } });
    return;
  }

  try {
    execute('INSERT INTO course_tas (course_id, user_id, assigned_by) VALUES (?, ?, ?)', [id, taUserId, assignerId]);
  } catch {
    res.status(409).json({ success: false, error: { code: 'TA_ASSIGN_FAILED', message: 'TA already assigned to this course' } });
    return;
  }

  res.status(201).json({ success: true, data: { courseId: id, userId: taUserId } });
}

export function removeTA(req: AuthRequest, res: Response): void {
  const { id, userId: taUserId } = req.params;

  const changes = execute('DELETE FROM course_tas WHERE course_id = ? AND user_id = ?', [id, taUserId]);
  if (changes === 0) {
    res.status(404).json({ success: false, error: 'TA assignment not found' });
    return;
  }

  res.json({ success: true, data: { removed: true } });
}

// Phase D: Material approval

export function approveMaterial(req: AuthRequest, res: Response): void {
  const { id: courseId, materialId } = req.params;
  const userId = req.user!.userId;

  const material = queryOne<{
    id: string; course_id: string; section_id: string;
    item_title: string; item_type: string; content: string; status: string;
  }>(
    'SELECT id, course_id, section_id, item_title, item_type, content, status FROM course_material_submissions WHERE id = ? AND course_id = ?',
    [materialId, courseId],
  );

  if (!material) {
    res.status(404).json({ success: false, error: 'Material submission not found' });
    return;
  }
  if (material.status !== 'pending') {
    res.status(400).json({ success: false, error: `Material already ${material.status}` });
    return;
  }

  const course = queryOne<{ sections: string }>('SELECT sections FROM courses WHERE id = ?', [courseId]);
  if (!course) {
    res.status(404).json({ success: false, error: 'Course not found' });
    return;
  }

  // Parse the raw stored JSON — may be weeks or flat sections format
  const rawParsed = JSON.parse(course.sections || '[]');
  const isWeeksFormat = Array.isArray(rawParsed) && rawParsed.length > 0 && Array.isArray(rawParsed[0]?.sections);
  const flatSections = isWeeksFormat
    ? (rawParsed as Array<{ sections: any[] }>).flatMap((w: any) => w.sections ?? [])
    : rawParsed;

  const section = flatSections.find((s: any) => s.id === material.section_id);
  if (!section) {
    res.status(400).json({ success: false, error: `Section '${material.section_id}' not found in course` });
    return;
  }

  if (!section.items) section.items = [];
  section.items.push({
    id: uuidv4(),
    title: material.item_title,
    type: material.item_type,
    content: material.content,
  });

  // Write back in the same format (weeks or flat) to preserve grouping
  execute('UPDATE courses SET sections = ? WHERE id = ?', [JSON.stringify(rawParsed), courseId]);
  execute(
    "UPDATE course_material_submissions SET status = 'approved', reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?",
    [userId, materialId],
  );

  res.json({ success: true, data: { materialId, status: 'approved' } });
}

export function rejectMaterial(req: AuthRequest, res: Response): void {
  const { materialId } = req.params;
  const userId = req.user!.userId;
  const { reviewNote } = req.body;

  const material = queryOne<{ id: string; status: string }>(
    'SELECT id, status FROM course_material_submissions WHERE id = ?', [materialId]);
  if (!material) {
    res.status(404).json({ success: false, error: 'Material submission not found' });
    return;
  }
  if (material.status !== 'pending') {
    res.status(400).json({ success: false, error: `Material already ${material.status}` });
    return;
  }

  execute(
    "UPDATE course_material_submissions SET status = 'rejected', reviewed_by = ?, review_note = ?, reviewed_at = datetime('now') WHERE id = ?",
    [userId, reviewNote || null, materialId],
  );

  res.json({ success: true, data: { materialId, status: 'rejected' } });
}
