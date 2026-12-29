import { compatibleRoleSummary, compatibleRoleSummaries } from '../services/roleCompatibilityService.js';
import { Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { query, queryOne, execute, db } from '../config/database.js';
import {
  AuthRequest,
  ForumTopicResponse,
  ForumPostResponse,
  ForumAuthor,
  User,
  ErrorCodes,
} from '../types/index.js';
import { AppError } from '../middleware/errorHandler.js';
import { getUserPermissions } from '../middleware/rbac.js';
import { canAccessCourse } from '../services/courseAccessService.js';
import { auditLog } from '../services/auditService.js';

/** Escape HTML special characters to prevent stored XSS. */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toISO(ts: string | null | undefined): string | null | undefined {
  if (ts == null) return ts;
  const d = new Date(ts);
  return isNaN(d.getTime()) ? ts : d.toISOString();
}

function toAuthor(u: User): ForumAuthor {
  return {
    id: u.id,
    name: u.name,
    email: u.email ?? null,
    ...compatibleRoleSummary(u.id),
  };
}

function rowToTopic(row: {
  id: string;
  title: string | null;
  body: string | null;
  course_id?: string | null;
  author_id: string;
  created_at: string;
  updated_at: string;
  author_name: string | null;
  author_email: string | null;
  author_deletion_status: string | null;
  post_count: number;
  last_post_at: string | null;
}, summary=compatibleRoleSummary(row.author_id)): ForumTopicResponse {
  const isDeleted = row.author_deletion_status === 'finalized';
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    courseId: row.course_id ?? null,
    author: {
      id: row.author_id,
      name: isDeleted ? 'Deleted User' : (row.author_name ?? 'Unknown'),
      email: isDeleted ? null : (row.author_email ?? null),
      ...summary,
      ...(isDeleted ? { rbacRoles: [], roleSummaries: [] } : {}),
      ...(isDeleted ? { isDeleted: true } : {}),
    },
    createdAt: toISO(row.created_at)!,
    updatedAt: toISO(row.updated_at) ?? undefined,
    postCount: row.post_count,
    lastPostAt: row.last_post_at ? toISO(row.last_post_at)! : null,
  };
}

function rowToPost(row: {
  id: string;
  topic_id: string;
  body: string;
  author_id: string;
  created_at: string;
  updated_at: string;
  author_name: string | null;
  author_email: string | null;
  author_deletion_status: string | null;
}, summary=compatibleRoleSummary(row.author_id)): ForumPostResponse {
  const isDeleted = row.author_deletion_status === 'finalized';
  return {
    id: row.id,
    topicId: row.topic_id,
    body: row.body,
    author: {
      id: row.author_id,
      name: isDeleted ? 'Deleted User' : (row.author_name ?? 'Unknown'),
      email: isDeleted ? null : (row.author_email ?? null),
      ...summary,
      ...(isDeleted ? { rbacRoles: [], roleSummaries: [] } : {}),
      ...(isDeleted ? { isDeleted: true } : {}),
    },
    createdAt: toISO(row.created_at)!,
    updatedAt: toISO(row.updated_at) ?? undefined,
  };
}

/**
 * A course channel is open only to people who can open that course's roster (the same rule as Course
 * members); forum moderators keep access. The General channel (no course) stays open to everyone.
 * Not-found rather than forbidden, so course ids cannot be probed.
 */
function assertCourseChannelAccess(userId: string | undefined, courseId: string | null | undefined): void {
  if (!courseId) return;
  if (!userId) throw new AppError('Authentication required', 401, ErrorCodes.UNAUTHORIZED);
  const permissions = new Set(getUserPermissions(userId));
  if (permissions.has('forum.moderate')) return;
  if (!canAccessCourse(userId, courseId, permissions, 'members')) {
    throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
  }
}

export async function getTopics(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    // ?courseId=<id> for a specific course channel; ?courseId=general (or omitted) for the general channel
    const rawCourseId = req.query.courseId as string | undefined;
    const filterGeneral = !rawCourseId || rawCourseId === 'general';
    if (!filterGeneral) assertCourseChannelAccess(req.user?.userId, rawCourseId);

    // LMS-PAGINATION-001: paginate topics
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 100);
    const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);

    const rows = query<{
      id: string;
      title: string | null;
      body: string | null;
      course_id: string | null;
      author_id: string;
      created_at: string;
      updated_at: string;
      author_name: string | null;
      author_email: string | null;
          author_deletion_status: string | null;
      post_count: number;
      last_post_at: string | null;
      is_deleted: number;
      deletion_type: string | null;
    }>(
      `SELECT t.id,
              CASE WHEN t.is_deleted = 1 THEN NULL ELSE t.title END AS title,
              CASE WHEN t.is_deleted = 1 THEN NULL ELSE t.body END AS body,
              t.course_id, t.author_id, t.created_at, t.updated_at,
              u.name AS author_name, u.email AS author_email,
              u.deletion_status AS author_deletion_status,
              (SELECT COUNT(*) FROM forum_posts WHERE topic_id = t.id AND is_deleted = 0) AS post_count,
              (SELECT MAX(created_at) FROM forum_posts WHERE topic_id = t.id AND is_deleted = 0) AS last_post_at,
              t.is_deleted, t.deletion_type
       FROM forum_topics t
       LEFT JOIN users u ON t.author_id = u.id
       WHERE ${filterGeneral ? 't.course_id IS NULL' : 't.course_id = ?'}
       ORDER BY COALESCE((SELECT MAX(created_at) FROM forum_posts WHERE topic_id = t.id AND is_deleted = 0), t.updated_at) DESC
       LIMIT ? OFFSET ?`,
      filterGeneral ? [limit, offset] : [rawCourseId, limit, offset]
    );

    const summaries=compatibleRoleSummaries(rows.map(row=>row.author_id));
    const topics = rows.map(row => {
      const topic = rowToTopic(row,summaries.get(row.author_id)!);
      if (row.is_deleted === 1) {
        return { ...topic, isDeleted: true as const };
      }
      return topic;
    });

    res.json({
      success: true,
      data: { topics },
    });
  } catch (error) {
    next(error);
  }
}

export async function getTopic(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;

    const row = queryOne<{
      id: string;
      title: string;
      body: string;
      course_id: string | null;
      author_id: string;
      created_at: string;
      updated_at: string;
      author_name: string | null;
      author_email: string | null;
          author_deletion_status: string | null;
      post_count: number;
      last_post_at: string | null;
      is_deleted: number;
    }>(
      `SELECT t.id, t.title, t.body, t.course_id, t.author_id, t.created_at, t.updated_at,
              u.name AS author_name, u.email AS author_email,
              u.deletion_status AS author_deletion_status,
              (SELECT COUNT(*) FROM forum_posts WHERE topic_id = t.id AND is_deleted = 0) AS post_count,
              (SELECT MAX(created_at) FROM forum_posts WHERE topic_id = t.id AND is_deleted = 0) AS last_post_at,
              t.is_deleted
       FROM forum_topics t
       LEFT JOIN users u ON t.author_id = u.id
       WHERE t.id = ?`,
      [id]
    );

    if (!row || row.is_deleted === 1) {
      throw new AppError('Topic not found', 404, ErrorCodes.NOT_FOUND);
    }
    assertCourseChannelAccess(req.user?.userId, row.course_id);

    res.json({
      success: true,
      data: rowToTopic(row),
    });
  } catch (error) {
    next(error);
  }
}

export async function getPosts(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { topicId } = req.params;

    const topicExists = queryOne<{ id: string; is_deleted: number; course_id: string | null }>(
      'SELECT id, is_deleted, course_id FROM forum_topics WHERE id = ?',
      [topicId]
    );
    if (!topicExists) {
      throw new AppError('Topic not found', 404, ErrorCodes.NOT_FOUND);
    }
    assertCourseChannelAccess(req.user?.userId, topicExists.course_id);

    // LMS-PAGINATION-001: paginate posts
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 100);
    const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);

    const rows = query<{
      id: string;
      topic_id: string;
      body: string | null;
      author_id: string;
      created_at: string;
      updated_at: string;
      author_name: string | null;
      author_email: string | null;
          author_deletion_status: string | null;
      is_deleted: number;
    }>(
      `SELECT p.id, p.topic_id,
              CASE WHEN p.is_deleted = 1 THEN NULL ELSE p.body END AS body,
              p.author_id, p.created_at, p.updated_at,
              u.name AS author_name, u.email AS author_email,
              u.deletion_status AS author_deletion_status,
              p.is_deleted
       FROM forum_posts p
       LEFT JOIN users u ON p.author_id = u.id
       WHERE p.topic_id = ?
       ORDER BY p.created_at ASC
       LIMIT ? OFFSET ?`,
      [topicId, limit, offset]
    );

    const summaries=compatibleRoleSummaries(rows.map(row=>row.author_id));
    const posts = rows.map(row => {
      const post = rowToPost(row as any,summaries.get(row.author_id)!);
      if (row.is_deleted === 1) {
        return { ...post, isDeleted: true as const };
      }
      return post;
    });

    res.json({
      success: true,
      data: { posts },
    });
  } catch (error) {
    next(error);
  }
}

export async function createTopic(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      throw new AppError('Authentication required', 401, ErrorCodes.UNAUTHORIZED);
    }

    const { title, body, courseId } = req.body;
    const errors: Array<{ field: string; message: string }> = [];

    if (title === undefined || title === null || String(title).trim() === '') {
      errors.push({ field: 'title', message: 'Title is required' });
    }
    if (body === undefined || body === null || String(body).trim() === '') {
      errors.push({ field: 'body', message: 'Body is required' });
    }
    if (String(title).trim().length > 200) {
      throw new AppError('Title must be 200 characters or fewer', 400, ErrorCodes.VALIDATION_ERROR);
    }
    if (String(body).trim().length > 10000) {
      throw new AppError('Body must be 10,000 characters or fewer', 400, ErrorCodes.VALIDATION_ERROR);
    }

    if (errors.length > 0) {
      throw new AppError('Validation failed', 400, ErrorCodes.VALIDATION_ERROR, errors);
    }

    // Validate courseId if provided (must be an existing course)
    const resolvedCourseId: string | null =
      courseId && String(courseId).trim() !== '' && courseId !== 'general'
        ? String(courseId).trim()
        : null;

    if (resolvedCourseId) {
      const courseExists = queryOne<{ id: string }>('SELECT id FROM courses WHERE id = ?', [resolvedCourseId]);
      if (!courseExists) {
        throw new AppError('Course not found', 404, ErrorCodes.NOT_FOUND);
      }
      assertCourseChannelAccess(userId, resolvedCourseId);
    }

    const author = queryOne<User>('SELECT id, name, email FROM users WHERE id = ?', [userId]);
    if (!author) {
      throw new AppError('User not found', 401, ErrorCodes.UNAUTHORIZED);
    }

    const id = uuidv4();
    const safeTitle = escapeHtml(String(title).trim());
    const safeBody = escapeHtml(String(body).trim());
    execute(
      `INSERT INTO forum_topics (id, title, body, author_id, course_id) VALUES (?, ?, ?, ?, ?)`,
      [id, safeTitle, safeBody, userId, resolvedCourseId]
    );

    const row = queryOne<{
      id: string;
      title: string;
      body: string;
      course_id: string | null;
      author_id: string;
      created_at: string;
      updated_at: string;
    }>('SELECT id, title, body, course_id, author_id, created_at, updated_at FROM forum_topics WHERE id = ?', [id]);
    if (!row) {
      throw new AppError('Failed to create topic', 500, ErrorCodes.INTERNAL_ERROR);
    }

    const topic: ForumTopicResponse = {
      id: row.id,
      title: row.title,
      body: row.body,
      courseId: row.course_id ?? null,
      author: toAuthor(author),
      createdAt: toISO(row.created_at)!,
      updatedAt: toISO(row.updated_at) ?? undefined,
      postCount: 0,
      lastPostAt: null,
    };

    res.status(201).json({
      success: true,
      data: topic,
    });
  } catch (error) {
    next(error);
  }
}

export async function createPost(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      throw new AppError('Authentication required', 401, ErrorCodes.UNAUTHORIZED);
    }

    const { topicId } = req.params;
    const { body } = req.body;

    const topicExists = queryOne<{ id: string; is_deleted: number; course_id: string | null }>(
      'SELECT id, is_deleted, course_id FROM forum_topics WHERE id = ?',
      [topicId]
    );
    if (!topicExists) {
      throw new AppError('Topic not found', 404, ErrorCodes.NOT_FOUND);
    }
    assertCourseChannelAccess(req.user?.userId, topicExists.course_id);
    if (topicExists.is_deleted === 1) {
      throw new AppError('Cannot reply to a removed topic', 403, ErrorCodes.FORBIDDEN);
    }

    const errors: Array<{ field: string; message: string }> = [];
    if (body === undefined || body === null || String(body).trim() === '') {
      errors.push({ field: 'body', message: 'Body is required' });
    }
    if (String(body).trim().length > 10000) {
      throw new AppError('Body must be 10,000 characters or fewer', 400, ErrorCodes.VALIDATION_ERROR);
    }
    if (errors.length > 0) {
      throw new AppError('Validation failed', 400, ErrorCodes.VALIDATION_ERROR, errors);
    }

    const author = queryOne<User>('SELECT id, name, email FROM users WHERE id = ?', [userId]);
    if (!author) {
      throw new AppError('User not found', 401, ErrorCodes.UNAUTHORIZED);
    }

    const id = uuidv4();
    const safeBody = escapeHtml(String(body).trim());
    execute(
      `INSERT INTO forum_posts (id, topic_id, body, author_id) VALUES (?, ?, ?, ?)`,
      [id, topicId, safeBody, userId]
    );

    const row = queryOne<{
      id: string;
      topic_id: string;
      body: string;
      author_id: string;
      created_at: string;
      updated_at: string;
    }>('SELECT id, topic_id, body, author_id, created_at, updated_at FROM forum_posts WHERE id = ?', [id]);
    if (!row) {
      throw new AppError('Failed to create post', 500, ErrorCodes.INTERNAL_ERROR);
    }

    const post: ForumPostResponse = {
      id: row.id,
      topicId: row.topic_id,
      body: row.body,
      author: toAuthor(author),
      createdAt: toISO(row.created_at)!,
      updatedAt: toISO(row.updated_at) ?? undefined,
    };

    res.status(201).json({
      success: true,
      data: post,
    });
  } catch (error) {
    next(error);
  }
}

export async function deleteTopic(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      throw new AppError('Authentication required', 401, ErrorCodes.UNAUTHORIZED);
    }

    const { id } = req.params;

    const topic = queryOne<{ id: string; author_id: string; is_deleted: number; title: string; body: string; course_id: string | null }>(
      'SELECT id, author_id, is_deleted, title, body, course_id FROM forum_topics WHERE id = ?',
      [id]
    );

    if (!topic) {
      throw new AppError('Topic not found', 404, ErrorCodes.NOT_FOUND);
    }

    if (topic.is_deleted === 1) {
      throw new AppError('Topic already deleted', 409, ErrorCodes.ALREADY_DELETED);
    }

    if (topic.author_id !== userId) {
      throw new AppError('Not authorized to delete this topic', 403, ErrorCodes.FORBIDDEN);
    }

    const now = new Date().toISOString();

    // Transactional: soft-delete topic + cascade posts
    const txn = db.transaction(() => {
      execute(
        `UPDATE forum_topics
         SET is_deleted = 1, deleted_at = ?, deleted_by = ?, deletion_type = 'self_delete'
         WHERE id = ? AND is_deleted = 0`,
        [now, userId, id]
      );

      const result = db.prepare(
        `UPDATE forum_posts
         SET is_deleted = 1, deleted_at = ?, deleted_by = ?, deletion_type = 'topic_cascade'
         WHERE topic_id = ? AND is_deleted = 0`
      ).run(now, userId, id);

      return result.changes;
    });

    const cascadedPosts = txn();

    auditLog({
      action: 'forum_topic.deleted',
      actorId: userId,
      targetId: id,
      details: JSON.stringify({
        deletion_type: 'self_delete',
        course_id: topic.course_id,
        author_id: topic.author_id,
        title_length: topic.title.length,
        body_length: topic.body.length,
        cascaded_posts: cascadedPosts,
      }),
    });

    res.json({ success: true, data: { deleted: true, cascadedPosts } });
  } catch (error) {
    next(error);
  }
}

export async function deletePost(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      throw new AppError('Authentication required', 401, ErrorCodes.UNAUTHORIZED);
    }

    const { id } = req.params;

    const post = queryOne<{ id: string; author_id: string; is_deleted: number; body: string; topic_id: string }>(
      'SELECT id, author_id, is_deleted, body, topic_id FROM forum_posts WHERE id = ?',
      [id]
    );

    if (!post) {
      throw new AppError('Post not found', 404, ErrorCodes.NOT_FOUND);
    }

    if (post.is_deleted === 1) {
      throw new AppError('Post already deleted', 409, ErrorCodes.ALREADY_DELETED);
    }

    if (post.author_id !== userId) {
      throw new AppError('Not authorized to delete this post', 403, ErrorCodes.FORBIDDEN);
    }

    execute(
      `UPDATE forum_posts
       SET is_deleted = 1, deleted_at = datetime('now'), deleted_by = ?, deletion_type = 'self_delete'
       WHERE id = ? AND is_deleted = 0`,
      [userId, id]
    );

    auditLog({
      action: 'forum_post.deleted',
      actorId: userId,
      targetId: id,
      details: JSON.stringify({
        deletion_type: 'self_delete',
        topic_id: post.topic_id,
        author_id: post.author_id,
        body_length: post.body.length,
      }),
    });

    res.json({ success: true, data: { deleted: true } });
  } catch (error) {
    next(error);
  }
}

export async function adminDeleteTopic(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const actorId = req.user?.userId;
    if (!actorId) {
      throw new AppError('Authentication required', 401, ErrorCodes.UNAUTHORIZED);
    }

    const { id } = req.params;

    const topic = queryOne<{ id: string; author_id: string; is_deleted: number; title: string; body: string; course_id: string | null }>(
      'SELECT id, author_id, is_deleted, title, body, course_id FROM forum_topics WHERE id = ?',
      [id]
    );

    if (!topic) {
      throw new AppError('Topic not found', 404, ErrorCodes.NOT_FOUND);
    }

    if (topic.is_deleted === 1) {
      throw new AppError('Topic already deleted', 409, ErrorCodes.ALREADY_DELETED);
    }

    const now = new Date().toISOString();

    const txn = db.transaction(() => {
      execute(
        `UPDATE forum_topics
         SET is_deleted = 1, deleted_at = ?, deleted_by = ?, deletion_type = 'moderator_delete'
         WHERE id = ? AND is_deleted = 0`,
        [now, actorId, id]
      );

      const result = db.prepare(
        `UPDATE forum_posts
         SET is_deleted = 1, deleted_at = ?, deleted_by = ?, deletion_type = 'topic_cascade'
         WHERE topic_id = ? AND is_deleted = 0`
      ).run(now, actorId, id);

      return result.changes;
    });

    const cascadedPosts = txn();

    auditLog({
      action: 'forum_topic.moderated',
      actorId,
      targetId: id,
      details: JSON.stringify({
        deletion_type: 'moderator_delete',
        course_id: topic.course_id,
        author_id: topic.author_id,
        title_length: topic.title.length,
        body_length: topic.body.length,
        cascaded_posts: cascadedPosts,
      }),
    });

    res.json({ success: true, data: { deleted: true, cascadedPosts } });
  } catch (error) {
    next(error);
  }
}

export async function adminDeletePost(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const actorId = req.user?.userId;
    if (!actorId) {
      throw new AppError('Authentication required', 401, ErrorCodes.UNAUTHORIZED);
    }

    const { id } = req.params;

    const post = queryOne<{ id: string; author_id: string; is_deleted: number; body: string; topic_id: string }>(
      'SELECT id, author_id, is_deleted, body, topic_id FROM forum_posts WHERE id = ?',
      [id]
    );

    if (!post) {
      throw new AppError('Post not found', 404, ErrorCodes.NOT_FOUND);
    }

    if (post.is_deleted === 1) {
      throw new AppError('Post already deleted', 409, ErrorCodes.ALREADY_DELETED);
    }

    execute(
      `UPDATE forum_posts
       SET is_deleted = 1, deleted_at = datetime('now'), deleted_by = ?, deletion_type = 'moderator_delete'
       WHERE id = ? AND is_deleted = 0`,
      [actorId, id]
    );

    auditLog({
      action: 'forum_post.moderated',
      actorId,
      targetId: id,
      details: JSON.stringify({
        deletion_type: 'moderator_delete',
        topic_id: post.topic_id,
        author_id: post.author_id,
        body_length: post.body.length,
      }),
    });

    res.json({ success: true, data: { deleted: true } });
  } catch (error) {
    next(error);
  }
}

export async function adminGetTopics(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 100);
    const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);

    const rows = query<{
      id: string;
      title: string;
      body: string;
      course_id: string | null;
      author_id: string;
      created_at: string;
      updated_at: string;
      is_deleted: number;
      deleted_at: string | null;
      deleted_by: string | null;
      deletion_type: string | null;
      author_name: string | null;
      author_email: string | null;
          original_name: string | null;
      original_email: string | null;
      post_count: number;
    }>(
      `SELECT t.id, t.title, t.body, t.course_id, t.author_id,
              t.created_at, t.updated_at,
              t.is_deleted, t.deleted_at, t.deleted_by, t.deletion_type,
              u.name AS author_name, u.email AS author_email,
              dui.original_name, dui.original_email,
              (SELECT COUNT(*) FROM forum_posts WHERE topic_id = t.id) AS post_count
       FROM forum_topics t
       LEFT JOIN users u ON t.author_id = u.id
       LEFT JOIN deleted_user_identities dui ON t.author_id = dui.user_id
       ORDER BY t.created_at DESC
       LIMIT ? OFFSET ?`,
      [limit, offset]
    );

    const topics = rows.map(row => ({
      id: row.id,
      title: row.title,
      body: row.body,
      courseId: row.course_id ?? null,
      authorId: row.author_id,
      senderName: row.author_name ?? 'Unknown',
      senderEmail: row.author_email ?? null,
      ...(row.original_name != null ? { originalSenderName: row.original_name } : {}),
      ...(row.original_email != null ? { originalSenderEmail: row.original_email } : {}),
      createdAt: toISO(row.created_at)!,
      updatedAt: toISO(row.updated_at) ?? undefined,
      isDeleted: row.is_deleted === 1,
      ...(row.deleted_at != null ? { deletedAt: toISO(row.deleted_at) } : {}),
      ...(row.deleted_by != null ? { deletedBy: row.deleted_by } : {}),
      ...(row.deletion_type != null ? { deletionType: row.deletion_type } : {}),
      postCount: row.post_count,
    }));

    res.json({ success: true, data: { topics } });
  } catch (error) {
    next(error);
  }
}

export async function adminGetPosts(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const { topicId } = req.params;

    const topicExists = queryOne<{ id: string }>('SELECT id FROM forum_topics WHERE id = ?', [topicId]);
    if (!topicExists) {
      throw new AppError('Topic not found', 404, ErrorCodes.NOT_FOUND);
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 100);
    const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);

    const rows = query<{
      id: string;
      topic_id: string;
      body: string;
      author_id: string;
      created_at: string;
      updated_at: string;
      is_deleted: number;
      deleted_at: string | null;
      deleted_by: string | null;
      deletion_type: string | null;
      author_name: string | null;
      author_email: string | null;
          original_name: string | null;
      original_email: string | null;
    }>(
      `SELECT p.id, p.topic_id, p.body, p.author_id,
              p.created_at, p.updated_at,
              p.is_deleted, p.deleted_at, p.deleted_by, p.deletion_type,
              u.name AS author_name, u.email AS author_email,
              dui.original_name, dui.original_email
       FROM forum_posts p
       LEFT JOIN users u ON p.author_id = u.id
       LEFT JOIN deleted_user_identities dui ON p.author_id = dui.user_id
       WHERE p.topic_id = ?
       ORDER BY p.created_at ASC
       LIMIT ? OFFSET ?`,
      [topicId, limit, offset]
    );

    const posts = rows.map(row => ({
      id: row.id,
      topicId: row.topic_id,
      body: row.body,
      authorId: row.author_id,
      senderName: row.author_name ?? 'Unknown',
      senderEmail: row.author_email ?? null,
      ...(row.original_name != null ? { originalSenderName: row.original_name } : {}),
      ...(row.original_email != null ? { originalSenderEmail: row.original_email } : {}),
      createdAt: toISO(row.created_at)!,
      updatedAt: toISO(row.updated_at) ?? undefined,
      isDeleted: row.is_deleted === 1,
      ...(row.deleted_at != null ? { deletedAt: toISO(row.deleted_at) } : {}),
      ...(row.deleted_by != null ? { deletedBy: row.deleted_by } : {}),
      ...(row.deletion_type != null ? { deletionType: row.deletion_type } : {}),
    }));

    res.json({ success: true, data: { posts } });
  } catch (error) {
    next(error);
  }
}
